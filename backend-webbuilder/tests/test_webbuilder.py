import asyncio
import hashlib
import hmac
import io
import json
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timezone
from email.utils import format_datetime
from itertools import islice
from unittest.mock import AsyncMock, patch

import httpx
import mongomock
from fastapi import FastAPI, Request
from PIL import Image

from app.auth import get_current_user_optional
from app.config import Settings
from app.db import db_manager
from app.routes import admin, orders, storefront
from app.services import fulfillment, khqr_checkout
from app.services.webbuilder import (
    MAX_BODY, OrderRequest, WebBuilderClient, WebBuilderError, idempotency_key, retry_after_seconds,
)

FAKE_KEY = "unit-test-bearer"
SECRET = "unit-test-webhook-secret"
PRODUCT = {
    "id": "ml.KH:007", "name": "100 Diamonds", "game_code": "ml-kh", "regions": ["KH"],
    "price_cents": 121, "currency": "USD", "orderable": True, "requires_zone": True,
}


class AsyncCursor:
    def __init__(self, cursor):
        self.cursor = cursor

    def sort(self, *args):
        self.cursor = self.cursor.sort(*args)
        return self

    def limit(self, count):
        self.cursor = self.cursor.limit(count)
        return self

    async def to_list(self, length):
        return list(self.cursor) if length is None else list(islice(self.cursor, length))


class AsyncCollection:
    def __init__(self, collection):
        self.collection = collection

    def find(self, *args, **kwargs):
        return AsyncCursor(self.collection.find(*args, **kwargs))

    def aggregate(self, *args, **kwargs):
        return AsyncCursor(self.collection.aggregate(*args, **kwargs))

    def __getattr__(self, name):
        async def invoke(*args, **kwargs):
            return getattr(self.collection, name)(*args, **kwargs)
        return invoke


class TestDatabase:
    def __init__(self):
        self.mongo = mongomock.MongoClient().db

    def __getitem__(self, name):
        return AsyncCollection(self.mongo[name])


