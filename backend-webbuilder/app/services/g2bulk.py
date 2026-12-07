"""Read-only G2Bulk account connection for the admin dashboard."""
import asyncio
from decimal import Decimal
from typing import Literal

import httpx
from pydantic import BaseModel, Field, ValidationError

G2BULK_ORIGIN = "https://api.g2bulk.com"


def valid_base_url(value: str) -> bool:
    return value.rstrip("/") in {G2BULK_ORIGIN, G2BULK_ORIGIN + "/v1"}


class AccountResponse(BaseModel):
    success: Literal[True]
    balance: Decimal = Field(ge=0, allow_inf_nan=False)


class G2BulkAccount:
    def __init__(self, api_key: str, *, transport: httpx.AsyncBaseTransport | None = None):
        self.http = httpx.AsyncClient(
            base_url=G2BULK_ORIGIN,
            headers={"X-API-Key": api_key, "Accept": "application/json"},
            timeout=httpx.Timeout(5, connect=3, pool=3),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )
        self._lock = asyncio.Lock()
        self._rejected: str | None = None

    async def close(self) -> None:
        await self.http.aclose()

    async def check(self) -> dict:
        async with self._lock:
            if self._rejected:
                return {"connected": False, "reason": self._rejected}
            try:
                async with asyncio.timeout(8):
                    response = await self.http.get("/v1/getMe")
            except (httpx.RequestError, TimeoutError):
                return {"connected": False, "reason": "unavailable"}
            if response.status_code in (401, 403):
                self._rejected = "invalid_credentials" if response.status_code == 401 else "access_denied"
                return {"connected": False, "reason": self._rejected}
            if response.status_code == 429:
                return {"connected": False, "reason": "rate_limited"}
            if not response.is_success:
                return {"connected": False, "reason": "unavailable"}
            try:
                account = AccountResponse.model_validate_json(response.content)
            except ValidationError:
                return {"connected": False, "reason": "invalid_response"}
            return {"connected": True, "availableUsd": float(account.balance), "currency": "USD"}


account: G2BulkAccount | None = None
