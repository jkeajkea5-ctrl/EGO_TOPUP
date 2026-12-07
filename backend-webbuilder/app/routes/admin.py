import os
import re
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from io import BytesIO
from pathlib import Path
import time
from typing import Annotated, Any, Dict, Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StrictBool, StrictInt, StrictStr, StringConstraints

from ..admin_access import IPAddress, ip_is_allowed, limit_admin_login, owner_email, require_allowed_ip
from ..auth import create_access_token, get_current_admin, verify_password
from ..config import get_settings
from ..db import get_db
from ..services import g2bulk
from ..services.admin_metrics import order_metrics
from ..services.fulfillment import TERMINAL, get_fulfillment, status_fields
from ..services.webbuilder import WebBuilderError
from .orders import find_package, serialize_order, supplier_http_error

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_allowed_ip)])


UPLOAD_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "uploads", "banners"))
ALLOWED_MIME = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
PACKAGE_ICON_DIR = Path(UPLOAD_DIR).parent / "package-icons"
PACKAGE_ICON_URL = "/uploads/package-icons/"
PACKAGE_ICON_FORMATS = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}


def _serialize(doc: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(doc)
    if "_id" in out:
        out["_id"] = str(out["_id"])
    return out


class AdminLoginRequest(BaseModel):
    email: EmailStr
    password: str


class CreateGameRequest(BaseModel):
    name: str
    slug: str
    category: str
    currencyLabel: str = "Diamonds"
    region: str = "Global"
    requiresZone: bool = False
    description: str = ""
    accentFrom: str = "#f5c451"
    accentTo: str = "#e11d48"


class UpdateGameRequest(BaseModel):
    active: Optional[bool] = None
    requiresZone: Optional[bool] = None
    featured: Optional[bool] = None
    popular: Optional[bool] = None
    badge: Optional[str] = None


class CreatePackageRequest(BaseModel):
    gameSlug: str
    name: str
    amountLabel: str
    bonusLabel: str = ""
    packageCategory: str = "diamonds"
    priceUsd: float
    supplierProductId: StrictStr | StrictInt | None = None


class EditPackageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    amountLabel: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    packageCategory: Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{0,39}$")]
    priceUsd: Annotated[Decimal, Field(ge=Decimal("0.01"), le=10000, decimal_places=2)]
    bonusLabel: Annotated[str, StringConstraints(strip_whitespace=True, max_length=60)]
    sortOrder: Annotated[int, Field(strict=True, ge=0, le=100000)]
    active: StrictBool
    iconUrl: Annotated[str, Field(pattern=r"^(?:/uploads/package-icons/[0-9a-f]{32}\.(?:jpg|png|webp))?$")] = ""


class UpdateOrderStatusRequest(BaseModel):
    status: str


class PromoStatusRequest(BaseModel):
    active: bool


class StorefrontSettingsRequest(BaseModel):
    maintenanceMode: bool | None = None
    khqrEnabled: bool | None = None
    telegramUrl: str | None = None


def storefront_settings(doc: dict) -> dict:
    return {
        "maintenanceMode": bool(doc.get("maintenanceMode", False)),
        "khqrEnabled": bool(doc.get("khqrEnabled", True)),
        "telegramUrl": doc.get("telegramUrl", "https://t.me/egotopup_support"),
    }


class PackageMapping(BaseModel):
    productId: StrictStr | StrictInt


def admin_order(order: dict) -> dict:
    return {
        **serialize_order(order),
        "webbuilderOrderId": order.get("webbuilderOrderId"),
        "webbuilderStatus": order.get("webbuilderStatus"),
        "fulfillmentIssue": order.get("fulfillmentIssue"),
        "managedByWebBuilder": "webbuilderPriceSnapshot" in order,
    }


async def supplier_balance() -> dict:
    service = get_fulfillment()
    if not service or not service.client:
        return {"connected": False, "reason": "not_configured"}
    try:
        balance = await service.client.balance()
    except WebBuilderError as error:
        return {"connected": False, "reason": error.kind, "statusCode": error.status}
    return {
        "connected": True, "provider": "WebBuilderService", **balance.model_dump(),
        "availableUsd": balance.available_cents / 100, "reservedUsd": balance.reserved_cents / 100,
    }


class CreateSlideRequest(BaseModel):
    title: str
    subtitle: str = ""
    eyebrow: str = "CINEMATIC TOPUP"
    ctaLabel: str = "Top Up Now"
    gameSlug: str = ""
    imageUrl: str
    accent: str = "gold"
    active: bool = True


class UpdateSlideRequest(BaseModel):
    active: Optional[bool] = None
    title: Optional[str] = None
    imageUrl: Optional[str] = None
    gameSlug: Optional[str] = None


@router.post("/login")
async def admin_login(payload: AdminLoginRequest, address: IPAddress = Depends(require_allowed_ip)):
    await limit_admin_login(address)
    db = get_db()
    email = payload.email.lower().strip()
    user = await db["users"].find_one({"email": email, "role": "admin"})
    if user and not await ip_is_allowed(address, email):
        raise HTTPException(403, "Admin access is unavailable from this network")
    if (payload.password in {"Admin123!", "ChangeMeAdmin123!"}
            or len(payload.password.encode("utf-8")) > 72 or not user
            or not await run_in_threadpool(verify_password, payload.password, user.get("passwordHash", ""))):
        raise HTTPException(status_code=401, detail="Invalid admin credentials")

    token = create_access_token({"sub": email, "role": "admin", "admin_ip": str(address)}, expires_minutes=480)
    user_clean = _serialize(user)
    user_clean.pop("passwordHash", None)
    return {"accessToken": token, "user": user_clean}


@router.get("/access", status_code=204)
async def admin_access_status():
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get("/dashboard")
async def admin_dashboard(admin: Dict[str, Any] = Depends(get_current_admin), include_supplier: bool = True):
    db = get_db()
    games = await db["games"].find({}).sort("sortOrder", 1).to_list(length=200)
    orders = await db["orders"].find({}).sort("createdAt", -1).limit(50).to_list(length=50)
    tickets = await db["tickets"].find({}).sort("createdAt", -1).limit(30).to_list(length=30)
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    metrics = await order_metrics(db["orders"], datetime.now(timezone.utc))
    packages = await db["packages"].find({}).sort([("gameSlug", 1), ("sortOrder", 1)]).limit(500).to_list(length=500)
    promos = await db["promos"].find({}).sort("code", 1).to_list(length=200)
    users = await db["users"].find({}, {"email": 1, "name": 1, "role": 1, "createdAt": 1}).sort("createdAt", -1).limit(50).to_list(length=50)
    return {
        "stats": {
            "totalGames": await db["games"].count_documents({"active": True}),
            **metrics,
        },
        **({"supplier": await supplier_balance()} if include_supplier else {}),
        "canManageAdmins": admin["email"].lower() == owner_email(),
        "g2bulkConfigured": bool(get_settings().g2bulk_api_key.get_secret_value().strip()),
        "slides": storefront.get("slides", []),
        "settings": storefront_settings(storefront),
        "packages": [{k: v for k, v in _serialize(p).items() if k not in ("webbuilderProductId", "supplierProductId")} for p in packages],
        "promos": [{k: p[k] for k in ("code", "description", "active", "discountPercent") if k in p} for p in promos],
        "users": [_serialize(u) for u in users],
        "games": [_serialize(g) for g in games],
        "orders": [admin_order(o) for o in orders],
        "tickets": [_serialize(t) for t in tickets],
    }


@router.patch("/promos/{code}")
async def update_promo(code: str, payload: PromoStatusRequest, _: dict = Depends(get_current_admin)):
    result = await get_db()["promos"].update_one({"code": code.strip().upper()}, {"$set": {"active": payload.active}})
    if not result.matched_count:
        raise HTTPException(404, "Promo code not found")
    return payload


@router.patch("/storefront/settings")
async def update_storefront_settings(payload: StorefrontSettingsRequest, _: dict = Depends(get_current_admin)):
    updates = payload.model_dump(exclude_none=True)
    if "telegramUrl" in updates:
        value = updates["telegramUrl"].strip()
        if not re.fullmatch(r"https://t\.me/[A-Za-z0-9_]{5,32}/?", value):
            raise HTTPException(422, "Enter a Telegram link such as https://t.me/egotopup_support")
        updates["telegramUrl"] = value.rstrip("/")
    collection = get_db()["storefront"]
    if updates:
        await collection.update_one({"key": "main"}, {"$set": updates}, upsert=True)
    return storefront_settings(await collection.find_one({"key": "main"}) or {})


@router.get("/supplier")
async def admin_supplier_status(_: Dict[str, Any] = Depends(get_current_admin)):
    balance = await supplier_balance()
    service = get_fulfillment()
    products = []
    catalog_error = None
    if service and service.client:
        try:
            products = await service.catalog()
        except WebBuilderError as error:
            catalog_error = error.kind
    return {
        "balance": balance,
        "productCount": len(products),
        "products": [product.model_dump(exclude_none=True) for product in products],
        "catalogError": catalog_error,
    }


@router.get("/suppliers/g2bulk")
async def admin_g2bulk_status(_: dict = Depends(get_current_admin)):
    if g2bulk.account:
        return await g2bulk.account.check()
    configured = bool(get_settings().g2bulk_api_key.get_secret_value().strip())
    return {"connected": False, "reason": "invalid_base_url" if configured else "not_configured"}


@router.get("/suppliers/webbuilder")
async def admin_webbuilder_status(_: dict = Depends(get_current_admin)):
    return await supplier_balance()


@router.post("/supplier/sync")
async def admin_supplier_sync(_: dict = Depends(get_current_admin)):
    service = get_fulfillment()
    if not service or not service.client:
        raise HTTPException(503, "WebBuilder is temporarily unavailable")
    try:
        products = await service.catalog(force=True)
    except WebBuilderError as error:
        raise supplier_http_error(error) from None
    return {"synced": True, "productCount": len(products)}


@router.put("/packages/{game_slug}/{package_id}/supplier")
async def link_supplier_package(
    game_slug: str, package_id: str, payload: PackageMapping,
    _: dict = Depends(get_current_admin),
):
    db = get_db()
    package = await find_package(db, game_slug, package_id)
    service = get_fulfillment()
    if not service or not service.client:
        raise HTTPException(503, "WebBuilder is temporarily unavailable")
    try:
        products = await service.catalog()
    except WebBuilderError as error:
        raise supplier_http_error(error) from None
    if not any(product.product_id == payload.productId for product in products):
        raise HTTPException(404, "WebBuilder product not found")
    await db["packages"].update_one(
        {"_id": package["_id"]}, {"$set": {"webbuilderProductId": payload.productId}}
    )
    return {"packageId": str(package["_id"]), "productId": payload.productId}


@router.post("/orders/{order_id}/resume-fulfillment")
async def resume_fulfillment(order_id: str, _: dict = Depends(get_current_admin)):
    service = get_fulfillment()
    if not service or not service.client:
        raise HTTPException(503, "WebBuilder is temporarily unavailable")
    orders = get_db()["orders"]
    result = await orders.update_one(
        {
            "orderId": order_id.upper(), "status": "pending_fulfillment",
            "fulfillmentDueAt": {"$exists": False},
            "fulfillmentIssue": {"$in": [
                "invalid_credentials", "forbidden", "not_found", "insufficient_balance", "mapping_conflict",
            ]},
        },
        {"$set": {"fulfillmentDueAt": time.time(), "webbuilderFailures": 0},
         "$unset": {"fulfillmentIssue": ""}},
    )
    if not result.modified_count:
        raise HTTPException(409, "This order is not eligible for automatic reconciliation")
    return admin_order(await orders.find_one({"orderId": order_id.upper()}))


@router.post("/orders/{order_id}/reconcile-review")
async def reconcile_review(order_id: str, _: dict = Depends(get_current_admin)):
    service = get_fulfillment()
    if not service or not service.client:
        raise HTTPException(503, "WebBuilder is temporarily unavailable")
    orders = get_db()["orders"]
    order = await orders.find_one({"orderId": order_id.upper()})
    if not order:
        raise HTTPException(404, "Order not found")
    if order.get("webbuilderStatus") != "manual_review" or "webbuilderOrderId" not in order:
        raise HTTPException(409, "This order is not under WebBuilder manual review")
    try:
        result = await service.client.order(order["webbuilderOrderId"])
    except WebBuilderError as error:
        raise supplier_http_error(error) from None
    if result.status in TERMINAL:
        await orders.update_one(
            {"_id": order["_id"], "webbuilderStatus": "manual_review"},
            {"$set": status_fields(result), "$unset": {"fulfillmentIssue": ""}},
        )
    return admin_order(await orders.find_one({"_id": order["_id"]}))


@router.post("/uploads/banner")
async def upload_banner(
    file: UploadFile = File(...),
    _: Dict[str, Any] = Depends(get_current_admin),
):
    ext = ALLOWED_MIME.get(file.content_type or "")
    if not ext:
        raise HTTPException(status_code=400, detail="Only JPG, PNG, or WebP images are allowed")

    raw = await file.read()
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="Image must be under 5 MB")

    os.makedirs(UPLOAD_DIR, exist_ok=True)
    filename = f"banner-{uuid.uuid4().hex[:10]}{ext}"
    dest = os.path.join(UPLOAD_DIR, filename)
    with open(dest, "wb") as f:
        f.write(raw)

    return {"url": f"/uploads/banners/{filename}", "filename": filename}


