import hashlib
import re
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated
from uuid import uuid4

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from ..auth import get_current_admin, get_current_user_optional
from ..config import get_settings
from ..db import get_db
from ..services.fulfillment import get_fulfillment, parse_webhook, verify_webhook
from ..services.khqr_checkout import get_checkout
from ..services.khqrpay import MAX_PAYMENT_CENTS, PaymentError
from ..services.webbuilder import MAX_BODY, OrderRequest, PlayerFields, Product, WebBuilderError, idempotency_key

router = APIRouter(prefix="/api", tags=["orders"])
ShortText = Annotated[str, Field(max_length=200)]


def serialize_order(doc: dict) -> dict:
    return {
        key: value for key, value in doc.items()
        if not key.startswith(("webbuilder", "fulfillment", "bankPayment", "supplier", "khqrSettled"))
        and key not in {"_id", "userEmail", "contactPhone", "checkoutProofHash"}
    }


async def checkout_response(order: dict, previous: int | None = None, *, start: bool = False) -> dict:
    result = serialize_order(order)
    if order.get("paymentProvider") != "khqrpay":
        return result
    service = get_checkout()
    if not service:
        if start:
            raise HTTPException(503, "ABA QR payments are temporarily unavailable")
        return result
    try:
        attempt = await service.start(order, previous) if start else await service.latest(order["orderId"])
    except PaymentError as error:
        if error.kind in {"stale_attempt", "invalid_amount"}:
            raise HTTPException(409, "Refresh this order before requesting a QR") from None
        raise HTTPException(503, "ABA QR payments are temporarily unavailable") from None
    result["payment"] = service.customer_view(attempt)
    return result


def require_supplier():
    service = get_fulfillment()
    if not service or not service.client:
        raise HTTPException(503, "Checkout is temporarily unavailable")
    return service


def supplier_http_error(error: WebBuilderError) -> HTTPException:
    if error.kind in {"unmapped_package", "product_unavailable", "mapping_conflict"}:
        return HTTPException(409, "This package is currently unavailable")
    if error.kind in {"player_unverified", "invalid_request", "not_found"}:
        return HTTPException(422, "Check the package, player ID and zone and try again")
    headers = {"Retry-After": str(max(1, int(error.retry_after + 0.999)))}
    if error.kind in {"rate_limited", "budget_busy"}:
        return HTTPException(429, "Verification is busy. Try again shortly", headers=headers)
    return HTTPException(503, "WebBuilder is temporarily unavailable", headers=headers)


async def find_package(db, game_slug: str, package_id: str) -> dict:
    base = {"gameSlug": game_slug, "active": True}
    keys = [{"_id": package_id}, {"name": package_id}]
    if ObjectId.is_valid(package_id):
        keys.insert(0, {"_id": ObjectId(package_id)})
    package = await db["packages"].find_one({**base, "$or": keys})
    if not package:
        raise HTTPException(404, "Package not found")
    if not package.get("inStock", True):
        raise HTTPException(409, "This package is currently unavailable")
    return package


