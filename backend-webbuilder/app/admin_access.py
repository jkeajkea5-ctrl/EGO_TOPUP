"""Resolve the peer address and enforce administrator IP grants."""
from functools import lru_cache
from datetime import datetime, timezone
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network

from fastapi import HTTPException, Request
from pymongo import ReturnDocument

from .config import Settings, get_settings
from .db import db_manager, get_db

IPAddress = IPv4Address | IPv6Address
LOCAL_NETWORKS = "127.0.0.1/32,::1/128"


@lru_cache(maxsize=16)
def networks(value: str):
    return tuple(ip_network(item.strip(), strict=True) for item in value.split(",") if item.strip())


def allowed_networks(settings: Settings):
    value = settings.admin_allowed_ips
    return networks(value if value is not None else (LOCAL_NETWORKS if settings.node_env == "development" else ""))


def trusted_proxies(settings: Settings):
    value = settings.admin_trusted_proxies
    return networks(value if value is not None else (LOCAL_NETWORKS if settings.node_env == "development" else ""))


def parse_address(value: str) -> IPAddress:
    if "%" in value:
        raise ValueError
    address = ip_address(value)
    if isinstance(address, IPv6Address) and address.ipv4_mapped is not None:
        return address.ipv4_mapped
    return address


def request_ip(request: Request) -> IPAddress | None:
    try:
        # Vercel replaces X-Forwarded-For with the public client address at its edge.
        # The platform-generated x-vercel-id distinguishes this path from direct requests.
        if request.headers.get("x-vercel-id"):
            forwarded = request.headers.getlist("x-forwarded-for")
            if len(forwarded) != 1:
                return None
            return parse_address(forwarded[0].strip())
        if not request.client:
            return None
        peer = parse_address(request.client.host)
        forwarded = request.headers.getlist("x-forwarded-for")
        if not forwarded:
            return peer
        if len(forwarded) != 1 or not any(peer in net for net in trusted_proxies(get_settings())):
            return None
        return parse_address(forwarded[0].strip())
    except ValueError:
        return None


async def ip_is_allowed(ip: IPAddress, email: str | None = None) -> bool:
    if any(ip in net for net in allowed_networks(get_settings())):
        return True
    if db_manager.db is None:
        return False
    query = {"approvedIp": str(ip)}
    if email:
        query["email"] = email
    return await get_db()["admin_ip_invites"].find_one(query) is not None


async def require_allowed_ip(request: Request) -> IPAddress:
    address = request_ip(request)
    if address is None or not await ip_is_allowed(address):
        raise HTTPException(403, "Admin access is unavailable from this network", headers={"Cache-Control": "no-store"})
    return address


async def limit_admin_login(ip: IPAddress) -> None:
    if db_manager.mode == "in_memory_fallback":
        return
    period = 300
    now = int(datetime.now(timezone.utc).timestamp())
    deadline = (now // period + 1) * period
    counter = await get_db()["admin_login_attempts"].find_one_and_update(
        {"_id": f"{ip}/{deadline}"},
        {"$inc": {"count": 1}, "$setOnInsert": {"expiresAt": datetime.fromtimestamp(deadline, timezone.utc)}},
        upsert=True, return_document=ReturnDocument.AFTER,
    )
    if counter["count"] > 10:
        raise HTTPException(429, "Too many sign-in attempts. Try again shortly",
                            headers={"Retry-After": str(deadline - now)})


def owner_email() -> str:
    settings = get_settings()
    return (settings.admin_owner_email or settings.admin_email).strip().lower()


async def migrate(db) -> None:
    await db["admin_ip_invites"].create_index("approvedIp")
    await db["admin_ip_invites"].create_index("email")
    await db["admin_ip_invites"].create_index("purgeAt", expireAfterSeconds=0)
    await db["admin_login_attempts"].create_index("expiresAt", expireAfterSeconds=0)