def save_package_icon(data: bytes) -> str:
    try:
        with Image.open(BytesIO(data), formats=list(PACKAGE_ICON_FORMATS)) as image:
            if max(image.size) > 2048:
                raise HTTPException(422, "Use an icon no larger than 2048 by 2048 pixels")
            extension = PACKAGE_ICON_FORMATS[image.format]
            image.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "Upload a valid JPG, PNG, or WebP image") from None
    filename = uuid.uuid4().hex + extension
    PACKAGE_ICON_DIR.mkdir(parents=True, exist_ok=True)
    with (PACKAGE_ICON_DIR / filename).open("xb") as dest:
        dest.write(data)
    return PACKAGE_ICON_URL + filename


@router.post("/uploads/package-icon", status_code=201)
async def upload_package_icon(file: UploadFile = File(...), _: dict = Depends(get_current_admin)):
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Package icons must be 5 MB or smaller")
    return {"url": await run_in_threadpool(save_package_icon, raw)}


@router.post("/slides")
async def create_slide(payload: CreateSlideRequest, _: Dict[str, Any] = Depends(get_current_admin)):
    db = get_db()
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    slides = list(storefront.get("slides", []))
    new_slide = {
        "id": f"slide-{uuid.uuid4().hex[:8]}",
        "eyebrow": payload.eyebrow,
        "title": payload.title.strip(),
        "subtitle": payload.subtitle.strip(),
        "ctaLabel": payload.ctaLabel,
        "gameSlug": payload.gameSlug.strip(),
        "imageUrl": payload.imageUrl.strip(),
        "accent": payload.accent,
        "active": payload.active,
        "sortOrder": len(slides) + 1,
    }
    slides.append(new_slide)
    await db["storefront"].update_one({"key": "main"}, {"$set": {"slides": slides}})
    return new_slide