def cents(value) -> int:
    return int((Decimal(str(value)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


async def local_price(db, package: dict, promo_code: str) -> tuple[int, int, int, str]:
    base = cents(package["priceUsd"])
    if base < 1:
        raise HTTPException(409, "This package is currently unavailable")
    code = promo_code.strip().upper()
    promo = await db["promos"].find_one({"code": code, "active": True}) if code else None
    percent = Decimal(str(promo.get("discountPercent", 0))) if promo else Decimal(0)
    discount = int((Decimal(base) * percent / 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    discount = max(0, min(base - 1, discount))
    return base, discount, base - discount, code if promo else ""


class VerifyAccountRequest(BaseModel):
    gameSlug: ShortText
    packageId: ShortText
    userId: ShortText
    zoneId: ShortText | None = ""
    promoCode: ShortText | None = ""


def player_verification_scope(product: Product) -> dict | None:
    regions = set(product.regions or [])
    if product.region:
        regions.add(product.region)
    if not product.game_code or not regions:
        return None
    return {"gameCode": product.game_code, "regions": sorted(regions), "requiresZone": product.requires_zone}


@router.post("/verify-account")
async def verify_game_account(
    payload: VerifyAccountRequest, user: dict | None = Depends(get_current_user_optional)
):
    service = require_supplier()
    db = get_db()
    game = await db["games"].find_one({"slug": payload.gameSlug, "active": True})
    if not game:
        raise HTTPException(404, "Game not found")
    package = await find_package(db, game["slug"], payload.packageId)
    player_id = payload.userId.strip()
    zone_id = (payload.zoneId or "").strip()
    if not player_id:
        raise HTTPException(422, "Enter the player ID")
    try:
        product = await service.product_for(package)
        if (game.get("requiresZone") or product.requires_zone) and not zone_id:
            raise HTTPException(422, "Enter the zone or server ID")
        fields = PlayerFields(product_id=product.product_id, player_id=player_id, zone_id=zone_id or None)
        player = await service.client.check_player(fields)
    except WebBuilderError as error:
        if error.kind == "not_found":
            try:
                await service.catalog(force=True)
            except WebBuilderError:
                pass
        raise supplier_http_error(error) from None

    price = await local_price(db, package, payload.promoCode or "")
    proof = uuid4().hex
    now = datetime.now(timezone.utc)
    await db["webbuilder_verifications"].insert_one({
        "_id": hashlib.sha256(proof.encode()).hexdigest(),
        "expiresAt": int(now.timestamp()) + 600,
        "purgeAt": now + timedelta(minutes=15),
        "gameSlug": game["slug"], "packageId": str(package["_id"]),
        "userEmail": user["email"] if user else None,
        "player": fields.model_dump(), "username": player.username, "region": player.region,
        "scope": player_verification_scope(product),
        "price": list(price), "supplierPriceCents": product.price_cents,
    })
    return {
        "verified": True, "nickname": player.username, "region": player.region,
        "verificationId": proof, "totalCents": price[2], "currency": "USD",
    }


class CreateOrderRequest(VerifyAccountRequest):
    verificationId: Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
    paymentMethod: ShortText = "aba_khqr_v2"
    contactPhone: ShortText | None = ""
    expectedTotalCents: Annotated[int, Field(strict=True, gt=0)] | None = None


def check_existing_checkout(order: dict, payload: CreateOrderRequest, email: str | None) -> None:
    if (order.get("userEmail") != email or order["gameSlug"] != payload.gameSlug
            or payload.packageId not in (order["packageId"], order["packageName"])
            or order["userId"] != payload.userId.strip()
            or order["zoneId"] != (payload.zoneId or "").strip()
            or (payload.expectedTotalCents is not None
                and payload.expectedTotalCents != order["webbuilderPriceSnapshot"]["retail_cents"])):
        raise HTTPException(409, "This verification was already used for a different order")


@router.post("/orders")
async def create_order(
    payload: CreateOrderRequest, user: dict | None = Depends(get_current_user_optional)
):
    service = require_supplier()
    settings = get_settings()
    if payload.paymentMethod != "aba_khqr_v2":
        raise HTTPException(422, "Select ABA KHQR for this order")
    email = user["email"] if user else None
    proof_hash = hashlib.sha256(payload.verificationId.encode()).hexdigest()
    db = get_db()
    orders = db["orders"]
    existing = await orders.find_one({"checkoutProofHash": proof_hash})
    if existing:
        check_existing_checkout(existing, payload, email)
        return await checkout_response(existing, start=existing["status"] == "pending_payment")
    use_khqrpay = get_checkout() is not None
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    if storefront.get("maintenanceMode", False):
        raise HTTPException(503, "Checkout is paused for maintenance")
    if not storefront.get("khqrEnabled", True) or (not use_khqrpay and not settings.khqr_payment_payload):
        raise HTTPException(503, "Bank payment is temporarily unavailable")

    verification = await db["webbuilder_verifications"].find_one({"_id": proof_hash})
    if not verification or verification["expiresAt"] < time.time() or verification["userEmail"] != email:
        raise HTTPException(409, "Check the player and package again before paying")
    game = await db["games"].find_one({"slug": payload.gameSlug, "active": True})
    if not game:
        raise HTTPException(404, "Game not found")
    package = await find_package(db, game["slug"], payload.packageId)
    try:
        product = await service.product_for(package)
    except WebBuilderError as error:
        raise supplier_http_error(error) from None
    zone_id = (payload.zoneId or "").strip()
    if (game.get("requiresZone") or product.requires_zone) and not zone_id:
        raise HTTPException(422, "Enter the zone or server ID")
    if not payload.userId.strip():
        raise HTTPException(422, "Enter the player ID")
    fields = PlayerFields(product_id=product.product_id, player_id=payload.userId.strip(), zone_id=zone_id or None)
    price = await local_price(db, package, payload.promoCode or "")
    player = verification["player"]
    if (verification["gameSlug"] != game["slug"]
            or player["player_id"] != fields.player_id or player["zone_id"] != fields.zone_id):
        raise HTTPException(409, "The player details changed. Check the player again")
    same_package = verification["packageId"] == str(package["_id"])
    scope = verification.get("scope")
    if same_package:
        if (player["product_id"] != product.product_id or verification["supplierPriceCents"] != product.price_cents
                or verification["price"] != list(price) or (scope and scope != player_verification_scope(product))):
            raise HTTPException(409, "The package or price changed. Refresh the game page and check the player again")
    elif not scope or scope != player_verification_scope(product):
        raise HTTPException(409, "Check the player again for this package's game or region")

    base, discount, total, applied_promo = price
    if (payload.expectedTotalCents is not None or not same_package) and payload.expectedTotalCents != total:
        raise HTTPException(409, "The price changed. Refresh the game page before paying")
    if use_khqrpay and not 1 <= total <= MAX_PAYMENT_CENTS:
        raise HTTPException(422, "ABA QR payments support amounts from $0.01 to $10,000")
    prefix = re.sub(r"[^A-Z0-9]", "", settings.order_prefix.upper())[:12] or "EGO"
    order_id = f"{prefix}-{proof_hash[:32].upper()}"
    now = datetime.now(timezone.utc)
    body = OrderRequest(**fields.model_dump(), reference=order_id).body()
    if len(body) > MAX_BODY:
        raise HTTPException(422, "Order details are too large")
    order = {
        "_id": order_id, "orderId": order_id, "checkoutProofHash": proof_hash,
        "gameSlug": game["slug"], "gameName": game["name"],
        "packageId": str(package["_id"]), "packageName": package["name"],
        "amountLabel": package.get("amountLabel", package["name"]),
        "userId": fields.player_id, "zoneId": zone_id, "nickname": verification["username"],
        "region": verification["region"], "paymentMethod": "aba_khqr_v2", "promoCode": applied_promo,
        "basePriceUsd": base / 100, "discountUsd": discount / 100, "totalUsd": total / 100,
        "status": "pending_payment", "khqrString": "" if use_khqrpay else settings.khqr_payment_payload,
        "contactPhone": (payload.contactPhone or "").strip(), "userEmail": email,
        "createdAt": now.isoformat(), "expiresAt": (now + timedelta(minutes=15)).isoformat(),
        "paidAt": None, "deliveredAt": None,
        "webbuilderStatus": None, "webbuilderIdempotencyKey": idempotency_key(order_id),
        "webbuilderRequestBody": body, "webbuilderRequestHash": hashlib.sha256(body).hexdigest(),
        "webbuilderPriceSnapshot": {
            "product_id": product.product_id, "price_cents": product.price_cents,
            "base_cents": base, "discount_cents": discount, "retail_cents": total,
            "currency": "USD", "quoted_at": int(now.timestamp()),
        },
    }
    if use_khqrpay:
        order["paymentProvider"] = "khqrpay"
    try:
        await orders.insert_one(order)
    except DuplicateKeyError:
        existing = await orders.find_one({"checkoutProofHash": proof_hash})
        if not existing:
            raise HTTPException(409, "Order ID conflict. Contact support") from None
        check_existing_checkout(existing, payload, email)
        return await checkout_response(existing, start=existing["status"] == "pending_payment")
    return await checkout_response(order, start=True)


def can_view(order: dict, user: dict | None) -> bool:
    email = order.get("userEmail")
    return not email or bool(user and (user["email"] == email or user.get("role") == "admin"))


@router.get("/orders")
async def list_orders(q: ShortText | None = None, user: dict | None = Depends(get_current_user_optional)):
    orders = get_db()["orders"]
    if q:
        order = await orders.find_one({"orderId": q.strip().upper()})
        if order and can_view(order, user):
            return [serialize_order(order)]
    if not user:
        return []
    query = {"userEmail": user["email"]}
    if q:
        exact = re.escape(q.strip())
        query["$or"] = [
            {key: {"$regex": exact, "$options": "i"}} for key in ("orderId", "userId", "contactPhone")
        ]
    docs = await orders.find(query).sort("createdAt", -1).limit(50).to_list(length=50)
    return [serialize_order(order) for order in docs]


@router.get("/orders/{order_id}")
async def get_order(order_id: str, user: dict | None = Depends(get_current_user_optional)):
    order = await get_db()["orders"].find_one({"orderId": order_id.upper()})
    if not order or not can_view(order, user):
        raise HTTPException(404, "Order not found")
    return await checkout_response(order)


class PaymentConfirmation(BaseModel):
    bankReference: Annotated[str, Field(pattern=r"^[A-Za-z0-9._:-]{4,100}$")]
    amountCents: Annotated[int, Field(strict=True, gt=0)]


@router.post("/orders/{order_id}/confirm-payment")
async def confirm_order_payment(
    order_id: str, payment: PaymentConfirmation, admin: dict = Depends(get_current_admin)
):
    require_supplier()
    orders = get_db()["orders"]
    order = await orders.find_one({"orderId": order_id.upper()})
    if not order:
        raise HTTPException(404, "Order not found")
    if order.get("paymentProvider") == "khqrpay":
        raise HTTPException(409, "KHQR PAY confirms payments for this order")
    snapshot = order.get("webbuilderPriceSnapshot")
    if not snapshot:
        raise HTTPException(409, "Review this legacy order before fulfillment")
    if payment.amountCents != snapshot["retail_cents"]:
        raise HTTPException(422, "The bank payment amount must match the checkout total")
    reference = payment.bankReference.upper()
    try:
        await orders.update_one(
            {"_id": order["_id"], "status": "pending_payment", "paidAt": None},
            {"$set": {
                "status": "pending_fulfillment", "paidAt": datetime.now(timezone.utc).isoformat(),
                "bankPaymentReference": reference, "bankPaymentConfirmedBy": admin["email"],
                "fulfillmentDueAt": time.time(),
            }},
        )
    except DuplicateKeyError:
        raise HTTPException(409, "This bank transaction is already recorded") from None
    updated = await orders.find_one({"_id": order["_id"]})
    if updated.get("bankPaymentReference") != reference:
        raise HTTPException(409, "A different payment is already recorded")
    return serialize_order(updated)


@router.post("/webhooks/webbuilder")
async def webbuilder_webhook(request: Request):
    secret = get_settings().webbuilder_webhook_secret.get_secret_value()
    service = get_fulfillment()
    if not secret or not service:
        raise HTTPException(404, "Webhook is disabled")
    event_id = request.headers.get("X-WebBuilder-Event", "")
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,200}", event_id):
        raise HTTPException(400, "Invalid event ID")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BODY:
            raise HTTPException(413, "Webhook exceeds 32 KiB")
        body.extend(chunk)
    raw = bytes(body)
    timestamp = request.headers.get("X-WebBuilder-Timestamp", "")
    signature = request.headers.get("X-WebBuilder-Signature", "")
    if not verify_webhook(secret, timestamp, signature, raw, time.time()):
        raise HTTPException(401, "Invalid webhook signature or timestamp")
    try:
        upstream_id, status = parse_webhook(raw)
        await service.record_event(event_id, upstream_id, status, hashlib.sha256(raw).hexdigest())
    except WebBuilderError as error:
        if error.kind == "event_not_yet_durable":
            raise HTTPException(503, "Retry webhook delivery") from None
        raise HTTPException(409 if error.kind == "event_conflict" else 400, "Invalid webhook event") from None
    return {"ok": True}