class ClientTests(unittest.IsolatedAsyncioTestCase):
    def client(self, handler):
        self.sleep = AsyncMock()
        self.limit = AsyncMock()
        self.cooldown = AsyncMock()
        client = WebBuilderClient(
            FAKE_KEY, self.limit, self.cooldown, transport=httpx.MockTransport(handler), sleep=self.sleep
        )
        self.addAsyncCleanup(client.close)
        return client

    async def test_credentials_latch_and_redact_response(self):
        def respond(request):
            self.assertEqual(request.url.path, "/v1/balance")
            self.assertEqual(request.headers["Authorization"], "Bearer " + FAKE_KEY)
            self.assertNotIn("X-API-Key", request.headers)
            return httpx.Response(401, json={"detail": FAKE_KEY})

        client = self.client(respond)
        with self.assertLogs("app.services.webbuilder", "WARNING") as emitted:
            for _ in range(2):
                with self.assertRaisesRegex(WebBuilderError, "^invalid_credentials$"):
                    await client.balance()
        self.assertEqual(self.limit.await_count, 1)
        self.assertNotIn(FAKE_KEY, "".join(emitted.output))

    async def test_409_does_not_retry(self):
        request = OrderRequest(product_id=1, player_id="123")
        for detail, expected in (
            ("insufficient reseller balance", "insufficient_balance"),
            ({"code": "product_mapping_error"}, "mapping_conflict"),
            ("idempotency mismatch", "idempotency_conflict"),
            ("other", "conflict"),
        ):
            with self.subTest(detail=detail):
                client = self.client(lambda _: httpx.Response(409, json={"detail": detail}))
                with self.assertRaisesRegex(WebBuilderError, f"^{expected}$"):
                    await client.create_order(request.body(), idempotency_key("EGO-order"), attempts=3)
                self.sleep.assert_not_awaited()
                self.limit.assert_awaited_once()

    async def test_retry_after_and_503_backoff(self):
        statuses = iter([
            httpx.Response(429, headers={"Retry-After": "2"}),
            httpx.Response(503),
            httpx.Response(200, json={"available_cents": 55, "reserved_cents": 10}),
        ])
        client = self.client(lambda _: next(statuses))
        balance = await client.balance()
        self.assertEqual((balance.available_cents, balance.reserved_cents), (55, 10))
        self.cooldown.assert_awaited_once_with(2)
        delays = [call.args[0] for call in self.sleep.await_args_list]
        self.assertEqual(len(delays), 2)
        self.assertTrue(all(2 <= delay <= 2.5 for delay in delays))
        header = format_datetime(datetime.fromtimestamp(time.time() + 60, timezone.utc), usegmt=True)
        self.assertLessEqual(58, retry_after_seconds(header))
        throttled = self.client(lambda _: httpx.Response(429, headers={"Retry-After": "120"}))
        with self.assertRaises(WebBuilderError) as error:
            await throttled.balance()
        self.assertEqual(error.exception.retry_after, 120)
        self.sleep.assert_not_awaited()

    async def test_timeout_retries_use_exact_bytes_and_key_for_201_and_200(self):
        calls = []
        responses = iter([None, 201, 200])

        def respond(request):
            calls.append((request.headers["Idempotency-Key"], request.content))
            code = next(responses)
            if code is None:
                raise httpx.ReadTimeout("unit timeout", request=request)
            return httpx.Response(code, json={"id": "wb-1", "status": "queued"})

        client = self.client(respond)
        body = OrderRequest(product_id="opaque:id", player_id="007", zone_id="0008").body()
        key = idempotency_key("EGO-local")
        created = await client.create_order(body, key, attempts=2)
        duplicate = await client.create_order(body, key)
        self.assertEqual(created.order_id, duplicate.order_id)
        self.assertEqual(calls, [(key, body)] * 3)
        with self.assertRaisesRegex(WebBuilderError, "body_too_large"):
            await client.create_order(b"x" * (MAX_BODY + 1), key)
        self.assertEqual(len(calls), 3)

    async def test_non_retryable_http_errors(self):
        for status, kind in [(400, "invalid_request"), (422, "invalid_request"),
                             (403, "forbidden"), (404, "not_found")]:
            with self.subTest(status=status):
                client = self.client(lambda _: httpx.Response(status))
                with self.assertRaises(WebBuilderError) as caught:
                    await client.products()
                self.assertEqual(caught.exception.kind, kind)
                self.limit.assert_awaited_once()
                self.sleep.assert_not_awaited()


