"""Runtime configuration.

All values can be overridden with environment variables prefixed ``LAS_`` (for example
``LAS_API_PORT=9000``) or a ``.env`` file in the repository root. No secrets live in this file:
signing keys are generated on first start and stored under the data directory, and the optional
Hugging Face token is read from the environment or ``.env`` as a ``SecretStr``, which never
appears in logs or reprs.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import AliasChoices, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="LAS_", env_file=str(REPO_ROOT / ".env"), extra="ignore"
    )

    # Filesystem layout. Everything under data_dir is git-ignored.
    data_dir: Path = REPO_ROOT / "data"
    models_dir: Path | None = None
    media_dir: Path | None = None
    logs_dir: Path | None = None
    db_path: Path | None = None
    comfy_dir: Path | None = None
    pixel_python: Path | None = None
    registry_path: Path = REPO_ROOT / "models" / "registry.yaml"
    workflows_dir: Path = REPO_ROOT / "workflows"

    # Gateway. 0.0.0.0 is required for phones on the LAN; restrict with the Windows firewall
    # rule created by setup.ps1 (private networks only), or set to a Tailscale IP.
    api_host: str = "0.0.0.0"  # noqa: S104 - intentional, see comment above
    api_port: int = 8420

    # Internal ComfyUI process. Always loopback-only.
    comfy_host: str = "127.0.0.1"
    comfy_port: int = 8188

    # Auth
    access_token_ttl_s: int = 60 * 60
    refresh_token_ttl_s: int = 60 * 60 * 24 * 90
    pairing_code_ttl_s: int = 5 * 60
    account_mode: bool = False
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from: str | None = None
    smtp_starttls: bool = True

    # Limits
    max_upload_mb: int = 40
    max_video_upload_mb: int = 200
    max_image_pixels: int = 4096 * 4096
    disk_safety_margin_gb: int = 50
    rate_limit_per_minute: int = 5000

    # CORS: only needed for browser clients. Native apps do not send Origin.
    cors_origins: list[str] = Field(default_factory=list)

    # Only for gated Hugging Face models (none of the current defaults are gated). `HF_TOKEN` is
    # accepted as well as `LAS_HF_TOKEN`, from the environment or `.env`.
    hf_token: SecretStr | None = Field(
        default=None, validation_alias=AliasChoices("LAS_HF_TOKEN", "HF_TOKEN")
    )

    def hf_token_value(self) -> str | None:
        return self.hf_token.get_secret_value() if self.hf_token else None

    @property
    def models_path(self) -> Path:
        return self.models_dir or self.data_dir / "models"

    @property
    def media_path(self) -> Path:
        if self.account_mode:
            from studio.accounts import active_user, user_path
            user_id = active_user.get()
            if user_id:
                return user_path(user_id) / "media"
        return self.media_dir or self.data_dir / "media"

    @property
    def logs_path(self) -> Path:
        return self.logs_dir or self.data_dir / "logs"

    @property
    def database_path(self) -> Path:
        return self.db_path or self.data_dir / "studio.db"

    @property
    def comfy_path(self) -> Path:
        return self.comfy_dir or self.data_dir / "runtime" / "comfyui"

    @property
    def secrets_path(self) -> Path:
        return self.data_dir / "secrets"

    @property
    def comfy_url(self) -> str:
        return f"http://{self.comfy_host}:{self.comfy_port}"

    def ensure_dirs(self) -> None:
        for p in (
            self.data_dir,
            self.models_path,
            self.media_path,
            self.media_path / "inputs",
            self.media_path / "outputs",
            self.media_path / "thumbnails",
            self.media_path / "tmp",
            self.logs_path,
            self.secrets_path,
        ):
            p.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    return Settings()
