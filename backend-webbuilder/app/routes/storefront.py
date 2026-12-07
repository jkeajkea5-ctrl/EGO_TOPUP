from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..db import get_db
from ..config import get_settings
from ..services.fulfillment import get_fulfillment
from ..services.khqr_checkout import get_checkout
from ..services.webbuilder import WebBuilderError

router = APIRouter(prefix="/api", tags=["storefront"])


def payment_methods(storefront: dict) -> list[dict]:
    qr_ready = bool(get_checkout() or get_settings().khqr_payment_payload)
    return [
        method for method in storefront.get("paymentMethods", [])
        if method["id"] == "aba_khqr_v2" and qr_ready and storefront.get("khqrEnabled", True)
        and not storefront.get("maintenanceMode", False)
    ]


def _serialize(doc: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(doc)
    if "_id" in out:
        out["_id"] = str(out["_id"])
    return out


class PromoValidateRequest(BaseModel):
    code: str
    amountUsd: float = 0.0


@router.get("/storefront/bootstrap")
async def storefront_bootstrap():
    db = get_db()
    games_cursor = db["games"].find({"active": True}).sort("sortOrder", 1)
    games = [_serialize(g) for g in await games_cursor.to_list(length=100)]
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    storefront = _serialize(storefront)
    return {
        "games": games,
        "storefront": {
            "brandName": storefront.get("brandName", "EGO TOPUP"),
            "tagline": storefront.get("tagline", "Cinematic Game Top-Up Cambodia"),
            "currency": storefront.get("currency", "USD"),
            "maintenanceMode": storefront.get("maintenanceMode", False),
            "announcement": storefront.get("announcement", ""),
            "telegramUrl": storefront.get("telegramUrl", "https://t.me/egotopup_support"),
            "slides": storefront.get("slides", []),
            "paymentMethods": payment_methods(storefront),
        },
    }


@router.get("/games")
async def list_games(category: Optional[str] = None, q: Optional[str] = None):
    db = get_db()
    filt: Dict[str, Any] = {"active": True}
    if category and category.lower() != "all":
        filt["category"] = category
    if q:
        filt["$or"] = [
            {"name": {"$regex": q, "$options": "i"}},
            {"category": {"$regex": q, "$options": "i"}},
            {"slug": {"$regex": q, "$options": "i"}},
        ]
    games = await db["games"].find(filt).sort("sortOrder", 1).to_list(length=100)
    return [_serialize(g) for g in games]


@router.get("/games/{slug}")
async def get_game_detail(slug: str):
    db = get_db()
    game = await db["games"].find_one({"slug": slug, "active": True})
    if not game:
        raise HTTPException(status_code=404, detail="Game not found")
    packages = (
        await db["packages"]
        .find({"gameSlug": slug, "active": True})
        .sort("sortOrder", 1)
        .to_list(length=200)
    )
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    service = get_fulfillment()
    products = {}
    if service and service.client:
        try:
            products = {product.product_id: product for product in await service.catalog()}
        except WebBuilderError:
            pass
    qr_ready = (bool(get_checkout() or get_settings().khqr_payment_payload)
                and storefront.get("khqrEnabled", True) and not storefront.get("maintenanceMode", False))
    available_packages = []
    for package in packages:
        product = products.get(package.get("webbuilderProductId", package.get("supplierProductId")))
        public_package = _serialize(package)
        public_package.pop("webbuilderProductId", None)
        public_package.pop("supplierProductId", None)
        public_package["inStock"] = bool(
            qr_ready and package.get("inStock", True)
            and product and product.orderable and product.currency == "USD"
        )
        public_package["requiresZone"] = bool(game.get("requiresZone") or product and product.requires_zone)
        available_packages.append(public_package)
    return {
        "game": _serialize(game),
        "packages": available_packages,
        "currency": storefront.get("currency", "USD"),
        "maintenanceMode": storefront.get("maintenanceMode", False),
        "paymentMethods": payment_methods(storefront),
    }


@router.post("/promo/validate")
async def validate_promo(payload: PromoValidateRequest):
    db = get_db()
    code = payload.code.strip().upper()
    promo = await db["promos"].find_one({"code": code, "active": True})
    if not promo:
        raise HTTPException(status_code=404, detail="Invalid or expired promo code")
    discount_pct = float(promo.get("discountPercent", 0))
    discount_usd = round(payload.amountUsd * (discount_pct / 100.0), 2)
    return {
        "valid": True,
        "code": code,
        "discountPercent": discount_pct,
        "discountUsd": discount_usd,
        "description": promo.get("description", ""),
    }
