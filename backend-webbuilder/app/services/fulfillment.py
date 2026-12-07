
"""Durable catalog, fulfillment queue, and signed webhook inbox."""
import asyncio
import hashlib
import hmac
import json
import logging
import random
import re
import time
from datetime import datetime, timezone
from uuid import uuid4

from pydantic import AliasChoices, BaseModel, Field, ValidationError
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError, PyMongoError

from .webbuilder import OrderId, Product, Status, SupplierOrder, WebBuilderClient, WebBuilderError

logger = logging.getLogger(__name__)
CATALOG_TTL = 3600
CATALOG_VERSION = 2
POLL_DELAYS = (2, 4, 8, 15)
WEBHOOK_TYPES = {"order.succeeded", "order.failed", "order.manual_review"}
TERMINAL = {"succeeded", "failed"}
INTERMEDIATE = {"queued", "submitting", "pending"}
LEASE_SECONDS = 90


class WebhookData(BaseModel):
    order_id: OrderId = Field(validation_alias=AliasChoices("order_id", "id"))


class WebhookEnvelope(BaseModel):
    type: str = Field(validation_alias=AliasChoices("type", "event"))
    data: WebhookData


def verify_webhook(secret: str, timestamp: str, signature: str, body: bytes, now: float) -> bool:
    if not re.fullmatch(r"[0-9]{1,12}", timestamp) or abs(now - int(timestamp)) > 300:
        return False
    signature = signature.removeprefix("sha256=")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", signature):
        return False
    expected = hmac.digest(secret.encode(), timestamp.encode("ascii") + b"." + body, "sha256")
    return hmac.compare_digest(expected, bytes.fromhex(signature))


def parse_webhook(raw: bytes) -> tuple[OrderId, Status]:
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and "data" not in data:
            data = {**data, "data": data}
        event = WebhookEnvelope.model_validate(data)
        if event.type not in WEBHOOK_TYPES:
            raise ValueError
    except (ValueError, ValidationError, RecursionError):
        raise WebBuilderError("invalid_webhook") from None
    return event.data.order_id, event.type.split(".", 1)[1]


async def migrate(db) -> None:
    await db["orders"].create_index("webbuilderOrderId", unique=True, sparse=True)
    await db["orders"].create_index("checkoutProofHash", unique=True, sparse=True)
    await db["orders"].create_index("bankPaymentReference", unique=True, sparse=True)
    await db["orders"].create_index("fulfillmentDueAt")
    await db["webbuilder_events"].create_index("nextApplyAt")
    await db["webbuilder_verifications"].create_index("purgeAt", expireAfterSeconds=0)
    await db["webbuilder_control"].update_one(
        {"_id": "rate"}, {"$setOnInsert": {"nextAt": 0}}, upsert=True
    )


class MongoRateLimit:
    """Share one conservative outbound budget across all processes on this database."""

    def __init__(self, db, *, bucket: str = "rate", interval: float = 0.55):
        self.control = db["webbuilder_control"]
        self.bucket = bucket
        self.interval = interval

    async def acquire(self) -> None:
        deadline = time.monotonic() + 3
        while True:
            now = time.time()
            granted = await self.control.update_one(
                {"_id": self.bucket, "nextAt": {"$lte": now}}, {"$set": {"nextAt": now + self.interval}}
            )
            if granted.modified_count:
                return
            control = await self.control.find_one({"_id": self.bucket})
            wait = max(0.025, control["nextAt"] - time.time()) if control else 3
            if time.monotonic() + wait > deadline:
                raise WebBuilderError("budget_busy", retry_after=wait)
            await asyncio.sleep(wait)

    async def cooldown(self, delay: float) -> None:
        await self.control.update_one({"_id": self.bucket}, {"$max": {"nextAt": time.time() + delay}})


def status_fields(order: SupplierOrder) -> dict:
    fields = {"webbuilderOrderId": order.order_id, "webbuilderStatus": order.status}
    if order.status == "succeeded":
        fields.update(status="completed", deliveredAt=datetime.now(timezone.utc).isoformat())
    elif order.status == "failed":
        fields.update(status="failed", deliveredAt=None)
    else:
        fields.update(status="pending_fulfillment", deliveredAt=None)
    if order.status == "manual_review":
        fields["fulfillmentIssue"] = "manual_review"
    return fields


