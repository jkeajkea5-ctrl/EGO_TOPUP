"""Typed server-side client for the WebBuilder Reseller API."""
import asyncio
import hashlib
import json
import logging
import random
import re
import time
from collections.abc import Awaitable, Callable
from datetime import timezone
from email.utils import parsedate_to_datetime
from typing import Annotated, Literal, TypeVar
from urllib.parse import quote

import httpx
from pydantic import AliasChoices, BaseModel, Field, StrictInt, TypeAdapter, ValidationError

BASE_URL = "https://webbuilderservice.dev/v1/"
MAX_BODY = 32 * 1024
logger = logging.getLogger(__name__)

Status = Literal["queued", "submitting", "pending", "succeeded", "failed", "manual_review"]
Cents = Annotated[int, Field(strict=True, ge=0)]
NonEmpty = Annotated[str, Field(strict=True, min_length=1)]
ProductId = NonEmpty | StrictInt
OrderId = NonEmpty | StrictInt
KEY_PATTERN = re.compile(r"[A-Za-z0-9._:-]{8,100}")
T = TypeVar("T")


class Product(BaseModel):
    product_id: ProductId = Field(validation_alias=AliasChoices("product_id", "id"))
    name: NonEmpty
    game_code: NonEmpty | None = None
    region: NonEmpty | None = None
    regions: list[NonEmpty] | None = None
    price_cents: Cents
    currency: NonEmpty
    orderable: Annotated[bool, Field(strict=True)] = Field(
        validation_alias=AliasChoices("orderable", "is_orderable")
    )
    requires_zone: Annotated[bool, Field(strict=True)] = False


class Balance(BaseModel):
    available_cents: Cents
    reserved_cents: Cents
    currency: str = "USD"


class PlayerFields(BaseModel):
    product_id: ProductId
    player_id: NonEmpty
    zone_id: NonEmpty | None = None


class VerifiedPlayer(BaseModel):
    username: NonEmpty
    region: NonEmpty = Field(validation_alias=AliasChoices("detected_region", "region"))
    verified: Annotated[bool, Field(strict=True)] = Field(
        default=True, validation_alias=AliasChoices("found", "verified")
    )


class OrderRequest(PlayerFields):
    reference: str | None = None

    def body(self) -> bytes:
        return json.dumps(
            self.model_dump(exclude_none=True), sort_keys=True, separators=(",", ":"), ensure_ascii=True
        ).encode("ascii")


class SupplierOrder(BaseModel):
    order_id: OrderId = Field(validation_alias=AliasChoices("order_id", "id"))
    status: Status


class WebBuilderError(Exception):
    def __init__(self, kind: str, status: int | None = None, retry_after: float = 0):
        super().__init__(kind)
        self.kind = kind
        self.status = status
        self.retry_after = retry_after

    @property
    def retryable(self) -> bool:
        return self.kind in {"timeout", "network", "rate_limited", "unavailable", "budget_busy"}


def idempotency_key(order_id: str) -> str:
    return "ego:" + hashlib.sha256(order_id.encode("utf-8")).hexdigest()


def retry_after_seconds(header: str | None) -> float:
    if not header:
        return 0
    if header.isascii() and header.isdecimal() and len(header) <= 18:
        return float(header)
    try:
        dt = parsedate_to_datetime(header)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0, dt.timestamp() - time.time())
    except (TypeError, ValueError, OverflowError):
        return 0


def conflict_kind(response: httpx.Response) -> str:
    try:
        data = response.json()
        detail = data.get("detail", data.get("error", data.get("code"))) if isinstance(data, dict) else None
        words = re.sub(r"[^a-z0-9]+", " ", str(detail).lower())
    except (ValueError, RecursionError):
        words = ""
    if "balance" in words and ("insufficient" in words or "low" in words):
        return "insufficient_balance"
    if "idempotency" in words:
        return "idempotency_conflict"
    if "mapping" in words:
        return "mapping_conflict"
    return "conflict"


