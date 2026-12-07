"""Owner-only administrator management and single-use IP invitations."""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field
from pymongo.errors import DuplicateKeyError

from ..admin_access import owner_email, request_ip
from ..auth import get_admin_owner, hash_password
from ..db import db_manager, get_db

owner_router = APIRouter(prefix="/api/admin/security", tags=["admin security"], dependencies=[Depends(get_admin_owner)])
invite_router = APIRouter(prefix="/api/admin-invites", tags=["admin invitations"])
INVITE_MINUTES = 15


class NewAdmin(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=120)]
    email: EmailStr
    password: Annotated[str, Field(min_length=14, max_length=72, repr=False)]


class NewInvite(BaseModel):
    email: EmailStr


class RedeemInvite(BaseModel):
    token: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)]


def require_persistence():
    if db_manager.mode == "in_memory_fallback":
        raise HTTPException(503, "Administrator changes require MongoDB")
    return get_db()


def digest(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


@owner_router.get("")
async def security_settings():
    db = get_db()
    users = await db["users"].find({"role": "admin"}).sort("email", 1).to_list(length=200)
    approved = await db["admin_ip_invites"].find({"approvedIp": {"$exists": True}}).to_list(length=None)
    addresses: dict[str, set[str]] = {}
    for grant in approved:
        addresses.setdefault(grant["email"], set()).add(grant["approvedIp"])
    return {"admins": [{
        "email": user["email"],
        "name": user.get("name", ""),
        "owner": user["email"] == owner_email(),
        "allowedIps": sorted(addresses.get(user["email"], set())),
    } for user in users]}


@owner_router.post("/admins", status_code=201)
async def create_admin(payload: NewAdmin):
    db = require_persistence()
    name = payload.name.strip()
    if not name or len(payload.password.encode("utf-8")) > 72:
        raise HTTPException(422, "Enter a name and a password of at least 14 characters and at most 72 bytes")
    email = str(payload.email).strip().lower()
    try:
        await db["users"].insert_one({
            "email": email, "name": name, "role": "admin",
            "passwordHash": await run_in_threadpool(hash_password, payload.password),
            "walletBalance": 0, "createdAt": datetime.now(timezone.utc).isoformat(),
        })
    except DuplicateKeyError:
        raise HTTPException(409, "That email is already registered") from None
    return {"email": email, "name": name}


@owner_router.post("/invites", status_code=201)
async def create_invite(payload: NewInvite):
    db = require_persistence()
    email = str(payload.email).strip().lower()
    if not await db["users"].find_one({"email": email, "role": "admin"}):
        raise HTTPException(404, "Administrator not found")
    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(minutes=INVITE_MINUTES)
    await db["admin_ip_invites"].insert_one({
        "_id": digest(token), "email": email, "expiresAt": int(expires.timestamp()), "purgeAt": expires,
    })
    return JSONResponse({"token": token, "expiresInMinutes": INVITE_MINUTES}, status_code=201,
                        headers={"Cache-Control": "no-store"})


@invite_router.post("/redeem", status_code=204)
async def redeem_invite(payload: RedeemInvite, request: Request):
    ip = request_ip(request)
    if ip is None:
        raise HTTPException(403, "Could not verify your network address")
    db = require_persistence()
    invitations = db["admin_ip_invites"]
    now = int(datetime.now(timezone.utc).timestamp())
    token_hash = digest(payload.token)
    invite = await invitations.find_one({"_id": token_hash, "expiresAt": {"$gt": now}})
    if not invite or not await db["users"].find_one({"email": invite["email"], "role": "admin"}):
        raise HTTPException(404, "This invite is invalid or expired")
    if invite.get("approvedIp") == str(ip):
        return
    result = await invitations.update_one(
        {"_id": token_hash, "expiresAt": {"$gt": now}, "approvedIp": {"$exists": False}},
        {"$set": {"approvedIp": str(ip), "claimedAt": now}, "$unset": {"purgeAt": ""}},
    )
    if not result.matched_count and not await invitations.find_one({"_id": token_hash, "approvedIp": str(ip)}):
        raise HTTPException(409, "This invite has already been used")