@router.patch("/slides/{slide_id}")
async def update_slide(
    slide_id: str,
    payload: UpdateSlideRequest,
    _: Dict[str, Any] = Depends(get_current_admin),
):
    db = get_db()
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    slides = list(storefront.get("slides", []))
    found = None
    updates = {k: v for k, v in payload.model_dump().items() if v is not None}
    for s in slides:
        if s.get("id") == slide_id:
            s.update(updates)
            found = s
            break
    if not found:
        raise HTTPException(status_code=404, detail="Slide not found")
    await db["storefront"].update_one({"key": "main"}, {"$set": {"slides": slides}})
    return found


@router.delete("/slides/{slide_id}")
async def delete_slide(slide_id: str, _: Dict[str, Any] = Depends(get_current_admin)):
    db = get_db()
    storefront = await db["storefront"].find_one({"key": "main"}) or {}
    slides = [s for s in storefront.get("slides", []) if s.get("id") != slide_id]
    await db["storefront"].update_one({"key": "main"}, {"$set": {"slides": slides}})
    return {"deleted": True, "id": slide_id}


@router.post("/games")
async def create_game(payload: CreateGameRequest, _: Dict[str, Any] = Depends(get_current_admin)):
    db = get_db()
    existing = await db["games"].find_one({"slug": payload.slug})
    if existing:
        raise HTTPException(status_code=409, detail="Game slug already exists")
    count = await db["games"].count_documents({})
    doc = {
        "slug": payload.slug.strip().lower(),
        "name": payload.name.strip(),
        "category": payload.category.strip(),
        "currencyLabel": payload.currencyLabel.strip(),
        "region": payload.region.strip(),
        "requiresZone": payload.requiresZone,
        "userIdLabel": "User ID",
        "zoneIdLabel": "Zone ID" if payload.requiresZone else "",
        "description": payload.description.strip(),
        "accentFrom": payload.accentFrom,
        "accentTo": payload.accentTo,
        "shortCode": payload.name[:4].upper(),
        "featured": False,
        "popular": False,
        "badge": "NEW",
        "active": True,
        "manualContact": False,
        "sortOrder": count + 1,
        "packageCount": 0,
        "lowestPrice": 0.0,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    await db["games"].insert_one(doc)
    return _serialize(doc)


@router.patch("/games/{slug}")
async def update_game(
    slug: str,
    payload: UpdateGameRequest,
    _: Dict[str, Any] = Depends(get_current_admin),
):
    db = get_db()
    updates = {k: v for k, v in payload.model_dump().items() if v is not None}
    if not updates:
        raise HTTPException(status_code=400, detail="No updates provided")
    await db["games"].update_one({"slug": slug}, {"$set": updates})
    game = await db["games"].find_one({"slug": slug})
    if not game:
        raise HTTPException(status_code=404, detail="Game not found")
    return _serialize(game)


@router.post("/packages")
async def create_package(payload: CreatePackageRequest, _: Dict[str, Any] = Depends(get_current_admin)):
    db = get_db()
    game = await db["games"].find_one({"slug": payload.gameSlug})
    if not game:
        raise HTTPException(status_code=404, detail="Game not found")
    if payload.supplierProductId is not None:
        service = get_fulfillment()
        if not service or not service.client:
            raise HTTPException(503, "WebBuilder is temporarily unavailable")
        try:
            products = await service.catalog()
        except WebBuilderError as error:
            raise supplier_http_error(error) from None
        if not any(product.product_id == payload.supplierProductId for product in products):
            raise HTTPException(404, "WebBuilder product not found")
    count = await db["packages"].count_documents({"gameSlug": payload.gameSlug})
    doc = {
        "gameSlug": payload.gameSlug,
        "name": payload.name.strip(),
        "amountLabel": payload.amountLabel.strip(),
        "bonusLabel": payload.bonusLabel.strip(),
        "packageCategory": payload.packageCategory.strip(),
        "priceUsd": round(payload.priceUsd, 2),
        "inStock": True,
        "active": True,
        "sortOrder": count + 1,
    }
    if payload.supplierProductId is not None:
        doc["webbuilderProductId"] = payload.supplierProductId
    await db["packages"].insert_one(doc)
    await refresh_package_summary(db, payload.gameSlug)
    return _serialize(doc)


async def refresh_package_summary(db, game_slug: str):
    criteria = {"gameSlug": game_slug, "active": True}
    count = await db["packages"].count_documents(criteria)
    lowest = await db["packages"].find(criteria).sort("priceUsd", 1).limit(1).to_list(length=1)
    await db["games"].update_one(
        {"slug": game_slug},
        {"$set": {"packageCount": count, "lowestPrice": float(lowest[0]["priceUsd"]) if lowest else 0.0}},
    )


async def package_by_id(db, package_id: str) -> dict:
    package = await db["packages"].find_one({"_id": package_id})
    if not package and ObjectId.is_valid(package_id):
        package = await db["packages"].find_one({"_id": ObjectId(package_id)})
    if not package:
        raise HTTPException(404, "Package not found")
    return package


@router.get("/packages/{package_id}")
async def get_package_for_edit(package_id: str, _: dict = Depends(get_current_admin)):
    package = await package_by_id(get_db(), package_id)
    product_id = package.get("webbuilderProductId", package.get("supplierProductId"))
    cost = None
    service = get_fulfillment()
    if product_id is not None and service and service.client:
        try:
            cost = next((product.price_cents for product in await service.catalog()
                         if product.product_id == product_id and product.currency == "USD"), None)
        except WebBuilderError:
            pass
    return {
        "_id": str(package["_id"]), "name": package["name"], "amountLabel": package.get("amountLabel") or package["name"],
        "gameSlug": package["gameSlug"], "packageCategory": package.get("packageCategory", "diamonds"),
        "priceUsd": package["priceUsd"], "bonusLabel": package.get("bonusLabel", ""),
        "sortOrder": package.get("sortOrder", 0), "active": package.get("active", True),
        "iconUrl": package.get("iconUrl", ""), "supplierCostCents": cost,
        "supplier": "WebBuilder" if product_id is not None else None,
    }


@router.put("/packages/{package_id}")
async def edit_package(package_id: str, payload: EditPackageRequest, _: dict = Depends(get_current_admin)):
    db = get_db()
    package = await package_by_id(db, package_id)
    if payload.iconUrl and not (PACKAGE_ICON_DIR / payload.iconUrl.removeprefix(PACKAGE_ICON_URL)).is_file():
        raise HTTPException(422, "Upload the package icon again")
    updates = payload.model_dump()
    updates["priceUsd"] = float(payload.priceUsd)
    result = await db["packages"].update_one({"_id": package["_id"]}, {"$set": updates})
    if not result.matched_count:
        raise HTTPException(404, "Package not found")
    await refresh_package_summary(db, package["gameSlug"])
    return {"id": str(package["_id"])}


@router.patch("/orders/{order_id}/status")
async def update_order_status(
    order_id: str,
    payload: UpdateOrderStatusRequest,
    _: Dict[str, Any] = Depends(get_current_admin),
):
    db = get_db()
    order = await db["orders"].find_one({"orderId": order_id.upper()})
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    if "webbuilderPriceSnapshot" in order:
        raise HTTPException(409, "WebBuilder manages this order's fulfillment status")
    updates: Dict[str, Any] = {"status": payload.status}
    if payload.status == "completed":
        now = datetime.now(timezone.utc).isoformat()
        updates["paidAt"] = order.get("paidAt") or now
        updates["deliveredAt"] = now
    await db["orders"].update_one({"orderId": order["orderId"]}, {"$set": updates})
    updated = await db["orders"].find_one({"orderId": order["orderId"]})
    return _serialize(updated)
