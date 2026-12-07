"""Customer payment operations and signed KHQR PAY notifications."""
import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, ValidationError

from ..auth import get_current_user_optional
from ..config import get_settings
from ..db import get_db
from ..services.khqr_checkout import get_checkout
from ..services.khqrpay import PaymentError, PaymentEvent, WEBHOOK_MAX_BODY, valid_signature
from .orders import can_view, checkout_response

router = APIRouter(prefix="/api", tags=["KHQR PAY"])


class CheckoutRequest(BaseModel):
    previousGeneration: Annotated[int, Field(strict=True, ge=1)] | None = None


@router.post("/orders/{order_id}/payment")
async def start_payment(
    order_id: str, payload: CheckoutRequest, user: dict | None = Depends(get_current_user_optional)
):
    order = await get_db()["orders"].find_one({"orderId": order_id.upper()})
    if not order or not can_view(order, user):
        raise HTTPException(404, "Order not found")
    if order.get("paymentProvider") != "khqrpay":
        raise HTTPException(409, "This order uses a different payment method")
    return await checkout_response(order, payload.previousGeneration, start=True)


@router.post("/webhooks/khqrpay", status_code=204)
async def khqrpay_webhook(request: Request):
    service = get_checkout()
    secret = get_settings().khqrpay_webhook_secret.get_secret_value()
    if not service or not secret:
        raise HTTPException(404, "Webhook is disabled")
    buffer = bytearray()
    async for chunk in request.stream():
        if len(buffer) + len(chunk) > WEBHOOK_MAX_BODY:
            raise HTTPException(413, "Webhook is too large")
        buffer.extend(chunk)
    raw = bytes(buffer)
    if not valid_signature(secret, raw, request.headers.get("X-Webhook-Signature", "")):
        raise HTTPException(401, "Invalid signature")
    delivery = request.headers.get("X-Webhook-Delivery", "")
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}", delivery):
        raise HTTPException(400, "Invalid delivery ID")
    try:
        event = PaymentEvent.model_validate_json(raw)
    except ValidationError:
        raise HTTPException(400, "Invalid payment event") from None
    if event.status == "Pending":
        raise HTTPException(400, "Expected a payment outcome")
    try:
        await service.record_event(delivery, event, raw)
    except PaymentError as error:
        if error.kind == "delivery_conflict":
            raise HTTPException(409, "Delivery ID already used") from None
        raise HTTPException(503, "Retry webhook delivery") from None
