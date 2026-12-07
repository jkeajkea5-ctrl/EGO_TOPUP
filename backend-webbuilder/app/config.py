from functools import lru_cache
from typing import List
from pydantic import AliasChoices, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "EGO TOPUP — Cinematic Game Top-Up API"
    mongodb_uri: str = ""
    mongodb_db_name: str = "ego_topup"
    jwt_secret: str = ""
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 10080
    admin_email: str = ""
    admin_password: str = ""
    admin_owner_email: str = ""
    admin_allowed_ips: str | None = None
    admin_trusted_proxies: str | None = None
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    node_env: str = "development"
    site_name: str = "EGO TOPUP"
    order_prefix: str = "EGO"
    port: int = 5000
    client_url: str = "http://localhost:5173"

    # WebBuilderService reseller API
    webbuilder_api_key: SecretStr = SecretStr("")
    webbuilder_webhook_secret: SecretStr = SecretStr("")
    webbuilder_connect_timeout_seconds: float = Field(default=3, gt=0, le=10)
    webbuilder_read_timeout_seconds: float = Field(default=10, gt=0, le=30)
    g2bulk_api_key: SecretStr = SecretStr("")
    g2bulk_base_url: str = "https://api.g2bulk.com"
    khqr_payment_payload: str = ""
    khqrpay_api_key: SecretStr = Field(
        default=SecretStr(""), validation_alias=AliasChoices("KHQRPAY_API_KEY", "KHQR_PAY_ABA_API_KEY")
    )
    khqrpay_webhook_secret: SecretStr = Field(
        default=SecretStr(""),
        validation_alias=AliasChoices("KHQRPAY_WEBHOOK_SECRET", "KHQR_PAY_ABA_WEBHOOK_SECRET"),
    )
    khqrpay_webhook_url: str = ""

    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", hide_input_in_errors=True, populate_by_name=True,
    )

    @property
    def cors_origin_list(self) -> List[str]:
        origins = [o.strip() for o in self.cors_origins.split(",") if o.strip()]
        if self.client_url and self.client_url not in origins:
            origins.append(self.client_url)
        return origins


@lru_cache
def get_settings() -> Settings:
    return Settings()
