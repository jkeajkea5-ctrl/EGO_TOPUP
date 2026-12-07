"""KHQR PAY ABA API types and transport."""
import asyncio
import hmac
import re
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from urllib.parse import parse_qs, unquote, urlsplit

import httpx
from pydantic import BaseModel, BeforeValidator, Field, ValidationError

from .webbuilder import retry_after_seconds

PaymentStatus = Literal["Pending", "Paid", "Expired", "Failed", "UnderPaid"]
MAX_PAYMENT_CENTS = 1_000_000
WEBHOOK_MAX_BODY = 32 * 1024


def payment_id(value: object) -> str:
    if type(value) is int:
        value = str(value)
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{12}", value):
        raise ValueError("Invalid payment ID")
    return value


class Payment(BaseModel):
    id: Annotated[str, BeforeValidator(payment_id)]
    type: Literal["aba"]
    amount: Annotated[Decimal, Field(ge=0, le=10000, decimal_places=2)]
    status: PaymentStatus
    md5: Annotated[str, Field(max_length=128)] | None = None

    @property
    def amount_cents(self) -> int:
        return int(self.amount * 100)


def aba_payment_link(value: str | None, *, android: bool = False) -> str | None:
    if not value or not value.isascii() or re.search(r"[\x00-\x20\x7f\\]", value):
        return None
    try:
        url = urlsplit(value)
        params = parse_qs(url.query)
        if set(params) != {"type", "qrcode"} or params["type"] != ["payway"] or len(params["qrcode"]) != 1:
            return None
        if android:
            allowed_fragment = {"Intent", "package=com.paygo24.ibank", "scheme=abamobilebank", "end"}
            parts = url.fragment.removesuffix(";").split(";")
            fallback_prefix = "S.browser_fallback_url="
            fallbacks = [part[len(fallback_prefix):] for part in parts if part.startswith(fallback_prefix)]
            if len(fallbacks) > 1:
                return None
            if fallbacks:
                target = urlsplit(unquote(fallbacks[0]))
                if (target.scheme != "https" or target.netloc != "play.google.com"
                        or target.path != "/store/apps/details"
                        or parse_qs(target.query).get("id") != ["com.paygo24.ibank"]):
                    return None
                parts = [part for part in parts if not part.startswith(fallback_prefix)]
            if (url.netloc == "ababank.com" and url.path in ("", "/")
                    and url.scheme in {"abamobilebank", "intent"}
                    and (len(parts) == 4 and set(parts) == allowed_fragment
                         or url.scheme == "abamobilebank" and not url.fragment)):
                return value
        elif (url.scheme == "https" and (url.netloc == "ababank.com" or url.netloc.endswith(".ababank.com"))
              and url.username is None and url.port is None and url.path == "/deep-link" and not url.fragment):
            return value
    except ValueError:
        pass
    return None


class PaymentLookup(Payment):
    aba_deeplink: Annotated[str, Field(max_length=8192)] | None = None
    aba_deeplink_android: Annotated[str, Field(max_length=8192)] | None = None

    def customer_links(self) -> dict[str, str]:
        links = {
            "abaDeepLink": aba_payment_link(self.aba_deeplink),
            "abaAndroidDeepLink": aba_payment_link(self.aba_deeplink_android, android=True),
        }
        return {name: link for name, link in links.items() if link}


class CreatedPayment(PaymentLookup):
    expires_at: datetime
    qr_image: Annotated[str, Field(max_length=500_000)] | None = None
    checkout_url: Annotated[str, Field(max_length=2048)] | None = None

    def customer_details(self) -> dict:
        if self.expires_at.utcoffset() is None:
            raise PaymentError("invalid_response")
        url = None
        if self.checkout_url:
            try:
                uri = urlsplit(self.checkout_url)
                if uri.scheme == "https" and uri.netloc == "khqrpay.site" and uri.path.startswith("/pay/"):
                    url = self.checkout_url
            except ValueError:
                pass
        qr_image = None
        if self.qr_image and re.match(r"^data:image/(?:png|svg\+xml)[;,]", self.qr_image):
            qr_image = self.qr_image
        if self.status == "Pending" and not (url or qr_image):
            raise PaymentError("invalid_response")
        return {
            "expiresAt": self.expires_at.isoformat(), "qrImage": qr_image, "checkoutUrl": url,
            **self.customer_links(),
        }


class PaymentEvent(Payment):
    event: Literal["payment.update"]


class PaymentError(Exception):
    def __init__(self, kind: str, retry_after: float = 0):
        super().__init__(kind)
        self.kind = kind
        self.retry_after = retry_after


def valid_signature(secret: str, raw: bytes, signature: str) -> bool:
    if not re.fullmatch(r"sha256=[0-9a-fA-F]{64}", signature):
        return False
    digest = hmac.digest(secret.encode(), raw, "sha256")
    return hmac.compare_digest(digest, bytes.fromhex(signature[7:]))


class KHQRPayClient:
    def __init__(self, api_key: str, transport: httpx.AsyncBaseTransport | None = None):
        self.http = httpx.AsyncClient(
            base_url="https://khqrpay.site",
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
            timeout=httpx.Timeout(12, connect=3, pool=3),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )

    async def close(self) -> None:
        await self.http.aclose()

    async def request(self, method: str, path: str, **kwargs) -> dict:
        try:
            async with asyncio.timeout(18):
                response = await self.http.request(method, path, **kwargs)
        except (httpx.RequestError, TimeoutError):
            raise PaymentError("unavailable") from None
        if response.status_code in (401, 403):
            raise PaymentError("credentials")
        if response.status_code == 429:
            raise PaymentError("rate_limited", retry_after_seconds(response.headers.get("Retry-After")))
        if response.status_code >= 500:
            raise PaymentError("unavailable", retry_after_seconds(response.headers.get("Retry-After")))
        try:
            data = response.json()
        except (ValueError, RecursionError):
            raise PaymentError("invalid_response") from None
        if not isinstance(data, dict):
            raise PaymentError("invalid_response")
        if not response.is_success or data.get("ok") is not True:
            code = data.get("error")
            if code in ("invalid_api_key", "key_not_configured", "wrong_key_type", "missing_api_key"):
                raise PaymentError("credentials")
            if code in ("rate_limited", "monthly_request_limit_reached"):
                raise PaymentError("rate_limited", retry_after_seconds(response.headers.get("Retry-After")))
            if response.status_code == 404:
                raise PaymentError("not_found")
            raise PaymentError("request_rejected")
        return data

    async def create(self, amount_cents: int, key: str, webhook: str | None) -> CreatedPayment:
        if not 1 <= amount_cents <= MAX_PAYMENT_CENTS:
            raise PaymentError("invalid_amount")
        if not re.fullmatch(r"[A-Za-z0-9._:-]{8,128}", key):
            raise PaymentError("invalid_key")
        body = {"amount": amount_cents / 100}
        if webhook:
            body["webhook"] = webhook
        data = await self.request("POST", "/api/v1/aba/create", json=body, headers={"Idempotency-Key": key})
        try:
            return CreatedPayment.model_validate(data)
        except ValidationError:
            raise PaymentError("invalid_response") from None

    async def payment(self, provider_id: str) -> PaymentLookup:
        data = await self.request("GET", "/api/v1/payment", params={"id": provider_id})
        try:
            payment = PaymentLookup.model_validate(data.get("payment"))
        except ValidationError:
            raise PaymentError("invalid_response") from None
        if payment.id != provider_id:
            raise PaymentError("mismatched_payment")
        return payment
