import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr

from ..auth import create_access_token, get_current_user, hash_password, verify_password
from ..config import get_settings
from ..db import get_db

router = APIRouter(prefix="/api", tags=["auth-wallet"])


def _serialize(doc: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(doc)
    if "_id" in out:
        out["_id"] = str(out["_id"])
    out.pop("passwordHash", None)
    return out


class RegisterRequest(BaseModel):
    name: str
    email: EmailStr
    password: str
    phone: Optional[str] = ""


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class DepositRequest(BaseModel):
    amountUsd: float
    method: str = "aba_khqr_v2"


@router.post("/auth/register")
async def register(payload: RegisterRequest):
    db = get_db()
    email = payload.email.lower().strip()
    existing = await db["users"].find_one({"email": email})
    if existing:
        raise HTTPException(status_code=409, detail="An account with this email already exists")

    user_doc = {
        "email": email,
        "name": payload.name.strip(),
        "phone": (payload.phone or "").strip(),
        "passwordHash": hash_password(payload.password),
        "role": "customer",
        "walletBalance": 0.0,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    await db["users"].insert_one(user_doc)
    token = create_access_token({"sub": email, "role": "customer"})
    return {"accessToken": token, "user": _serialize(user_doc)}


@router.post("/auth/login")
async def login(payload: LoginRequest):
    db = get_db()
    email = payload.email.lower().strip()
    user = await db["users"].find_one({"email": email})
    if not user or user.get("role") == "admin" or not verify_password(payload.password, user.get("passwordHash", "")):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = create_access_token({"sub": email, "role": user.get("role", "customer")})
    return {"accessToken": token, "user": _serialize(user)}


@router.get("/auth/me")
async def get_me(user: Dict[str, Any] = Depends(get_current_user)):
    return {"user": user}


@router.post("/wallet/deposit")
async def deposit_wallet(
    payload: DepositRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    settings = get_settings()
    if settings.node_env != "development" or settings.webbuilder_api_key.get_secret_value():
        raise HTTPException(503, "Wallet deposits are unavailable")
    if payload.amountUsd < 1 or payload.amountUsd > 5000:
        raise HTTPException(status_code=400, detail="Deposit amount must be between $1.00 and $5,000.00")

    db = get_db()
    tx_id = f"DEP-{uuid.uuid4().hex[:8].upper()}"
    now = datetime.now(timezone.utc).isoformat()
    await db["users"].update_one(
        {"email": user["email"]},
        {"$inc": {"walletBalance": round(payload.amountUsd, 2)}},
    )
    tx_doc = {
        "txId": tx_id,
        "userEmail": user["email"],
        "type": "deposit",
        "amountUsd": round(payload.amountUsd, 2),
        "method": payload.method,
        "reference": tx_id,
        "description": f"Wallet top-up via {payload.method.upper()}",
        "createdAt": now,
    }
    await db["wallet_transactions"].insert_one(tx_doc)
    updated_user = await db["users"].find_one({"email": user["email"]})
    return {"transaction": _serialize(tx_doc), "user": _serialize(updated_user)}


@router.get("/wallet/transactions")
async def wallet_transactions(user: Dict[str, Any] = Depends(get_current_user)):
    db = get_db()
    txs = (
        await db["wallet_transactions"]
        .find({"userEmail": user["email"]})
        .sort("createdAt", -1)
        .limit(50)
        .to_list(length=50)
    )
    return [_serialize(t) for t in txs]