class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = TestDatabase()
        self.settings = Settings(_env_file=None, khqr_payment_payload="merchant-test-qr",
                                 webbuilder_webhook_secret=SECRET)
        self.db.mongo.orders.create_index("orderId", unique=True)
        await fulfillment.migrate(self.db)
        self.post_calls = []
        self.product_calls = 0
        self.create_responses = []
        self.poll_responses = []
        self.catalog_response = [PRODUCT]
        self.player_response = httpx.Response(200, json={
            "found": True, "username": "Verified Gamer", "detected_region": "Cambodia",
        })
        self.db.mongo.games.insert_one({"slug": "ml", "name": "Mobile Game", "active": True})
        self.db.mongo.packages.insert_one(
            {"_id": "diamonds", "gameSlug": "ml", "name": "100 Diamonds", "active": True, "priceUsd": 1.99,
             "webbuilderProductId": PRODUCT["id"]}
        )
        self.client_upstream = WebBuilderClient(
            FAKE_KEY, AsyncMock(), AsyncMock(), transport=httpx.MockTransport(self.upstream), sleep=AsyncMock()
        )
        self.addAsyncCleanup(self.client_upstream.close)
        self.service = fulfillment.Fulfillment(self.db, self.client_upstream)
        self.enterContext(patch.object(fulfillment, "integration", self.service))
        self.enterContext(patch.object(db_manager, "db", self.db))
        self.enterContext(patch.object(orders, "get_settings", return_value=self.settings))
        self.enterContext(patch.object(storefront, "get_settings", return_value=self.settings))

        app = FastAPI()
        app.include_router(orders.router)
        app.include_router(admin.router)
        app.include_router(storefront.router)

        async def test_user(request: Request):
            role = request.headers.get("test-role")
            return {"email": f"{role}@example.test", "role": role} if role else None

        app.dependency_overrides[get_current_user_optional] = test_user
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def upstream(self, request):
        path = request.url.path
        if path == "/v1/products":
            self.product_calls += 1
            return httpx.Response(200, json={"data": self.catalog_response})
        if path == "/v1/players/check":
            self.assertEqual(json.loads(request.content), {
                "product_id": PRODUCT["id"], "player_id": "0007", "zone_id": "004",
            })
            return self.player_response
        if path == "/v1/orders" and request.method == "POST":
            self.post_calls.append((request.headers["Idempotency-Key"], request.content))
            if self.create_responses:
                response = self.create_responses.pop(0)
                if response is None:
                    raise httpx.ReadTimeout("unit timeout", request=request)
                return response
            return httpx.Response(201, json={"order_id": "12345", "status": "queued"})
        if path == "/v1/orders/12345" and request.method == "GET":
            return self.poll_responses.pop(0)
        self.fail(f"Unexpected mock route {path}")

    async def checkout(self):
        fields = {"gameSlug": "ml", "packageId": "diamonds", "userId": "0007", "zoneId": "004"}
        verification = await self.client.post("/api/verify-account", json=fields)
        self.assertEqual(verification.status_code, 200, verification.text)
        self.assertEqual(verification.json()["nickname"], "Verified Gamer")
        self.assertEqual(verification.json()["region"], "Cambodia")
        fields["verificationId"] = verification.json()["verificationId"]
        duplicate = await asyncio.gather(
            self.client.post("/api/orders", json=fields),
            self.client.post("/api/orders", json=fields),
        )
        self.assertTrue(all(response.status_code == 200 for response in duplicate), duplicate)
        order_id = duplicate[0].json()["orderId"]
        self.assertEqual(duplicate[1].json()["orderId"], order_id)
        self.assertNotIn("webbuilderRequestBody", duplicate[0].json())
        self.assertEqual(self.saved(order_id)["webbuilderPriceSnapshot"]["price_cents"], 121)
        self.assertEqual(self.saved(order_id)["webbuilderPriceSnapshot"]["retail_cents"], 199)
        self.assertEqual(self.db.mongo.orders.count_documents({"orderId": order_id}), 1)
        self.assertFalse(await self.service.process_order())
        return order_id

    def saved(self, order_id):
        return self.db.mongo.orders.find_one({"orderId": order_id})

    async def pay(self, order_id, reference="unit-bank-1", amount=199, role="admin"):
        headers = {"test-role": role} if role else {}
        return await self.client.post(
            f"/api/orders/{order_id}/confirm-payment",
            json={"bankReference": reference, "amountCents": amount}, headers=headers,
        )

    def due(self, order_id):
        self.db.mongo.orders.update_one({"orderId": order_id}, {"$set": {"fulfillmentDueAt": 0}})

    async def test_checkout_payment_and_restart_safe_status_sequence(self):
        order_id = await self.checkout()
        self.assertEqual((await self.pay(order_id, role=None)).status_code, 401)
        self.assertEqual((await self.pay(order_id, role="customer")).status_code, 403)
        self.assertEqual((await self.pay(order_id, amount=198)).status_code, 422)
        self.assertEqual((await self.pay(order_id)).json()["status"], "pending_fulfillment")
        self.assertEqual((await self.pay(order_id)).status_code, 200)
        override = await self.client.patch(f"/api/admin/orders/{order_id}/status",
                                           headers={"test-role": "admin"}, json={"status": "completed"})
        self.assertEqual(override.status_code, 409)
        self.create_responses = [None, httpx.Response(200, json={"id": "12345", "status": "queued"})]
        await self.service.process_order()
        self.assertEqual(self.saved(order_id)["fulfillmentIssue"], "timeout")
        self.due(order_id)
        self.service = fulfillment.Fulfillment(self.db, self.client_upstream)
        await asyncio.gather(self.service.process_order(), self.service.process_order())
        self.assertEqual(len(self.post_calls), 2)
        self.assertEqual(self.post_calls[0], self.post_calls[1])
        self.assertEqual(
            self.saved(order_id)["webbuilderRequestHash"], hashlib.sha256(self.post_calls[0][1]).hexdigest()
        )
        self.assertEqual(self.saved(order_id)["webbuilderStatus"], "queued")
        for status, delay in (("submitting", 4), ("pending", 8), ("pending", 15), ("succeeded", None)):
            self.due(order_id)
            self.poll_responses.append(httpx.Response(200, json={"id": "12345", "status": status}))
            before = time.time()
            await self.service.process_order()
            saved = self.saved(order_id)
            self.assertEqual(saved["webbuilderStatus"], status)
            if delay:
                self.assertEqual(saved["status"], "pending_fulfillment")
                self.assertIsNone(saved["deliveredAt"])
                self.assertGreaterEqual(saved["fulfillmentDueAt"], before + delay)
            else:
                self.assertEqual(saved["status"], "completed")
                self.assertIsNotNone(saved["deliveredAt"])
                self.assertNotIn("fulfillmentDueAt", saved)

    async def test_payment_reference_cannot_be_reused_for_another_order(self):
        first = await self.checkout()
        second = await self.checkout()
        self.assertEqual((await self.pay(first)).status_code, 200)
        self.assertEqual((await self.pay(second)).status_code, 409)
        self.assertEqual(self.saved(second)["status"], "pending_payment")

    async def test_insufficient_supplier_balance_pauses_for_operator(self):
        order_id = await self.checkout()
        await self.pay(order_id)
        self.create_responses = [httpx.Response(409, json={"detail": "insufficient balance"})]
        await self.service.process_order()
        self.assertEqual(self.saved(order_id)["fulfillmentIssue"], "insufficient_balance")
        self.assertFalse(await self.service.process_order())
        await self.client.post(f"/api/admin/orders/{order_id}/resume-fulfillment", headers={"test-role": "admin"})
        await self.service.process_order()
        self.assertEqual(len(self.post_calls), 2)
        self.assertEqual(self.post_calls[0], self.post_calls[1])

    async def test_worker_persists_429_and_503_backoff(self):
        order_id = await self.checkout()
        await self.pay(order_id)
        self.create_responses = [
            httpx.Response(429, headers={"Retry-After": "75"}),
            httpx.Response(503),
            httpx.Response(201, json={"id": "12345", "status": "queued"}),
        ]
        for expected_delay in (75, 4):
            before = time.time()
            self.assertTrue(await self.service.process_order())
            saved = self.saved(order_id)
            self.assertGreaterEqual(saved["fulfillmentDueAt"], before + expected_delay)
            self.assertIsNone(saved["deliveredAt"])
            self.assertFalse(await self.service.process_order())
            self.due(order_id)
        await self.service.process_order()
        self.assertEqual(self.post_calls, [self.post_calls[0]] * 3)

    async def test_failed_is_final(self):
        order_id = await self.checkout()
        await self.pay(order_id)
        self.create_responses = [httpx.Response(201, json={"id": "12345", "status": "failed"})]
        await self.service.process_order()
        self.assertEqual(self.saved(order_id)["status"], "failed")
        self.assertIsNone(self.saved(order_id)["deliveredAt"])
        self.assertFalse(await self.service.process_order())

    async def test_manual_review_stops_retries(self):
        order_id = await self.checkout()
        await self.pay(order_id)
        await self.service.process_order()
        self.due(order_id)
        self.poll_responses = [httpx.Response(200, json={"id": "12345", "status": "manual_review"})]
        await self.service.process_order()
        self.assertEqual(self.saved(order_id)["status"], "pending_fulfillment")
        self.assertEqual(self.saved(order_id)["fulfillmentIssue"], "manual_review")
        self.assertFalse(await self.service.process_order())
        response = await self.client.post(f"/api/admin/orders/{order_id}/resume-fulfillment",
                                          headers={"test-role": "admin"})
        self.assertEqual(response.status_code, 409)
        self.poll_responses = [httpx.Response(200, json={"id": "12345", "status": "pending"})]
        response = await self.client.post(f"/api/admin/orders/{order_id}/reconcile-review",
                                          headers={"test-role": "admin"})
        self.assertEqual(response.json()["webbuilderStatus"], "manual_review")
        self.assertFalse(await self.service.process_order())
        raw = b'{"event":"order.succeeded","data":{"id":"12345"}}'
        self.assertEqual((await self.webhook(raw)).status_code, 200)
        await self.service.apply_event()
        self.assertEqual(self.saved(order_id)["status"], "completed")

    async def webhook(self, raw, event="evt-one", timestamp=None, tampered=False):
        timestamp = timestamp or str(int(time.time()))
        signature = hmac.new(SECRET.encode(), timestamp.encode() + b"." + raw, hashlib.sha256).hexdigest()
        return await self.client.post("/api/webhooks/webbuilder", content=raw + (b" " if tampered else b""),
                                      headers={"X-WebBuilder-Event": event, "X-WebBuilder-Timestamp": timestamp,
                                               "X-WebBuilder-Signature": signature})

    async def test_webhook_replay_raw_signature_freshness_and_early_delivery(self):
        order_id = await self.checkout()
        await self.pay(order_id)
        raw = b'{ "type": "order.failed", "data": { "order_id": "12345" } }'
        self.assertEqual((await self.webhook(raw, tampered=True)).status_code, 401)
        stale = str(int(time.time()) - 301)
        self.assertEqual((await self.webhook(raw, timestamp=stale)).status_code, 401)
        self.assertEqual((await self.webhook(b"x" * (MAX_BODY + 1))).status_code, 413)
        events = self.db.mongo.webbuilder_events
        self.assertEqual(events.count_documents({}), 0)
        self.assertEqual((await self.webhook(raw)).status_code, 200)
        self.assertEqual((await self.webhook(raw)).status_code, 200)
        self.assertEqual((await self.webhook(raw + b" ")).status_code, 409)
        self.assertEqual(events.count_documents({}), 1)
        await self.service.apply_event()
        self.assertEqual(self.saved(order_id)["status"], "pending_fulfillment")
        self.assertNotIn("appliedAt", events.find_one())
        await self.service.process_order()
        events.update_one({}, {"$set": {"nextApplyAt": 0}})
        await self.service.apply_event()
        self.assertEqual(self.saved(order_id)["status"], "failed")
        self.assertIn("appliedAt", events.find_one())
        final = b'{"event":"order.succeeded","data":{"id":"12345"}}'
        self.assertEqual((await self.webhook(final, event="evt-final")).status_code, 200)
        await self.service.apply_event()
        self.assertEqual(self.saved(order_id)["status"], "failed")

    async def test_catalog_refresh_zone_and_changed_price_before_checkout(self):
        fields = {"gameSlug": "ml", "packageId": "diamonds", "userId": "0007", "zoneId": ""}
        self.assertEqual((await self.client.post("/api/verify-account", json=fields)).status_code, 422)
        fields["zoneId"] = "004"
        proof = await self.client.post("/api/verify-account", json=fields)
        self.assertEqual(self.product_calls, 1)
        self.assertEqual(proof.status_code, 200)
        fields["verificationId"] = proof.json()["verificationId"]
        self.db.mongo.webbuilder_catalog.update_one({}, {"$set": {"syncedAt": int(time.time()) - 3601}})
        self.catalog_response = [{**PRODUCT, "price_cents": 123}]
        response = await self.client.post("/api/orders", json=fields)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.product_calls, 2)
        self.assertEqual(self.db.mongo.orders.count_documents({}), 0)

    async def test_rejected_or_unavailable_player_check_does_not_issue_verification(self):
        fields = {"gameSlug": "ml", "packageId": "diamonds", "userId": "0007", "zoneId": "004"}
        for upstream, status in (
            (httpx.Response(422), 422),
            (httpx.Response(503), 503),
            (httpx.Response(200, json={"verified": False, "username": "Unverified", "region": "Cambodia"}), 422),
            (httpx.Response(200, json={"found": False, "username": None, "detected_region": None}), 422),
        ):
            self.player_response = upstream
            response = await self.client.post("/api/verify-account", json=fields)
            self.assertEqual(response.status_code, status)
            self.assertNotIn("nickname", response.json())
            self.assertNotIn("verificationId", response.json())
        self.assertEqual(self.db.mongo.webbuilder_verifications.count_documents({}), 0)

    async def test_checkout_queues_dynamic_payment_and_rejects_manual_confirmation(self):
        gateway = khqr_checkout.PaymentCheckout(self.db, AsyncMock())
        await gateway.migrate()
        with patch.object(khqr_checkout, "checkout", gateway):
            order_id = await self.checkout()
            response = await self.client.get(f"/api/orders/{order_id}")
            self.assertEqual(response.json()["payment"], {"status": "Creating", "generation": 1})
            self.assertEqual(response.json()["khqrString"], "")
            self.assertEqual(self.db.mongo.khqr_attempts.count_documents({"orderId": order_id}), 1)
            self.assertEqual((await self.pay(order_id)).status_code, 409)
            self.assertFalse(await self.service.process_order())

    async def test_admin_settings_pause_new_checkout_and_update_support_and_promos(self):
        self.db.mongo.storefront.insert_one({"key": "main", "paymentMethods": [
            {"id": "aba_khqr_v2", "name": "ABA KHQR", "enabled": True},
        ]})
        self.db.mongo.promos.insert_one({"code": "SPRING", "active": True, "discountPercent": 5})
        path = "/api/admin/storefront/settings"
        self.assertEqual((await self.client.patch(path, json={"khqrEnabled": False})).status_code, 401)
        update = await self.client.patch(path, json={
            "khqrEnabled": False, "maintenanceMode": True, "telegramUrl": "https://t.me/shop_support",
        }, headers={"test-role": "admin"})
        self.assertEqual(update.status_code, 200)
        self.assertEqual(update.json()["telegramUrl"], "https://t.me/shop_support")
        game = (await self.client.get("/api/games/ml")).json()
        self.assertTrue(game["maintenanceMode"])
        self.assertEqual(game["paymentMethods"], [])
        checkout = await self.client.post("/api/orders", json={
            "gameSlug": "ml", "packageId": "diamonds", "userId": "0007", "verificationId": "a" * 32,
        })
        self.assertEqual(checkout.status_code, 503)
        promo = await self.client.patch("/api/admin/promos/SPRING", json={"active": False}, headers={"test-role": "admin"})
        self.assertEqual(promo.status_code, 200)
        self.assertEqual((await self.client.post("/api/promo/validate", json={"code": "SPRING"})).status_code, 404)

    async def test_admin_package_editor_updates_catalog_without_changing_supplier_mapping(self):
        headers = {"test-role": "admin"}
        path = "/api/admin/packages/diamonds"
        self.assertEqual((await self.client.get(path)).status_code, 401)
        details = (await self.client.get(path, headers=headers)).json()
        self.assertEqual(details["supplierCostCents"], PRODUCT["price_cents"])
        self.assertEqual(details["supplier"], "WebBuilder")
        changes = {"name": "Edited pack", "amountLabel": "100", "packageCategory": "best-selling",
                   "priceUsd": 2.49, "bonusLabel": "Offer", "sortOrder": 0, "active": True}
        self.assertEqual((await self.client.put(path, headers=headers, json={
            **changes, "supplierCostCents": 1,
        })).status_code, 422)
        with TemporaryDirectory() as upload_dir, patch.object(admin, "PACKAGE_ICON_DIR", Path(upload_dir)):
            image = io.BytesIO()
            Image.new("RGB", (32, 32)).save(image, format="PNG")
            upload_path = "/api/admin/uploads/package-icon"
            bad = await self.client.post(upload_path, headers=headers, files={"file": ("bad.png", b"bad", "image/png")})
            self.assertEqual(bad.status_code, 422)
            uploaded = await self.client.post(upload_path, headers=headers, files={"file": ("icon.png", image.getvalue(), "image/png")})
            self.assertEqual(uploaded.status_code, 201)
            changes["iconUrl"] = uploaded.json()["url"]
            response = await self.client.put(path, headers=headers, json=changes)
            self.assertEqual(response.status_code, 200)
            game = (await self.client.get("/api/games/ml")).json()
            self.assertEqual(game["packages"][0]["iconUrl"], changes["iconUrl"])
            self.assertEqual(game["packages"][0]["priceUsd"], 2.49)
            self.assertEqual(game["game"]["lowestPrice"], 2.49)
            self.assertEqual(game["packages"][0]["sortOrder"], 0)
            self.assertEqual(self.db.mongo.packages.find_one({"_id": "diamonds"})["webbuilderProductId"], PRODUCT["id"])
            self.assertEqual((await self.client.put(path, headers=headers, json={**changes, "active": False})).status_code, 200)
            self.assertEqual((await self.client.get("/api/games/ml")).json()["packages"], [])
            self.assertEqual((await self.client.get(path, headers=headers)).json()["active"], False)

    async def test_one_verification_can_buy_another_package_in_the_same_supplier_scope(self):
        self.catalog_response.extend([
            {**PRODUCT, "id": "ml.KH:008", "price_cents": 250},
            {**PRODUCT, "id": "ml.SG:008", "regions": ["SG"]},
            {**PRODUCT, "id": "other.KH:008", "game_code": "other-kh"},
        ])
        for package_id, product_id in (
            ("diamonds-large", "ml.KH:008"),
            ("diamonds-sg", "ml.SG:008"),
            ("diamonds-other", "other.KH:008"),
        ):
            self.db.mongo.packages.insert_one({
                "_id": package_id, "gameSlug": "ml", "name": package_id,
                "active": True, "priceUsd": 3.25, "webbuilderProductId": product_id,
            })
        fields = {"gameSlug": "ml", "packageId": "diamonds", "userId": "0007", "zoneId": "004"}
        verified = await self.client.post("/api/verify-account", json=fields)
        self.assertEqual(verified.status_code, 200)
        purchase = {**fields, "verificationId": verified.json()["verificationId"], "expectedTotalCents": 325}
        for package_id in ("diamonds-sg", "diamonds-other"):
            mismatch = await self.client.post("/api/orders", json={**purchase, "packageId": package_id})
            self.assertEqual(mismatch.status_code, 409)
        alternate = {**purchase, "packageId": "diamonds-large"}
        changed = await self.client.post("/api/orders", json={**alternate, "expectedTotalCents": 324})
        self.assertEqual(changed.status_code, 409)
        self.assertEqual(self.db.mongo.orders.count_documents({}), 0)
        result = await self.client.post("/api/orders", json=alternate)
        self.assertEqual(result.status_code, 200, result.text)
        saved = self.saved(result.json()["orderId"])
        self.assertEqual(json.loads(saved["webbuilderRequestBody"])["product_id"], "ml.KH:008")
        self.assertEqual(saved["nickname"], "Verified Gamer")
        self.assertEqual(saved["webbuilderPriceSnapshot"]["retail_cents"], 325)
        self.assertEqual(self.db.mongo.webbuilder_verifications.count_documents({}), 1)

    async def test_unauthenticated_and_stale_verification_cannot_create_purchase(self):
        fields = {"gameSlug": "ml", "packageId": "diamonds", "userId": "0007", "zoneId": "004"}
        proof = await self.client.post("/api/verify-account", json=fields, headers={"test-role": "customer"})
        fields["verificationId"] = proof.json()["verificationId"]
        self.assertEqual((await self.client.post("/api/orders", json=fields)).status_code, 409)
        self.db.mongo.webbuilder_verifications.update_one({}, {"$set": {"expiresAt": 0}})
        response = await self.client.post("/api/orders", json=fields, headers={"test-role": "customer"})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.db.mongo.orders.count_documents({}), 0)

    async def test_shared_rate_limit_obeys_stored_cooldown(self):
        first = fulfillment.MongoRateLimit(self.db)
        second = fulfillment.MongoRateLimit(self.db)
        await first.acquire()
        await first.cooldown(90)
        with self.assertRaises(WebBuilderError) as error:
            await second.acquire()
        self.assertEqual(error.exception.kind, "budget_busy")
        self.assertGreaterEqual(error.exception.retry_after, 89)
