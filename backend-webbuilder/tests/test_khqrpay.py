import asyncio
import hashlib
import hmac
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI

from app.config import Settings
from app.db import db_manager
from app.routes import khqr_payments, orders
from app.services import khqr_checkout
from app.services.khqrpay import KHQRPayClient, aba_payment_link
from test_webbuilder import TestDatabase

ORDER = "EGO-KHQR-QUICK-TEST"
PAYMENT_ID = "847291036184"
NEW_ID = "847291036185"
WEBHOOK_KEY = "unit-test-signing-secret"
ABA_LINK = "https://dpayment-epreprod.ababank.com/deep-link?type=payway&qrcode=abc"
ANDROID_LINK = "abamobilebank://ababank.com?type=payway&qrcode=abc#Intent;package=com.paygo24.ibank;scheme=abamobilebank;end"


def provider_payment(state="Pending", amount=0.01, payment_id=PAYMENT_ID):
    return {"id": int(payment_id), "type": "aba", "status": state, "amount": amount, "md5": "unit-reference"}


class KHQRTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = TestDatabase()
        self.creates = []
        self.reads = []
        self.responses = []
        self.provider = KHQRPayClient("unit-test-bearer", httpx.MockTransport(self.upstream))
        self.addAsyncCleanup(self.provider.close)
        self.service = khqr_checkout.PaymentCheckout(self.db, self.provider, "https://shop.example/api/webhooks/khqrpay")
        await self.service.migrate()
        self.service.limiter.acquire = AsyncMock()
        self.service.limiter.cooldown = AsyncMock()
        self.mongo = self.db.mongo
        self.mongo.orders.insert_one({
            "_id": ORDER, "orderId": ORDER, "status": "pending_payment", "paidAt": None,
            "paymentProvider": "khqrpay", "webbuilderPriceSnapshot": {"retail_cents": 1},
        })
        self.enterContext(patch.object(khqr_checkout, "checkout", self.service))
        self.enterContext(patch.object(db_manager, "db", self.db))
        settings = Settings(_env_file=None, khqrpay_webhook_secret=WEBHOOK_KEY)
        self.enterContext(patch.object(khqr_payments, "get_settings", return_value=settings))
        app = FastAPI()
        app.include_router(orders.router)
        app.include_router(khqr_payments.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def upstream(self, request):
        if request.url.path == "/api/v1/aba/create":
            self.assertEqual(request.headers["Authorization"], "Bearer unit-test-bearer")
            self.creates.append((request.headers["Idempotency-Key"], request.content))
            self.assertEqual(json.loads(request.content), {
                "amount": 0.01, "webhook": "https://shop.example/api/webhooks/khqrpay",
            })
            if self.responses:
                result = self.responses.pop(0)
                if result is None:
                    raise httpx.ReadTimeout("mock timeout", request=request)
                return result
            payment_id = PAYMENT_ID if len({key for key, _ in self.creates}) == 1 else NEW_ID
            return httpx.Response(200, json=self.created(payment_id=payment_id))
        if request.url.path == "/api/v1/payment":
            self.reads.append(request.url.params["id"])
            return self.responses.pop(0)
        self.fail("unexpected upstream endpoint")

    def created(self, state="Pending", payment_id=PAYMENT_ID):
        return {
            "ok": True, **provider_payment(state, payment_id=payment_id), "expires_at": "2030-01-01T00:10:00Z",
            "qr_image": "data:image/png;base64,abc", "checkout_url": f"https://khqrpay.site/pay/{payment_id}",
        }

    async def start(self, generation=None):
        return await self.client.post(f"/api/orders/{ORDER}/payment", json={"previousGeneration": generation})

    def make_due(self):
        self.mongo.khqr_attempts.update_many({"dueAt": {"$exists": True}}, {"$set": {"dueAt": 0}})

    async def event(self, delivery, data, tamper=False):
        body = json.dumps({"event": "payment.update", **data}).encode()
        signature = "sha256=" + hmac.new(WEBHOOK_KEY.encode(), body, hashlib.sha256).hexdigest()
        return await self.client.post("/api/webhooks/khqrpay", content=body + (b" " if tamper else b""),
                                      headers={"X-Webhook-Delivery": delivery, "X-Webhook-Signature": signature})

    def order(self):
        return self.mongo.orders.find_one({"orderId": ORDER})

    async def test_concurrent_requests_and_timeout_reuse_same_key_and_body(self):
        entries = await asyncio.gather(self.start(), self.start())
        self.assertEqual([entry.json()["payment"]["generation"] for entry in entries], [1, 1])
        self.assertEqual(self.mongo.khqr_attempts.count_documents({}), 1)
        self.responses = [None, httpx.Response(200, json=self.created())]
        self.assertTrue(await self.service.process_attempt())
        self.assertEqual(self.order()["status"], "pending_payment")
        self.make_due()
        before = time.time()
        await self.service.process_attempt()
        attempt = await self.service.latest(ORDER)
        self.assertGreaterEqual(attempt["dueAt"], before + 3)
        self.assertLess(attempt["dueAt"], time.time() + 3.1)
        self.assertEqual(len(self.creates), 2)
        self.assertEqual(self.creates[0], self.creates[1])
        order = (await self.client.get(f"/api/orders/{ORDER}")).json()
        self.assertEqual(order["payment"]["status"], "Pending")
        self.assertIn("qrImage", order["payment"])
        self.assertNotIn("idempotencyKey", order["payment"])
        self.assertFalse(await self.service.process_attempt())

    async def test_expired_payment_renewal_has_new_key_and_duplicate_request_does_not_create_again(self):
        await self.start()
        await self.service.process_attempt()
        self.responses = [httpx.Response(200, json={"ok": True, "payment": provider_payment("Expired")})]
        self.make_due()
        await self.service.process_attempt()
        self.assertEqual((await self.start()).json()["payment"]["status"], "Expired")
        for result in await asyncio.gather(self.start(1), self.start(1)):
            self.assertEqual(result.json()["payment"]["generation"], 2)
        await self.service.process_attempt()
        self.assertEqual(len(self.creates), 2)
        self.assertNotEqual(self.creates[0][0], self.creates[1][0])
        self.assertEqual(self.order()["status"], "pending_payment")

    async def test_signed_paid_event_settles_exact_amount_and_is_replay_safe(self):
        await self.start()
        self.assertEqual((await self.event("event-one", provider_payment("Paid"), tamper=True)).status_code, 401)
        self.assertEqual((await self.event("event-one", provider_payment("Paid"))).status_code, 204)
        self.assertEqual((await self.event("event-one", provider_payment("Paid"))).status_code, 204)
        self.assertEqual((await self.event("event-one", provider_payment("Expired"))).status_code, 409)
        self.assertEqual(self.mongo.khqr_events.count_documents({}), 1)
        await self.service.process_event()
        self.assertEqual(self.order()["status"], "pending_payment")
        await self.service.process_attempt()
        self.mongo.khqr_events.update_one({}, {"$set": {"dueAt": 0}})
        await self.service.process_event()
        paid = self.order()
        self.assertEqual(paid["status"], "pending_fulfillment")
        self.assertIsNotNone(paid["paidAt"])
        self.assertEqual(paid["khqrSettledPaymentId"], PAYMENT_ID)
        self.assertEqual((await self.event("event-two", provider_payment("Expired"))).status_code, 204)
        await self.service.process_event()
        self.assertEqual(self.order()["paidAt"], paid["paidAt"])
        self.assertEqual((await self.service.latest(ORDER))["state"], "Paid")

    async def test_create_is_not_proof_and_get_paid_is_required(self):
        self.responses = [httpx.Response(200, json=self.created("Paid"))]
        await self.start()
        await self.service.process_attempt()
        self.assertEqual(self.order()["status"], "pending_payment")
        self.responses = [httpx.Response(200, json={"ok": True, "payment": provider_payment("Paid")})]
        self.make_due()
        await self.service.process_attempt()
        self.assertEqual(self.reads, [PAYMENT_ID])
        self.assertEqual(self.order()["status"], "pending_fulfillment")

    async def test_underpaid_and_paid_with_wrong_amount_do_not_queue_fulfillment(self):
        await self.start()
        await self.service.process_attempt()
        for event_id, status, amount in (("short", "UnderPaid", 0), ("wrong", "Paid", 0.02)):
            self.assertEqual((await self.event(event_id, provider_payment(status, amount))).status_code, 204)
            await self.service.process_event()
            self.assertEqual(self.order()["paymentIssue"], "underpaid")
            self.assertEqual(self.order()["status"], "pending_payment")
            self.assertNotIn("fulfillmentDueAt", self.order())
        self.assertEqual((await self.start(1)).json()["payment"]["status"], "UnderPaid")
        self.assertEqual(self.mongo.khqr_attempts.count_documents({}), 1)

    async def test_rate_limit_reschedules_creation_and_shares_cooldown(self):
        self.responses = [httpx.Response(429, headers={"Retry-After": "80"})]
        await self.start()
        now = time.time()
        await self.service.process_attempt()
        attempt = await self.service.latest(ORDER)
        self.assertGreaterEqual(attempt["dueAt"], now + 80)
        self.service.limiter.cooldown.assert_awaited_once_with(80)
        self.assertFalse(await self.service.process_attempt())

    async def test_pending_lookup_adds_valid_app_links_to_an_existing_qr(self):
        await self.start()
        await self.service.process_attempt()
        self.responses = [httpx.Response(200, json={
            "ok": True, "payment": {**provider_payment(), "aba_deeplink": ABA_LINK,
                                   "aba_deeplink_android": ANDROID_LINK},
        })]
        self.make_due()
        await self.service.process_attempt()
        payment = (await self.client.get(f"/api/orders/{ORDER}")).json()["payment"]
        self.assertEqual(payment["abaDeepLink"], ABA_LINK)
        self.assertEqual(payment["abaAndroidDeepLink"], ANDROID_LINK)
        self.assertIn("qrImage", payment)

    def test_aba_links_reject_external_hosts_javascript_and_other_android_packages(self):
        self.assertIsNone(aba_payment_link(ABA_LINK.replace("ababank.com", "example.test")))
        self.assertIsNone(aba_payment_link("javascript:alert(1)"))
        self.assertIsNone(aba_payment_link(ANDROID_LINK.replace("com.paygo24.ibank", "com.other.app"), android=True))