class WebBuilderClient:
    def __init__(
        self,
        api_key: str,
        acquire: Callable[[], Awaitable[None]],
        cooldown: Callable[[float], Awaitable[None]],
        *,
        connect_timeout: float = 3,
        read_timeout: float = 10,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self._http = httpx.AsyncClient(
            base_url=BASE_URL,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
                "Content-Type": "application/json",
            },
            timeout=httpx.Timeout(read_timeout, connect=connect_timeout, pool=connect_timeout),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )
        self._deadline = connect_timeout + read_timeout + 2
        self._acquire = acquire
        self._cooldown = cooldown
        self._sleep = sleep
        self._unauthorized = False

    async def close(self) -> None:
        await self._http.aclose()

    async def _request(
        self, operation: str, method: str, path: str, *,
        expected: tuple[int, ...] = (200,), body: bytes | None = None,
        key: str | None = None, attempts: int = 3,
    ) -> object:
        if body is not None and len(body) > MAX_BODY:
            raise WebBuilderError("body_too_large")
        for attempt in range(attempts):
            if self._unauthorized:
                raise WebBuilderError("invalid_credentials", 401)
            await self._acquire()
            if self._unauthorized:
                raise WebBuilderError("invalid_credentials", 401)
            try:
                async with asyncio.timeout(self._deadline):
                    response = await self._http.request(
                        method, path, content=body, headers={"Idempotency-Key": key} if key else None
                    )
            except (httpx.TimeoutException, TimeoutError):
                error = WebBuilderError("timeout")
            except httpx.RequestError:
                error = WebBuilderError("network")
            else:
                status = response.status_code
                if status in expected:
                    try:
                        result = response.json()
                    except (ValueError, RecursionError):
                        raise WebBuilderError("invalid_response") from None
                    return result.get("data", result) if isinstance(result, dict) else result
                kinds = {
                    400: "invalid_request", 401: "invalid_credentials", 403: "forbidden",
                    404: "not_found", 422: "invalid_request", 429: "rate_limited", 503: "unavailable",
                }
                kind = conflict_kind(response) if status == 409 else kinds.get(status, "unexpected_status")
                error = WebBuilderError(kind, status, retry_after_seconds(response.headers.get("Retry-After")))
                if status == 401:
                    self._unauthorized = True
                if status == 429:
                    await self._cooldown(max(error.retry_after, 1))
            logger.warning("WebBuilder %s: %s (HTTP %s)", operation, error.kind, error.status)
            delay = max(error.retry_after, 2 ** attempt) + random.uniform(0, 0.5)
            if not error.retryable or attempt + 1 == attempts or delay > 5:
                raise error
            await self._sleep(delay)
        raise AssertionError("at least one attempt is required")

    @staticmethod
    def _validate(adapter: TypeAdapter[T], value: object) -> T:
        try:
            return adapter.validate_python(value)
        except ValidationError:
            raise WebBuilderError("invalid_response") from None

    async def products(self) -> list[Product]:
        result = await self._request("products", "GET", "products")
        if isinstance(result, dict) and "products" in result:
            result = result["products"]
        return self._validate(TypeAdapter(list[Product]), result)

    async def balance(self) -> Balance:
        return self._validate(TypeAdapter(Balance), await self._request("balance", "GET", "balance"))

    async def check_player(self, fields: PlayerFields) -> VerifiedPlayer:
        body = fields.model_dump_json(exclude_none=True).encode("utf-8")
        result = await self._request("player_check", "POST", "players/check", body=body)
        if isinstance(result, dict) and any(result.get(flag) is False for flag in ("found", "verified")):
            raise WebBuilderError("player_unverified")
        return self._validate(TypeAdapter(VerifiedPlayer), result)

    async def create_order(self, body: bytes, key: str, *, attempts: int = 1) -> SupplierOrder:
        if not KEY_PATTERN.fullmatch(key):
            raise WebBuilderError("invalid_idempotency_key")
        result = await self._request(
            "order_create", "POST", "orders", expected=(200, 201), body=body, key=key, attempts=attempts
        )
        return self._validate(TypeAdapter(SupplierOrder), result)

    async def order(self, order_id: OrderId) -> SupplierOrder:
        # Never allow an opaque upstream ID to change the path or host.
        segment = quote(str(order_id), safe="")
        if segment in {"", ".", ".."}:
            raise WebBuilderError("invalid_order_id")
        result = await self._request("order_status", "GET", f"orders/{segment}", attempts=1)
        order = self._validate(TypeAdapter(SupplierOrder), result)
        if order.order_id != order_id:
            raise WebBuilderError("order_id_mismatch")
        return order
