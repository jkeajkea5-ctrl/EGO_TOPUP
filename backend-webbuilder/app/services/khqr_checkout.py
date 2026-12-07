"""Durable QR attempts and payment reconciliation."""
import asyncio
import hashlib
import hmac
import logging
import time
from datetime import datetime, timezone
from uuid import uuid4

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError, PyMongoError

from .fulfillment import MongoRateLimit
from .khqrpay import KHQRPayClient, MAX_PAYMENT_CENTS, Payment, PaymentError
from .webbuilder import WebBuilderError

logger = logging.getLogger(__name__)
REISSUABLE = {"Expired", "Failed"}
LEASE_SECONDS = 45
POLL_SECONDS = 3


class PaymentCheckout:
    def __init__(self, db, client: KHQRPayClient, webhook_url: str | None = None):
        self.db = db
        self.client = client
        self.webhook_url = webhook_url
        self.attempts = db["khqr_attempts"]
        self.events = db["khqr_events"]
        self.orders = db["orders"]
        self.limiter = MongoRateLimit(db, bucket="khqr", interval=0.15)

    async def migrate(self):
        await self.attempts.create_index([("orderId", 1), ("generation", -1)], unique=True)
        await self.attempts.create_index("providerId", unique=True, sparse=True)
        await self.attempts.create_index("dueAt")
        await self.events.create_index("dueAt")
        await self.db["webbuilder_control"].update_one(
            {"_id": "khqr"}, {"$setOnInsert": {"nextAt": 0}}, upsert=True
        )

    async def latest(self, order_id: str):
        return await self.attempts.find_one({"orderId": order_id}, sort=[("generation", -1)])

    async def start(self, order: dict, previous: int | None):
        latest = await self.latest(order["orderId"])
        if order["status"] != "pending_payment" or order.get("paidAt") or order.get("paymentIssue") == "underpaid":
            return latest
        if latest and (latest["state"] not in REISSUABLE or latest["generation"] != previous):
            return latest
        if not latest and previous is not None:
            raise PaymentError("stale_attempt")
        generation = latest["generation"] + 1 if latest else 1
        amount = order["webbuilderPriceSnapshot"]["retail_cents"]
        if not 1 <= amount <= MAX_PAYMENT_CENTS:
            raise PaymentError("invalid_amount")
        attempt_id = f'{order["orderId"]}:{generation}'
        attempt = {
            "_id": attempt_id, "orderId": order["orderId"], "generation": generation,
            "idempotencyKey": "ego-khqr:" + hashlib.sha256(attempt_id.encode()).hexdigest(),
            "amountCents": amount, "webhookUrl": self.webhook_url,
            "state": "Creating", "dueAt": time.time(),
        }
        try:
            await self.attempts.insert_one(attempt)
        except DuplicateKeyError:
            latest = await self.attempts.find_one({"_id": attempt_id})
            if latest:
                return latest
            raise PaymentError("unavailable") from None
        return attempt

    @staticmethod
    def customer_view(attempt: dict | None) -> dict | None:
        if not attempt:
            return None
        result = {"status": attempt["state"], "generation": attempt["generation"]}
        if attempt["state"] == "Pending":
            result.update(attempt.get("customer", {}))
        if attempt.get("lastError"):
            result["retrying"] = True
        return result

    async def record_event(self, delivery: str, payment: Payment, raw: bytes) -> None:
        digest = hashlib.sha256(raw).hexdigest()
        try:
            await self.events.insert_one({
                "_id": delivery, "hash": digest,
                "payment": payment.model_dump(mode="json"), "dueAt": time.time(), "receivedAt": int(time.time()),
            })
        except DuplicateKeyError:
            saved = await self.events.find_one({"_id": delivery})
            if not saved:
                raise PaymentError("unavailable") from None
            if not hmac.compare_digest(saved["hash"], digest):
                raise PaymentError("delivery_conflict") from None

    async def reconcile(self, attempt: dict, payment: Payment, lease: str | None = None) -> None:
        if payment.id != attempt["providerId"]:
            raise PaymentError("mismatched_payment")
        if attempt.get("md5") and payment.md5 and not hmac.compare_digest(attempt["md5"], payment.md5):
            raise PaymentError("mismatched_payment")
        state = payment.status
        mismatch = payment.amount_cents != attempt["amountCents"]
        if mismatch and state not in {"UnderPaid", "Paid"}:
            raise PaymentError("mismatched_amount")
        if state == "Paid" and mismatch:
            state = "UnderPaid"
        if state == "Paid":
            paid = await self.orders.update_one(
                {"orderId": attempt["orderId"], "paymentProvider": "khqrpay",
                 "status": "pending_payment", "paidAt": None,
                 "webbuilderPriceSnapshot.retail_cents": payment.amount_cents},
                {"$set": {
                    "paidAt": datetime.now(timezone.utc).isoformat(), "status": "pending_fulfillment",
                    "khqrSettledPaymentId": payment.id, "fulfillmentDueAt": time.time(),
                }, "$unset": {"paymentIssue": ""}},
            )
            if not paid.matched_count:
                order = await self.orders.find_one({"orderId": attempt["orderId"]})
                if not order or order.get("khqrSettledPaymentId") != payment.id:
                    await self.orders.update_one(
                        {"orderId": attempt["orderId"], "paymentProvider": "khqrpay"},
                        {"$set": {"paymentIssue": "additional_payment"}},
                    )
                    logger.error("KHQR PAY settlement requires review for order %s", attempt["orderId"])
        elif state == "UnderPaid":
            await self.orders.update_one(
                {"orderId": attempt["orderId"], "paymentProvider": "khqrpay", "paidAt": None},
                {"$set": {"paymentIssue": "underpaid"}},
            )
            logger.warning("KHQR PAY amount requires review for order %s", attempt["orderId"])

        query = {"_id": attempt["_id"]}
        if lease:
            query["lease"] = lease
        if state == "UnderPaid":
            query["state"] = {"$ne": "Paid"}
        elif state != "Paid":
            query["state"] = {"$in": ["Creating", "Pending"]}
        updates = {"$set": {"state": state, "providerStatus": payment.status, "failures": 0},
                   "$unset": {"lease": "", "lastError": ""}}
        if state == "Pending":
            updates["$set"]["dueAt"] = time.time() + POLL_SECONDS
        else:
            updates["$unset"]["dueAt"] = ""
        await self.attempts.update_one(query, updates)

    async def process_event(self) -> bool:
        now = time.time()
        event = await self.events.find_one_and_update(
            {"dueAt": {"$lte": now}}, {"$set": {"dueAt": now + 30}},
            sort=[("dueAt", 1)], return_document=ReturnDocument.AFTER,
        )
        if not event:
            return False
        payment = Payment.model_validate(event["payment"])
        attempt = await self.attempts.find_one({"providerId": payment.id})
        if attempt is None:
            if now - event["receivedAt"] > 86400:
                await self.events.update_one(
                    {"_id": event["_id"]}, {"$set": {"unmatchedAt": int(now)}, "$unset": {"dueAt": ""}}
                )
            return True
        try:
            await self.reconcile(attempt, payment)
        except PaymentError as error:
            logger.error("KHQR PAY event needs review for order %s: %s", attempt["orderId"], error.kind)
            await self.orders.update_one({"orderId": attempt["orderId"]},
                                         {"$set": {"paymentIssue": error.kind}})
        await self.events.update_one(
            {"_id": event["_id"]}, {"$set": {"appliedAt": int(time.time())}, "$unset": {"dueAt": ""}}
        )
        return True

    async def process_attempt(self) -> bool:
        now = time.time()
        lease = uuid4().hex
        attempt = await self.attempts.find_one_and_update(
            {"dueAt": {"$lte": now}}, {"$set": {"dueAt": now + LEASE_SECONDS, "lease": lease}},
            sort=[("dueAt", 1)], return_document=ReturnDocument.AFTER,
        )
        if not attempt:
            return False
        owned = {"_id": attempt["_id"], "lease": lease}
        try:
            if not attempt.get("providerId"):
                order = await self.orders.find_one({"orderId": attempt["orderId"]})
                if (not order or order.get("paidAt") or order["status"] != "pending_payment"
                        or order.get("paymentIssue") == "underpaid"):
                    await self.attempts.update_one(
                        owned, {"$set": {"state": "Cancelled"}, "$unset": {"dueAt": "", "lease": ""}}
                    )
                    return True
            await self.limiter.acquire()
            if attempt.get("providerId"):
                payment = await self.client.payment(attempt["providerId"])
                if payment.status == "Pending":
                    stored = attempt.get("customer", {})
                    links = {f"customer.{name}": value for name, value in payment.customer_links().items()
                             if stored.get(name) != value}
                    if links:
                        await self.attempts.update_one(owned, {"$set": links})
            else:
                payment = await self.client.create(
                    attempt["amountCents"], attempt["idempotencyKey"], attempt.get("webhookUrl")
                )
                details = payment.customer_details()
                fields = {"providerId": payment.id, "md5": payment.md5, "customer": details}
                result = await self.attempts.update_one(owned, {"$set": fields})
                if not result.matched_count:
                    return True
                attempt.update(fields)
                if payment.status != "Pending":
                    await self.attempts.update_one(
                        owned, {"$set": {"dueAt": time.time() + POLL_SECONDS}, "$unset": {"lease": ""}}
                    )
                    return True
            await self.reconcile(attempt, payment, lease)
        except (PaymentError, WebBuilderError, DuplicateKeyError) as error:
            kind = getattr(error, "kind", "provider_id_conflict")
            retry_after = getattr(error, "retry_after", 0)
            if kind == "rate_limited":
                await self.limiter.cooldown(max(5, retry_after))
            failures = attempt.get("failures", 0) + 1
            delay = max(5, retry_after, min(120, 4 ** min(failures, 4)))
            logger.warning("KHQR PAY reconciliation %s for order %s", kind, attempt["orderId"])
            await self.attempts.update_one(
                owned,
                {"$set": {"dueAt": time.time() + delay, "failures": failures, "lastError": kind},
                 "$unset": {"lease": ""}},
            )
        return True

    async def run(self) -> None:
        while True:
            try:
                event = await self.process_event()
                attempt = await self.process_attempt()
                if not (event or attempt):
                    await asyncio.sleep(0.5)
            except PyMongoError:
                logger.error("MongoDB unavailable for KHQR PAY reconciliation")
                await asyncio.sleep(2)


checkout: PaymentCheckout | None = None


def get_checkout() -> PaymentCheckout | None:
    return checkout
