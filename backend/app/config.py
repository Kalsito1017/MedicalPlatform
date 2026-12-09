"""Application configuration and structured logging.

Secrets are held in SecretStr fields so they are redacted from repr/log output.
Startup validation reports missing or invalid variables by NAME only; values are
never included in error messages.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import SecretStr, ValidationError, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Log record fields whose values must never appear in logs.
SENSITIVE_FIELD_MARKERS: tuple[str, ...] = (
    "password",
    "token",
    "secret",
    "api_key",
    "authorization",
    "cookie",
    "session",
)
REDACTED = "[REDACTED]"

# Absolute ceiling for any exact-route upload allowance. The body-size
# middleware clamps every configured route value to this constant.
MAX_UPLOAD_HARD_LIMIT = 8 * 1024 * 1024
VOICE_MAX_UPLOAD_HARD_LIMIT = MAX_UPLOAD_HARD_LIMIT
MESSAGE_ATTACHMENT_HARD_LIMIT = MAX_UPLOAD_HARD_LIMIT

_DSN_CREDENTIALS_RE = re.compile(r"(://[^/\s:@]+):[^/\s@]+@")


class ConfigurationError(RuntimeError):
    """Raised when configuration is missing or invalid. Never contains secret values."""


class Settings(BaseSettings):
    """Environment-driven application settings.

    Required variables: APP_SECRET_KEY, DATABASE_URL. Everything else has a safe
    development default. See .env.example for the canonical variable list.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # --- Core application ---
    app_env: Literal["development", "test", "production"] = "development"
    app_secret_key: SecretStr
    public_origin: str = "http://localhost:8000"
    api_base_url: str = "http://localhost:8000"
    api_docs_enabled: bool | None = None  # None = enabled outside production
    log_level: str = "INFO"

    # --- Database ---
    database_url: SecretStr
    migration_database_url: SecretStr | None = None

    # --- Sessions (consumed by the Phase 5 auth agent) ---
    session_cookie_name: str = "cap_session"
    session_ttl_hours: int = 8
    # Revoke every server-side session before accepting traffic on startup.
    # This makes an application restart end all existing browser sessions.
    session_invalidate_on_startup: bool = True
    # Session/CSRF cookie `Secure` attribute: None = automatic (Secure when
    # APP_ENV=production or the request arrives over HTTPS); True/False force it.
    session_cookie_secure: bool | None = None
    csrf_cookie_name: str = "csrf_token"

    # --- LLM (optional; the app runs fully without it) ---
    # None = auto: enabled when LLM_API_KEY is present. False = explicit kill
    # switch. True = require a key (still fails closed if it is missing).
    llm_enabled: bool | None = None
    # OpenCode Go endpoint (requires an active Go subscription). The standard
    # https://opencode.ai/inference endpoint remains documented for funded keys.
    llm_api_base_url: str = "https://opencode.ai/inference/go"
    llm_api_key: SecretStr | None = None
    llm_model: str = ""
    # The "Did you mean?" transcription check needs a fast, non-reasoning model:
    # a reasoning model can spend the whole token budget on hidden reasoning and
    # return an empty final message. This model is used only for that check.
    llm_correction_model: str = "gpt-6-luna"
    llm_max_tool_calls: int = 4
    llm_request_timeout_seconds: int = 45
    # In-process background AI jobs: bounded concurrency; jobs are durable
    # status rows but execution does not survive a process restart.
    ai_job_max_concurrent: int = 2

    # --- Scheduling / clinic timezone ---
    clinic_timezone: str = "Europe/Sofia"

    # --- Voice transcription (optional self-hosted whisper.cpp) ---
    whisper_base_url: str | None = None
    # Optional second private whisper.cpp service with the small multilingual
    # model. It is used only for short, explicitly-English recordings, where
    # measured latency drops from ~15 s to ~1-3 s. Bulgarian, Auto and longer
    # recordings stay on the large model for accuracy.
    whisper_fast_base_url: str | None = None
    whisper_fast_model_name: str = "base-q5_1"
    voice_fast_max_duration_seconds: float = 15.0
    whisper_timeout_seconds: int = 300
    # Build-time selector and the label returned by the API. When both are set
    # they must match; see _validate_whisper_model_name.
    whisper_model: str | None = None
    whisper_model_name: str = "large-v3-turbo-q8_0"
    whisper_auth_mode: Literal["none", "bearer", "gcp_iam"] = "none"
    whisper_bearer_token: SecretStr | None = None
    whisper_audience: str | None = None
    # Hard cap for the single route that may exceed the global 1 MiB body limit.
    # The middleware clamps to this value, so a bad environment value cannot
    # open an unbounded upload path.
    voice_max_upload_bytes: int = 4 * 1024 * 1024
    voice_max_duration_seconds: int = 60
    voice_ffmpeg_timeout_seconds: int = 30
    # One CPU-heavy inference at a time by default; the app rejects a second
    # request/job instead of oversubscribing CPU and RAM.
    voice_max_concurrent_inferences: int = 1
    # Completed/transient job data lives only in memory and is removed after
    # this short TTL. Audio is kept in a private temp directory only while the
    # job runs.
    voice_job_ttl_seconds: int = 600
    # Conservative optional preprocessing. The synthetic benchmark found no
    # stable gain that justified enabling a filter globally, so the default
    # remains the original conversion. Supported values are benchmarked in
    # docs/SPEECH_RECOGNITION.md; arnndn remains benchmark-only because it had
    # no consistent win and needs an extra model.
    voice_preprocessing: Literal["none", "highpass", "afftdn"] = "none"
    voice_highpass_hz: int = 80
    voice_afftdn_noise_reduction: float = 12.0
    voice_afftdn_noise_floor: float = -40.0
    # Silero VAD is request-controlled; the speech image must contain the
    # pinned ggml-silero-v6.2.0 model. Conservative defaults preserve quiet
    # consonants and word edges while rejecting silence-only clips.
    voice_vad_enabled: bool = True
    voice_vad_threshold: float = 0.35
    voice_vad_min_speech_ms: int = 250
    voice_vad_min_silence_ms: int = 500
    voice_vad_speech_pad_ms: int = 300
    voice_vad_samples_overlap: float = 0.15
    # Language-specific prompts are used only for an explicitly selected
    # language and recordings at least this long. Auto-detect never receives a
    # prompt because the spoken language is not known before inference.
    voice_prompt_enabled: bool = True
    voice_prompt_min_duration_seconds: float = 8.0
    voice_prompt_en: str = (
        "Clinical conversation. Medical history, diagnosis, blood pressure, "
        "hemoglobin, creatinine, potassium, sodium, glucose, ultrasound, "
        "electrocardiogram, hypertension, diabetes."
    )
    voice_prompt_bg: str = (
        "Медицински разговор. Анамнеза, диагноза, артериално налягане, "
        "хемоглобин, креатинин, калий, натрий, глюкоза, ехография, "
        "електрокардиограма, хипертония, захарен диабет."
    )

    # --- Staff-message attachments ---
    # Stored in PostgreSQL with the message; the exact-route body allowance is
    # the hard ceiling, while this file-size limit bounds the stored bytes.
    message_attachment_max_bytes: int = 5 * 1024 * 1024

    @field_validator("clinic_timezone")
    @classmethod
    def _validate_clinic_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("CLINIC_TIMEZONE must be a valid IANA timezone name.") from exc
        return value

    @field_validator("public_origin")
    @classmethod
    def _validate_public_origin(cls, value: str) -> str:
        """The canonical public origin used by robots.txt and sitemap.xml.

        It must be an origin only (no path/query/fragment) so generated
        absolute URLs cannot be ambiguous. The deployment owner sets it to the
        verified production origin; local defaults remain valid.
        """
        parsed = urlparse(value)
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.netloc
            or parsed.path not in ("", "/")
            or parsed.query
            or parsed.fragment
            or parsed.username
            or parsed.password
        ):
            raise ValueError(
                "PUBLIC_ORIGIN must be an http(s) origin without a path, query, or fragment."
            )
        return value.rstrip("/")

    @field_validator("voice_max_upload_bytes")
    @classmethod
    def _validate_voice_upload_size(cls, value: int) -> int:
        if not 64 * 1024 <= value <= VOICE_MAX_UPLOAD_HARD_LIMIT:
            raise ValueError(
                "VOICE_MAX_UPLOAD_BYTES must be between 65536 and "
                f"{VOICE_MAX_UPLOAD_HARD_LIMIT} bytes."
            )
        return value

    @field_validator("voice_max_duration_seconds")
    @classmethod
    def _validate_voice_duration(cls, value: int) -> int:
        if not 1 <= value <= 300:
            raise ValueError("VOICE_MAX_DURATION_SECONDS must be between 1 and 300.")
        return value

    @field_validator("message_attachment_max_bytes")
    @classmethod
    def _validate_message_attachment_size(cls, value: int) -> int:
        if not 64 * 1024 <= value <= MESSAGE_ATTACHMENT_HARD_LIMIT:
            raise ValueError(
                "MESSAGE_ATTACHMENT_MAX_BYTES must be between 65536 and "
                f"{MESSAGE_ATTACHMENT_HARD_LIMIT} bytes."
            )
        return value

    @field_validator("whisper_timeout_seconds")
    @classmethod
    def _validate_whisper_timeout(cls, value: int) -> int:
        if not 1 <= value <= 600:
            raise ValueError("WHISPER_TIMEOUT_SECONDS must be between 1 and 600 seconds.")
        return value

    @field_validator("voice_ffmpeg_timeout_seconds")
    @classmethod
    def _validate_ffmpeg_timeout(cls, value: int) -> int:
        if not 1 <= value <= 120:
            raise ValueError("VOICE_FFMPEG_TIMEOUT_SECONDS must be between 1 and 120 seconds.")
        return value

    @field_validator("voice_fast_max_duration_seconds")
    @classmethod
    def _validate_voice_fast_max_duration(cls, value: float) -> float:
        if value <= 0 or value > 60:
            raise ValueError(
                "VOICE_FAST_MAX_DURATION_SECONDS must be greater than 0 and at most 60."
            )
        return value

    @field_validator("ai_job_max_concurrent")
    @classmethod
    def _validate_ai_job_concurrency(cls, value: int) -> int:
        if not 1 <= value <= 4:
            raise ValueError("AI_JOB_MAX_CONCURRENT must be between 1 and 4.")
        return value

    @field_validator("voice_max_concurrent_inferences")
    @classmethod
    def _validate_voice_concurrency(cls, value: int) -> int:
        if not 1 <= value <= 4:
            raise ValueError("VOICE_MAX_CONCURRENT_INFERENCES must be between 1 and 4.")
        return value

    @field_validator("voice_job_ttl_seconds")
    @classmethod
    def _validate_voice_job_ttl(cls, value: int) -> int:
        if not 60 <= value <= 3600:
            raise ValueError("VOICE_JOB_TTL_SECONDS must be between 60 and 3600 seconds.")
        return value

    @field_validator("voice_highpass_hz")
    @classmethod
    def _validate_voice_highpass(cls, value: int) -> int:
        if not 20 <= value <= 500:
            raise ValueError("VOICE_HIGHPASS_HZ must be between 20 and 500.")
        return value

    @field_validator("voice_afftdn_noise_reduction")
    @classmethod
    def _validate_voice_afftdn_nr(cls, value: float) -> float:
        if not 0.01 <= value <= 97:
            raise ValueError("VOICE_AFFTDN_NOISE_REDUCTION must be between 0.01 and 97.")
        return value

    @field_validator("voice_afftdn_noise_floor")
    @classmethod
    def _validate_voice_afftdn_nf(cls, value: float) -> float:
        if not -80 <= value <= -20:
            raise ValueError("VOICE_AFFTDN_NOISE_FLOOR must be between -80 and -20.")
        return value

    @field_validator("voice_vad_threshold", "voice_vad_samples_overlap")
    @classmethod
    def _validate_unit_interval(cls, value: float) -> float:
        if not 0 <= value <= 1:
            raise ValueError("VAD threshold and overlap must be between 0 and 1.")
        return value

    @field_validator("voice_vad_min_speech_ms", "voice_vad_min_silence_ms")
    @classmethod
    def _validate_vad_duration(cls, value: int) -> int:
        if not 0 <= value <= 5000:
            raise ValueError("VAD speech/silence durations must be between 0 and 5000 ms.")
        return value

    @field_validator("voice_vad_speech_pad_ms")
    @classmethod
    def _validate_vad_pad(cls, value: int) -> int:
        if not 0 <= value <= 1000:
            raise ValueError("VOICE_VAD_SPEECH_PAD_MS must be between 0 and 1000.")
        return value

    @field_validator("voice_prompt_min_duration_seconds")
    @classmethod
    def _validate_prompt_min_duration(cls, value: float) -> float:
        if not 0 <= value <= 60:
            raise ValueError("VOICE_PROMPT_MIN_DURATION_SECONDS must be between 0 and 60.")
        return value

    @field_validator("voice_prompt_en", "voice_prompt_bg")
    @classmethod
    def _validate_prompt_text(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if len(cleaned) > 1000:
            raise ValueError("Voice prompts must be at most 1000 characters.")
        return cleaned

    @field_validator("whisper_base_url", "whisper_fast_base_url")
    @classmethod
    def _validate_whisper_base_url(
        cls, value: str | None, info: ValidationInfo
    ) -> str | None:
        if value is None or not value.strip():
            return None
        parsed = urlparse(value.strip())
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.netloc
            or parsed.path not in ("", "/")
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
        ):
            field = str(info.field_name or "WHISPER_BASE_URL").upper()
            raise ValueError(
                f"{field} must be an http(s) origin without credentials, path, or query."
            )
        return value.strip().rstrip("/")

    @field_validator("whisper_model_name")
    @classmethod
    def _validate_whisper_model_name(
        cls, value: str, info: ValidationInfo
    ) -> str:
        selected = info.data.get("whisper_model")
        if selected and value != selected:
            raise ValueError(
                "WHISPER_MODEL and WHISPER_MODEL_NAME must match."
            )
        return value

    @model_validator(mode="after")
    def _validate_whisper_auth(self) -> "Settings":
        if self.whisper_auth_mode == "bearer" and (
            self.whisper_bearer_token is None
            or not self.whisper_bearer_token.get_secret_value().strip()
        ):
            raise ValueError(
                "WHISPER_BEARER_TOKEN is required when WHISPER_AUTH_MODE=bearer."
            )
        if self.whisper_auth_mode == "gcp_iam" and not (self.whisper_audience or "").strip():
            raise ValueError(
                "WHISPER_AUDIENCE is required when WHISPER_AUTH_MODE=gcp_iam."
            )
        return self

    # --- Demo bootstrap (seed time only; never real credentials) ---
    demo_admin_email: str | None = None
    demo_admin_password: SecretStr | None = None
    demo_doctor_email: str | None = None
    demo_doctor_password: SecretStr | None = None
    demo_nurse_email: str | None = None
    demo_nurse_password: SecretStr | None = None

    # --- CORS / transport limits ---
    allowed_origins: str = "http://localhost:5173,http://localhost:8000"
    request_max_body_bytes: int = 1_048_576

    # --- Static frontend (single-origin local dev and the Docker image) ---
    # None = auto-detect <repo>/frontend next to backend/. In production the
    # frontend is served by Cloudflare Pages and this stays unused.
    frontend_dir: str | None = None

    @property
    def resolved_frontend_dir(self) -> Path | None:
        """Absolute frontend directory to serve, or None when unavailable.

        An explicit FRONTEND_DIR must exist (a wrong value disables static
        serving rather than guessing). The default is the repository layout:
        <repo>/frontend beside <repo>/backend. API-only deployments simply have
        no frontend directory and keep serving /api/v1 and /health/* normally.
        """
        if self.frontend_dir:
            candidate = Path(self.frontend_dir).expanduser()
            return candidate.resolve() if candidate.is_dir() else None
        default = Path(__file__).resolve().parents[2] / "frontend"
        return default.resolve() if default.is_dir() else None

    @property
    def cors_origins(self) -> list[str]:
        """Parse ALLOWED_ORIGINS into validated, de-duplicated origins."""
        raw = [part.strip() for part in self.allowed_origins.split(",")]
        origins: list[str] = []
        for origin in raw:
            if not origin:
                continue
            parsed = urlparse(origin)
            if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.path not in ("", "/"):
                raise ConfigurationError(
                    "Invalid or missing configuration. Invalid variables: ALLOWED_ORIGINS "
                    "(entries must be http(s) origins, e.g. https://app.example.com)."
                )
            if origin not in origins:
                origins.append(origin)
        return origins

    @property
    def docs_enabled(self) -> bool:
        if self.api_docs_enabled is not None:
            return self.api_docs_enabled
        return self.app_env != "production"

    @property
    def effective_migration_url(self) -> SecretStr:
        """Migrations may use elevated credentials; prefer MIGRATION_DATABASE_URL."""
        return self.migration_database_url or self.database_url