class Fulfillment:
    def __init__(self, db, client: WebBuilderClient | None):
        self.db = db
        self.client = client
        self._catalog_lock = asyncio.Lock()
        self._refresh_after = 0.0
        self._catalog_error = "catalog_unavailable"

    async def catalog(self, *, background: bool = False, force: bool = False) -> list[Product]:
        if not self.client:
            raise WebBuilderError("not_configured")
        catalog = self.db["webbuilder_catalog"]
        async with self._catalog_lock:
            snapshot = await catalog.find_one({"_id": "published"})
            now = int(time.time())
            max_age = 3500 if background else CATALOG_TTL
            if (not force and snapshot and snapshot.get("version") == CATALOG_VERSION
                    and now - snapshot["syncedAt"] < max_age):
                return [Product.model_validate(item) for item in snapshot["products"]]
            if now < self._refresh_after:
                raise WebBuilderError(self._catalog_error)
            try:
                products = await self.client.products()
                if len({item.product_id for item in products}) != len(products):
                    raise WebBuilderError("duplicate_product_id")
                await catalog.replace_one(
                    {"_id": "published"},
                    {"_id": "published", "syncedAt": int(time.time()), "version": CATALOG_VERSION,
                     "products": [item.model_dump() for item in products]},
                    upsert=True,
                )
                return products
            except WebBuilderError as error:
                self._catalog_error = error.kind
                self._refresh_after = int(time.time()) + max(30, error.retry_after)
                raise

    async def product_for(self, package: dict) -> Product:
        product_id = package.get("webbuilderProductId", package.get("supplierProductId"))
        if product_id is None:
            raise WebBuilderError("unmapped_package")
        products = await self.catalog()
        for product in products:
            if product.product_id == product_id and product.orderable and product.currency == "USD":
                return product
        raise WebBuilderError("product_unavailable")

    async def record_event(self, event_id: str, order_id: OrderId, status: Status, digest: str) -> None:
        events = self.db["webbuilder_events"]
        try:
            await events.insert_one({
                "_id": event_id, "webbuilderOrderId": order_id, "status": status,
                "bodyHash": digest, "receivedAt": int(time.time()), "nextApplyAt": time.time(),
            })
        except DuplicateKeyError:
            existing = await events.find_one({"_id": event_id})
            if not existing:
                raise WebBuilderError("event_not_yet_durable") from None
            if not hmac.compare_digest(existing["bodyHash"], digest):
                raise WebBuilderError("event_conflict") from None

    async def apply_event(self) -> bool:
        events = self.db["webbuilder_events"]
        event = await events.find_one_and_update(
            {"nextApplyAt": {"$lte": time.time()}},
            {"$set": {"nextApplyAt": time.time() + 30}},
            sort=[("nextApplyAt", 1)],
            return_document=ReturnDocument.AFTER,
        )
        if not event:
            return False
        orders = self.db["orders"]
        upstream_id = event["webbuilderOrderId"]
        order = await orders.find_one({"webbuilderOrderId": upstream_id})
        if order:
            current = order.get("webbuilderStatus")
            incoming = event["status"]
            if current in TERMINAL and incoming in TERMINAL and current != incoming:
                logger.error("Conflicting WebBuilder final statuses for local order %s", order["orderId"])
            if current not in TERMINAL and current != incoming:
                result = await orders.update_one(
                    {"_id": order["_id"], "webbuilderStatus": current},
                    {"$set": status_fields(SupplierOrder(order_id=upstream_id, status=incoming)),
                     "$unset": {"fulfillmentDueAt": "", "fulfillmentLease": "",
                                **({"fulfillmentIssue": ""} if incoming != "manual_review" else {})}},
                )
                if not result.matched_count:
                    return True
                if incoming == "manual_review":
                    logger.error("Contact WebBuilder support for local order %s", order["orderId"])
            await events.update_one(
                {"_id": event["_id"]},
                {"$set": {"appliedAt": int(time.time())}, "$unset": {"nextApplyAt": ""}},
            )
        return True

    async def process_order(self) -> bool:
        if not self.client:
            return False
        orders = self.db["orders"]
        lease = uuid4().hex
        now = time.time()
        order = await orders.find_one_and_update(
            {"fulfillmentDueAt": {"$lte": now}, "status": "pending_fulfillment"},
            {"$set": {"fulfillmentDueAt": now + LEASE_SECONDS, "fulfillmentLease": lease}},
            sort=[("fulfillmentDueAt", 1)],
            return_document=ReturnDocument.AFTER,
        )
        if not order:
            return False
        owned = {"_id": order["_id"], "fulfillmentLease": lease}
        upstream_id = order.get("webbuilderOrderId")
        new_fields = {}
        clear = {"fulfillmentLease": ""}
        try:
            if upstream_id is None:
                body = bytes(order["webbuilderRequestBody"])
                digest = hashlib.sha256(body).hexdigest()
                if not hmac.compare_digest(digest, order["webbuilderRequestHash"]):
                    raise WebBuilderError("request_hash_mismatch")
                supplier_order = await self.client.create_order(body, order["webbuilderIdempotencyKey"])
            else:
                supplier_order = await self.client.order(upstream_id)
            new_fields = status_fields(supplier_order)
            if supplier_order.status in INTERMEDIATE:
                poll = order.get("webbuilderPollCount", 0)
                new_fields.update(
                    fulfillmentDueAt=time.time() + POLL_DELAYS[min(poll, len(POLL_DELAYS) - 1)],
                    webbuilderPollCount=poll + 1,
                )
            else:
                clear["fulfillmentDueAt"] = ""
            if supplier_order.status != "manual_review":
                clear["fulfillmentIssue"] = ""
            new_fields["webbuilderFailures"] = 0
        except WebBuilderError as error:
            failures = order.get("webbuilderFailures", 0) + 1
            new_fields.update(fulfillmentIssue=error.kind, webbuilderFailures=failures)
            if error.retryable:
                delay = max(error.retry_after, min(60, 2 ** min(failures, 6)))
                new_fields["fulfillmentDueAt"] = time.time() + delay + random.uniform(0, 0.5)
            else:
                clear["fulfillmentDueAt"] = ""
        try:
            result = await orders.update_one(owned, {"$set": new_fields, "$unset": clear})
        except DuplicateKeyError:
            result = await orders.update_one(
                owned, {"$set": {"fulfillmentIssue": "upstream_id_conflict"},
                        "$unset": {"fulfillmentDueAt": "", "fulfillmentLease": ""}},
            )
            new_fields["fulfillmentIssue"] = "upstream_id_conflict"
            clear["fulfillmentDueAt"] = ""
        if result.matched_count and "fulfillmentIssue" in new_fields and "fulfillmentDueAt" in clear:
            issue = new_fields["fulfillmentIssue"]
            if issue == "manual_review":
                logger.error("Contact WebBuilder support for local order %s", order["orderId"])
            else:
                logger.error("WebBuilder fulfillment paused for local order %s: %s", order["orderId"], issue)
            if issue == "not_found" and upstream_id is None:
                try:
                    await self.catalog(force=True)
                except WebBuilderError:
                    pass
        return True

    async def run(self) -> None:
        next_sync = 0.0
        while True:
            try:
                if self.client and time.monotonic() >= next_sync:
                    try:
                        await self.catalog(background=True)
                    except WebBuilderError as error:
                        logger.warning("WebBuilder product sync delayed: %s", error.kind)
                    next_sync = time.monotonic() + 30
                event = await self.apply_event()
                order = await self.process_order()
                if not (event or order):
                    await asyncio.sleep(0.5)
            except PyMongoError:
                logger.error("MongoDB unavailable for WebBuilder reconciliation")
                await asyncio.sleep(2)


integration: Fulfillment | None = None


def get_fulfillment() -> Fulfillment | None:
    return integration
