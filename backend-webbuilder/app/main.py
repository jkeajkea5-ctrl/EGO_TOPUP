from contextlib import asynccontextmanager
import asyncio
import logging
import os
import tempfile
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import admin_access
from .config import get_settings
from .db import db_manager
from .seed import seed_database
from .routes import admin, admin_security, auth_wallet, contact, khqr_payments, orders, storefront
from .services import fulfillment, g2bulk, khqr_checkout
from .services.khqrpay import KHQRPayClient
from .services.webbuilder import WebBuilderClient

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


UPLOAD_ROOT = (
    os.path.join(tempfile.gettempdir(), "ego-topup-uploads")
    if os.getenv("VERCEL") == "1"
    else os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "uploads"))
)
os.makedirs(os.path.join(UPLOAD_ROOT, "banners"), exist_ok=True)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if len(settings.jwt_secret) < 32:
        raise RuntimeError("Configure JWT_SECRET with at least 32 random characters")
    if not settings.admin_email.strip():
        raise RuntimeError("Configure ADMIN_EMAIL for the administrator account")
    try:
        admin_access.allowed_networks(settings)
        admin_access.trusted_proxies(settings)
    except ValueError:
        raise RuntimeError("Check ADMIN_ALLOWED_IPS and ADMIN_TRUSTED_PROXIES") from None
    await db_manager.connect()
    client = None
    worker = None
    payment_client = None
    payment_worker = None
    try:
        existing_admin = await db_manager.db["users"].find_one({
            "email": settings.admin_email,
            "role": "admin",
        })
        if not existing_admin and len(settings.admin_password) < 14:
            raise RuntimeError("Set an ADMIN_PASSWORD of at least 14 characters before creating the initial admin")
        key = settings.webbuilder_api_key.get_secret_value()
        payment_key = settings.khqrpay_api_key.get_secret_value()
        g2bulk_key = settings.g2bulk_api_key.get_secret_value().strip()
        webhook_enabled = bool(settings.webbuilder_webhook_secret.get_secret_value())
        if payment_key and not key:
            raise RuntimeError("Configure WEBBUILDER_API_KEY to enable automated storefront checkout")
        payment_webhook = settings.khqrpay_webhook_url.strip()
        if payment_key and payment_webhook:
            try:
                uri = urlsplit(payment_webhook)
                valid = uri.scheme == "https" and uri.hostname and uri.username is None and not uri.fragment
            except ValueError:
                valid = False
            if not valid or not settings.khqrpay_webhook_secret.get_secret_value():
                raise RuntimeError("Configure a public HTTPS KHQR PAY webhook URL and its signing secret")
        await seed_database()
        await admin_access.migrate(db_manager.db)
        if key or webhook_enabled:
            await fulfillment.migrate(db_manager.db)
            if key:
                limiter = fulfillment.MongoRateLimit(db_manager.db)
                client = WebBuilderClient(
                    key, limiter.acquire, limiter.cooldown,
                    connect_timeout=settings.webbuilder_connect_timeout_seconds,
                    read_timeout=settings.webbuilder_read_timeout_seconds,
                )
            fulfillment.integration = fulfillment.Fulfillment(db_manager.db, client)
            worker = asyncio.create_task(fulfillment.integration.run())
        if payment_key:
            payment_client = KHQRPayClient(payment_key)
            khqr_checkout.checkout = khqr_checkout.PaymentCheckout(db_manager.db, payment_client, payment_webhook or None)
            await khqr_checkout.checkout.migrate()
            payment_worker = asyncio.create_task(khqr_checkout.checkout.run())
        if g2bulk_key and g2bulk.valid_base_url(settings.g2bulk_base_url):
            g2bulk.account = g2bulk.G2BulkAccount(g2bulk_key)
        yield
    finally:
        if g2bulk.account:
            await g2bulk.account.close()
            g2bulk.account = None
        fulfillment.integration = None
        khqr_checkout.checkout = None
        if payment_worker:
            payment_worker.cancel()
            await asyncio.gather(payment_worker, return_exceptions=True)
        if payment_client:
            await payment_client.close()
        if worker:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
        if client:
            await client.close()
        await db_manager.close()


settings = get_settings()
app = FastAPI(title=settings.app_name, version="1.0.0", lifespan=lifespan)


@app.exception_handler(RequestValidationError)
async def validate_request(request: Request, error: RequestValidationError):
    if request.url.path.startswith(("/api/admin/", "/api/admin-invites/")):
        return JSONResponse({"detail": "Check the submitted admin or invitation details"}, status_code=422)
    return await request_validation_exception_handler(request, error)


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/uploads", StaticFiles(directory=UPLOAD_ROOT), name="uploads")

app.include_router(storefront.router)
app.include_router(orders.router)
app.include_router(khqr_payments.router)
app.include_router(auth_wallet.router)
app.include_router(admin.router)
app.include_router(admin_security.owner_router)
app.include_router(admin_security.invite_router)
app.include_router(contact.router)


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "service": "ego-topup-api",
        "databaseMode": db_manager.mode,
    }