def load_settings(*, env_file: str | None = ".env") -> Settings:
    """Build Settings, converting validation failures into a names-only error.

    Pass env_file=None to read the environment only (tests).
    """
    try:
        return Settings(_env_file=env_file)
    except ValidationError as exc:
        missing: list[str] = []
        invalid: list[str] = []
        for error in exc.errors():
            name = str(error.get("loc", ("unknown",))[-1]).upper()
            if error.get("type") == "missing":
                missing.append(name)
            else:
                invalid.append(name)
        parts: list[str] = ["Invalid or missing configuration."]
        if missing:
            parts.append(f"Missing variables: {', '.join(sorted(set(missing)))}.")
        if invalid:
            parts.append(f"Invalid variables: {', '.join(sorted(set(invalid)))}.")
        parts.append("See .env.example for the expected variable names (values are never printed).")
        # `from None`: the chained ValidationError may contain submitted values.
        raise ConfigurationError(" ".join(parts)) from None


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached application settings. Tests can call get_settings.cache_clear()."""
    return load_settings()


# ---------------------------------------------------------------------------
# Structured logging with secret redaction
# ---------------------------------------------------------------------------


def scrub(text: str) -> str:
    """Mask inline credentials (e.g. postgres://user:password@host) in free text."""
    return _DSN_CREDENTIALS_RE.sub(r"\1:" + REDACTED + "@", text)


def redact_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """Redact values of sensitive-named fields (recursively for nested dicts)."""
    redacted: dict[str, Any] = {}
    for key, value in fields.items():
        lowered = key.lower()
        if any(marker in lowered for marker in SENSITIVE_FIELD_MARKERS):
            redacted[key] = REDACTED
        elif isinstance(value, dict):
            redacted[key] = redact_fields(value)
        else:
            redacted[key] = value
    return redacted


_LOG_RECORD_STANDARD_FIELDS = frozenset(
    logging.LogRecord("", 0, "", 0, "", (), None).__dict__
) | {"message", "asctime", "taskName"}


class JsonLogFormatter(logging.Formatter):
    """One JSON object per line; extra fields included; sensitive fields redacted."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "msg": scrub(record.getMessage()),
        }
        for key, value in record.__dict__.items():
            if key not in _LOG_RECORD_STANDARD_FIELDS:
                payload[key] = value
        if record.exc_info and record.exc_info[0] is not None:
            payload["exc_type"] = record.exc_info[0].__name__
        payload = redact_fields(payload)
        return json.dumps(payload, default=str)


def setup_logging(level: str = "INFO") -> None:
    """Attach the structured handler to the root logger (idempotent).

    Existing handlers (e.g. pytest's capture handler) are left untouched.
    """
    root = logging.getLogger()
    root.setLevel(level.upper())
    if any(getattr(handler, "_clinical_platform_handler", False) for handler in root.handlers):
        return
    handler = logging.StreamHandler()
    handler.setFormatter(JsonLogFormatter())
    handler._clinical_platform_handler = True  # type: ignore[attr-defined]
    root.addHandler(handler)
