"""Self-hosted speech-to-text: bounded upload -> FFmpeg -> whisper.cpp.

Security properties enforced here (docs/SPEECH_RECOGNITION.md):

- the upload is streamed to a private temporary directory with a hard byte
  cap, never to a user-named path, and the directory is removed in `finally`;
- the media type is checked, then FFprobe/FFmpeg decide whether the bytes are
  usable audio; subprocesses use argument lists (never a shell) with timeouts;
- duration and the converted PCM size are bounded before the speech service is
  called, so a small-compressed but very long file cannot bypass the cap;
- transcripts and audio bytes are never logged, audited, or persisted;
- all dependency failures become controlled 503/429 application errors.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import math
import re
import shutil
import tempfile
import time
import uuid
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import httpx
from fastapi import UploadFile

from app.audit.logger import record_audit_event
from app.config import Settings
from app.errors import DependencyUnavailable, RateLimited, ValidationFailed
from app.llm.limiter import SlidingWindowRateLimiter


class SpeechTimeout(DependencyUnavailable):
    """The speech service accepted the request but did not respond in time."""


logger = logging.getLogger(__name__)

# This endpoint is the only place allowed a larger-than-global request body.
# (The API router adds the /api/v1 prefix; the middleware needs the full path.)
VOICE_TRANSCRIPTION_PATH = "/api/v1/voice/transcriptions"
VOICE_TRANSCRIPTION_JOB_PATH = "/api/v1/voice/transcriptions/jobs"
VOICE_MAX_REQUESTS_PER_MINUTE = 12

_ALLOWED_CONTENT_TYPE_PREFIXES = ("audio/",)
_ALLOWED_CONTENT_TYPES = frozenset(
    {"video/webm", "video/mp4", "application/ogg", "application/octet-stream"}
)
_READ_CHUNK_BYTES = 64 * 1024
_MIN_AUDIO_SECONDS = 0.15
_MAX_DURATION_TOLERANCE_SECONDS = 0.5
_WAV_SAMPLE_RATE = 16_000
_WAV_CHANNELS = 1
_WAV_SAMPLE_WIDTH = 2
# A 16 kHz mono 16-bit WAV is 32 kB/s; allow the header and encoder padding.
_MAX_CONVERTED_BYTES = _WAV_SAMPLE_RATE * _WAV_CHANNELS * _WAV_SAMPLE_WIDTH * 300 + 1_048_576

voice_rate_limiter = SlidingWindowRateLimiter(
    window_seconds=60, max_requests=VOICE_MAX_REQUESTS_PER_MINUTE
)


@dataclass(frozen=True)
class WhisperResult:
    """The transcribed text plus the language and model used."""

    text: str
    language: str
    model: str = ""


def _whisper_endpoint(
    settings: Settings, *, language: str, duration_seconds: float
) -> tuple[str | None, str]:
    """Select the private speech service and model label for this request.

    Short explicit-English clips use the small multilingual model, which is
    measured at 1-3 s instead of 13-20 s. Bulgarian, Auto and longer recordings
    stay on the large model because the small model degraded Bulgarian clinical
    terms in the benchmark.
    """
    fast = (
        bool(settings.whisper_fast_base_url)
        and language == "en"
        and duration_seconds <= settings.voice_fast_max_duration_seconds
    )
    if fast:
        return settings.whisper_fast_base_url, settings.whisper_fast_model_name
    return settings.whisper_base_url, settings.whisper_model_name


@dataclass(frozen=True)
class TranscriptionResult:
    text: str
    language: Literal["en", "bg"]
    model: str
    duration_seconds: float


@dataclass
class VoiceJob:
    """Short-lived in-memory state for one asynchronous transcription job.

    Audio lives only in the private temp directory until the worker finishes.
    The transcript is held in memory for the configured TTL and is never
    persisted or logged.
    """

    id: str
    user_id: str
    language: Literal["en", "bg", "auto"]
    content_type: str
    directory: Path
    source: Path
    status: str = "queued"
    created_at: float = 0.0
    updated_at: float = 0.0
    result: TranscriptionResult | None = None
    error: dict[str, Any] | None = None
    expires_at: float | None = None
    task: asyncio.Task | None = None
    actor_user_id: uuid.UUID | None = None
    request_id: str | None = None
    ip: str | None = None


_WHISPER_LANGUAGE_ALIASES = {
    "en": "en",
    "eng": "en",
    "english": "en",
    "bg": "bg",
    "bul": "bg",
    "bulgarian": "bg",
}
_LANGUAGE_CODE_RE = re.compile(r"^[a-z]{2,8}$")
_CYRILLIC_RE = re.compile(r"[А-Яа-яЁё]")


def _detected_language(payload: dict[str, Any], *, requested: str, text: str) -> str:
    """Return the language whisper detected, or the doctor's manual choice.

    `verbose_json` exposes `language_probabilities` and `detected_language`.
    A fixed request language always wins (the doctor explicitly overrode
    detection); `auto` trusts the model and falls back to the transcript's
    script only when the response carries no usable language field.
    """
    if requested in {"en", "bg"}:
        return requested

    probabilities = payload.get("language_probabilities")
    if isinstance(probabilities, dict) and probabilities:
        candidates = [
            (str(code).strip().lower(), value)
            for code, value in probabilities.items()
            if isinstance(code, str) and isinstance(value, (int, float))
        ]
        if candidates:
            code = max(candidates, key=lambda item: item[1])[0]
            if _LANGUAGE_CODE_RE.fullmatch(code):
                return code

    for key in ("detected_language", "language"):
        raw = payload.get(key)
        if isinstance(raw, str):
            normalized = raw.strip().lower()
            alias = _WHISPER_LANGUAGE_ALIASES.get(normalized)
            if alias:
                return alias
            if _LANGUAGE_CODE_RE.fullmatch(normalized):
                return normalized

    return "bg" if _CYRILLIC_RE.search(text) else "en"


class _ToolFailure(Exception):
    """Internal subprocess failure; details stay server-side."""


def _validate_content_type(content_type: str | None) -> None:
    normalized = (content_type or "").split(";", 1)[0].strip().lower()
    if not normalized or not (
        normalized.startswith(_ALLOWED_CONTENT_TYPE_PREFIXES)
        or normalized in _ALLOWED_CONTENT_TYPES
    ):
        raise ValidationFailed(
            "Unsupported audio format. Record audio in the browser or upload a WebM, OGG, MP4, or WAV file."
        )


def _preprocessing_filter(settings: Settings) -> str | None:
    """Return the optional, conservative FFmpeg filter chain.

    The default is deliberately no filter: the synthetic benchmark did not
    show a consistent enough recognition gain to justify changing every
    recording. High-pass and afftdn remain opt-in for controlled profiles.
    """
    if settings.voice_preprocessing == "highpass":
        return f"highpass=f={settings.voice_highpass_hz}"
    if settings.voice_preprocessing == "afftdn":
        return (
            "afftdn="
            f"nr={settings.voice_afftdn_noise_reduction:g}:"
            f"nf={settings.voice_afftdn_noise_floor:g}"
        )
    return None


def _prompt_for(settings: Settings, language: str, duration_seconds: float) -> str | None:
    """Language-specific prompt only when the spoken language is explicit.

    Auto-detect has no known language before inference, so it never receives a
    prompt. Short clips skip prompts because the synthetic short-English test
    regressed slightly; long Bulgarian clinical clips improved.
    """
    if not settings.voice_prompt_enabled:
        return None
    if language not in {"en", "bg"}:
        return None
    if duration_seconds < settings.voice_prompt_min_duration_seconds:
        return None
    prompt = settings.voice_prompt_bg if language == "bg" else settings.voice_prompt_en
    return prompt.strip() or None


def _vad_form(settings: Settings) -> dict[str, str]:
    if not settings.voice_vad_enabled:
        return {}
    return {
        "vad": "true",
        "vad_threshold": f"{settings.voice_vad_threshold:g}",
        "vad_min_speech_duration_ms": str(settings.voice_vad_min_speech_ms),
        "vad_min_silence_duration_ms": str(settings.voice_vad_min_silence_ms),
        "vad_speech_pad_ms": str(settings.voice_vad_speech_pad_ms),
        "vad_samples_overlap": f"{settings.voice_vad_samples_overlap:g}",
    }


def _wav_duration_seconds(path: Path) -> float:
    try:
        with wave.open(str(path), "rb") as converted:
            return converted.getnframes() / float(converted.getframerate())
    except (wave.Error, EOFError, ZeroDivisionError):
        return 0.0


async def _run_tool(binary: str, args: list[str], *, timeout: float) -> tuple[int, bytes]:
    """Run a fixed binary with an argument list (no shell) and a hard timeout."""
    try:
        process = await asyncio.create_subprocess_exec(
            binary,
            *args,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        logger.error("voice tool missing", extra={"tool": binary})
        raise DependencyUnavailable(
            "Audio processing is not available on this server."
        ) from None

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=max(1.0, timeout)
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        logger.warning("voice tool timed out", extra={"tool": binary})
        raise ValidationFailed("Audio processing took too long.") from None

    if process.returncode != 0:
        logger.warning(
            "voice tool failed",
            extra={"tool": binary, "returncode": process.returncode},
        )
    return process.returncode, stdout


async def _persist_upload(upload: UploadFile, target: Path, *, max_bytes: int) -> int:
    total = 0
    with target.open("wb") as handle:
        while True:
            chunk = await upload.read(_READ_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValidationFailed("The audio upload exceeds the configured limit.")
            handle.write(chunk)
    if total == 0:
        raise ValidationFailed("The uploaded audio file is empty.")
    target.chmod(0o600)
    return total


def _parse_duration(stdout: bytes) -> float | None:
    """Parse an ffprobe duration value; `N/A` and non-positive values are unknown."""
    try:
        text = stdout.decode("ascii", errors="strict").strip()
    except UnicodeDecodeError:
        return None
    if not text or text.upper() in {"N/A", "NAN"}:
        return None
    first = text.splitlines()[0].strip()
    try:
        duration = float(first)
    except ValueError:
        return None
    if not math.isfinite(duration) or duration <= 0:
        return None
    return duration


def _packet_end_seconds(stdout: bytes) -> float | None:
    """Compute the last packet end time for containers without a duration tag."""
    try:
        text = stdout.decode("ascii", errors="strict")
    except UnicodeDecodeError:
        return None
    end = 0.0
    for line in text.splitlines():
        parts = line.strip().split(",")
        if len(parts) < 2:
            continue
        try:
            pts = float(parts[0])
            duration = float(parts[1]) if parts[1].strip() else 0.0
        except ValueError:
            continue
        if math.isfinite(pts) and math.isfinite(duration) and duration >= 0:
            end = max(end, pts + duration)
    return end if end > 0 else None


async def _probe_duration(path: Path, *, timeout: float) -> float | None:
    """Best-effort duration before conversion.

    Browser `MediaRecorder` WebM output is streamed and frequently omits the
    container/stream duration (`N/A`). That is still valid audio: fall back to
    the last packet timestamp. If no metadata is available, return None and let
    the bounded conversion below determine the duration from decoded frames.
    """
    for entries, extra in (
        ("format=duration", []),
        ("stream=duration", ["-select_streams", "a:0"]),
    ):
        code, stdout = await _run_tool(
            "ffprobe",
            [
                "-v",
                "error",
                *extra,
                "-show_entries",
                entries,
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            timeout=timeout,
        )
        if code != 0:
            raise ValidationFailed("The uploaded file could not be read as audio.")
        duration = _parse_duration(stdout)
        if duration is not None:
            return duration

    code, stdout = await _run_tool(
        "ffprobe",
        [
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "packet=pts_time,duration_time",
            "-of",
            "csv=p=0",
            str(path),
        ],
        timeout=timeout,
    )
    if code != 0:
        raise ValidationFailed("The uploaded file could not be read as audio.")
    return _packet_end_seconds(stdout)


async def _convert_to_pcm_wav(
    source: Path,
    target: Path,
    *,
    timeout: float,
    max_duration: float | None = None,
    filters: str | None = None,
) -> float:
    args = [
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-i",
        str(source),
        "-vn",
    ]
    if filters:
        args.extend(["-af", filters])
    if max_duration is not None:
        # Bound decoding even when the container does not carry a duration.
        # The caller deliberately sets this slightly above the accepted limit
        # so a too-long file is truncated to a detectable over-limit duration.
        args.extend(["-t", f"{max_duration:.3f}"])
    args.extend(
        [
            "-ac",
            str(_WAV_CHANNELS),
            "-ar",
            str(_WAV_SAMPLE_RATE),
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
            str(target),
        ]
    )
    code, _ = await _run_tool("ffmpeg", args, timeout=timeout)
    if code != 0 or not target.is_file():
        raise ValidationFailed("The uploaded audio could not be converted.")
    if target.stat().st_size > _MAX_CONVERTED_BYTES:
        raise ValidationFailed("The converted audio exceeds the size limit.")

    try:
        with wave.open(str(target), "rb") as converted:
            if (
                converted.getnchannels() != _WAV_CHANNELS
                or converted.getframerate() != _WAV_SAMPLE_RATE
                or converted.getsampwidth() != _WAV_SAMPLE_WIDTH
            ):
                raise ValidationFailed("Audio conversion produced an unexpected format.")
            duration = converted.getnframes() / float(_WAV_SAMPLE_RATE)
    except (wave.Error, EOFError):
        raise ValidationFailed("Audio conversion produced an unreadable file.") from None
    if not math.isfinite(duration) or duration <= _MIN_AUDIO_SECONDS:
        raise ValidationFailed("The uploaded audio is too short.")
    return duration


def _retry_after(response: httpx.Response) -> int:
    raw = response.headers.get("retry-after")
    try:
        value = int(raw) if raw is not None else 15
    except ValueError:
        value = 15
    return max(1, min(value, 120))


_identity_token_cache: dict[str, tuple[str, float]] = {}


def _token_ttl_seconds(token: str) -> int:
    """Best-effort expiry read from an unverified JWT payload (cache only)."""
    try:
        payload_b64 = token.split(".")[1]
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        expires = float(payload["exp"])
        return max(30, min(int(expires - time.time() - 60), 900))
    except (IndexError, KeyError, TypeError, ValueError, json.JSONDecodeError):
        return 300


async def _google_identity_token(audience: str) -> str:
    """Fetch a Cloud Run ID token from the metadata server (gcp_iam mode).

    The token is cached in-process. Only the audience (configuration, never
    user input) is sent. Failure is fail-closed as `dependency_unavailable`.
    """
    now = time.monotonic()
    cached = _identity_token_cache.get(audience)
    if cached is not None and cached[1] > now:
        return cached[0]

    url = (
        "http://metadata.google.internal/computeMetadata/v1/"
        "instance/service-accounts/default/identity"
    )
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(
                url,
                params={"audience": audience, "format": "full"},
                headers={"Metadata-Flavor": "Google"},
            )
        response.raise_for_status()
        token = response.text.strip()
    except httpx.HTTPError:
        logger.error("speech identity token unavailable")
        raise DependencyUnavailable(
            "Speech service authentication is unavailable."
        ) from None
    if not token:
        raise DependencyUnavailable("Speech service authentication is unavailable.")
    _identity_token_cache[audience] = (token, now + _token_ttl_seconds(token))
    return token


async def _speech_headers(settings: Settings) -> dict[str, str]:
    if settings.whisper_auth_mode == "bearer":
        token = settings.whisper_bearer_token
        if token is None:  # validated at startup; fail closed anyway
            raise DependencyUnavailable("Speech service authentication is unavailable.")
        return {"Authorization": f"Bearer {token.get_secret_value()}"}
    if settings.whisper_auth_mode == "gcp_iam":
        if not settings.whisper_audience:
            raise DependencyUnavailable("Speech service authentication is unavailable.")
        token = await _google_identity_token(settings.whisper_audience)
        return {"Authorization": f"Bearer {token}"}
    return {}


async def _call_whisper(
    wav_path: Path,
    *,
    language: Literal["en", "bg", "auto"],
    settings: Settings,
    transport: httpx.AsyncBaseTransport | None = None,
) -> WhisperResult:
    duration_seconds = _wav_duration_seconds(wav_path)
    base_url, model_name = _whisper_endpoint(
        settings, language=language, duration_seconds=duration_seconds
    )
    if not base_url:
        raise DependencyUnavailable(
            "Speech recognition is not configured on this server. Type the appointment details instead."
        )
    headers = await _speech_headers(settings)
    form = {
        "language": language,
        # verbose_json carries the language selected/detected by
        # whisper_full; no_language_probabilities avoids the
        # redundant second language-detection pass, which is a
        # measured multi-second cost on this CPU host.
        "response_format": "verbose_json",
        "temperature": "0",
        # The application never uses segment/token timestamps.
        # Disabling them and evaluating one greedy candidate
        # preserves the transcript in the measured BG/EN tests
        # while avoiding unnecessary decode work.
        "best_of": "1",
        "no_timestamps": "true",
        "no_language_probabilities": "true",
        **_vad_form(settings),
    }
    fast_selected = bool(
        settings.whisper_fast_base_url
        and base_url == settings.whisper_fast_base_url
        and base_url != settings.whisper_base_url
    )
    # The fast base model is used only for short English clips where the
    # language is already explicit. The medical prompt measured slower and did
    # not fix its drug-name spelling, so skip it on this path.
    prompt = None if fast_selected else _prompt_for(
        settings, language, duration_seconds
    )
    if prompt:
        form["prompt"] = prompt

    async def send(url: str) -> httpx.Response:
        async with httpx.AsyncClient(
            timeout=max(1.0, float(settings.whisper_timeout_seconds)),
            transport=transport,
        ) as client:
            with wav_path.open("rb") as audio:
                return await client.post(
                    f"{url}/inference",
                    headers=headers,
                    data=form,
                    files={"file": ("audio.wav", audio, "audio/wav")},
                )

    try:
        response = await send(base_url)
    except (httpx.TimeoutException, httpx.HTTPError) as exc:
        if not fast_selected or not settings.whisper_base_url:
            if isinstance(exc, httpx.TimeoutException):
                logger.warning("speech service timed out")
                raise SpeechTimeout(
                    "Speech recognition did not respond in time. Please try again."
                ) from None
            logger.warning("speech service unreachable")
            raise DependencyUnavailable(
                "Speech recognition is temporarily unavailable. Type the appointment details instead."
            ) from None
        logger.warning("fast speech service unavailable; falling back to large")
        fast_selected = False
        base_url = settings.whisper_base_url
        model_name = settings.whisper_model_name
        fallback_prompt = _prompt_for(settings, language, duration_seconds)
        if fallback_prompt:
            form["prompt"] = fallback_prompt
        try:
            response = await send(base_url)
        except httpx.TimeoutException:
            logger.warning("speech service timed out")
            raise SpeechTimeout(
                "Speech recognition did not respond in time. Please try again."
            ) from None
        except httpx.HTTPError:
            logger.warning("speech service unreachable")
            raise DependencyUnavailable(
                "Speech recognition is temporarily unavailable. Type the appointment details instead."
            ) from None

    if (
        fast_selected
        and settings.whisper_base_url
        and response.status_code in {404, 500, 502, 503, 504}
    ):
        logger.warning("fast speech service rejected the request; falling back to large")
        fast_selected = False
        base_url = settings.whisper_base_url or base_url
        model_name = settings.whisper_model_name
        fallback_prompt = _prompt_for(settings, language, duration_seconds)
        if fallback_prompt:
            form["prompt"] = fallback_prompt
        try:
            response = await send(base_url)
        except httpx.TimeoutException:
            logger.warning("speech service timed out")
            raise SpeechTimeout(
                "Speech recognition did not respond in time. Please try again."
            ) from None
        except httpx.HTTPError:
            logger.warning("speech service unreachable")
            raise DependencyUnavailable(
                "Speech recognition is temporarily unavailable. Type the appointment details instead."
            ) from None

    if response.status_code == 429:
        raise RateLimited(
            "Speech recognition is at capacity. Please retry later.",
            retry_after=_retry_after(response),
        )
    if response.status_code >= 400:
        logger.warning(
            "speech service rejected the request",
            extra={"status_code": response.status_code},
        )
        raise DependencyUnavailable(
            "Speech recognition could not process this audio. Please try again or type the details."
        )
    try:
        payload = response.json()
    except ValueError:
        raise DependencyUnavailable(
            "Speech recognition returned an unusable response."
        ) from None
    if not isinstance(payload, dict):
        raise DependencyUnavailable("Speech recognition returned an unusable response.")
    text = payload.get("text")
    if not isinstance(text, str):
        raise DependencyUnavailable("Speech recognition returned an unusable response.")
    cleaned = text.strip()
    if fast_selected and cleaned:
        # The small model frequently drops sentence casing/punctuation. Keep the
        # text untouched otherwise; this is presentation, not a rewrite.
        cleaned = cleaned[0].upper() + cleaned[1:]
        if cleaned[-1] not in ".!?":
            cleaned += "."
    return WhisperResult(
        text=cleaned,
        language=_detected_language(payload, requested=language, text=cleaned),
        model=model_name,
    )


async def _call_whisper_guarded(
    wav_path: Path,
    *,
    language: Literal["en", "bg", "auto"],
    settings: Settings,
    transport: httpx.AsyncBaseTransport | None = None,
    inference_guard: asyncio.Semaphore | None = None,
    guard_timeout: float | None = 0.05,
) -> WhisperResult:
    """Run one whisper request under the process-wide capacity guard.

    Synchronous HTTP requests use a very short acquire timeout so a second
    caller gets a controlled 429 instead of queueing behind minutes of CPU
    work. Async jobs pass ``None`` and wait inside their already-accepted job,
    where no proxy deadline applies.
    """
    if inference_guard is None:
        return await _call_whisper(
            wav_path, language=language, settings=settings, transport=transport
        )
    acquired = False
    try:
        if guard_timeout is None:
            await inference_guard.acquire()
        else:
            await asyncio.wait_for(
                inference_guard.acquire(), timeout=max(0.001, guard_timeout)
            )
        acquired = True
        return await _call_whisper(
            wav_path, language=language, settings=settings, transport=transport
        )
    except asyncio.TimeoutError:
        raise RateLimited(
            "Speech recognition is at capacity. Please retry later.",
            retry_after=2,
        ) from None
    finally:
        if acquired:
            inference_guard.release()


async def _transcribe_saved_file(
    source: Path,
    *,
    content_type: str | None,
    language: Literal["en", "bg", "auto"],
    settings: Settings,
    transport: httpx.AsyncBaseTransport | None = None,
    inference_guard: asyncio.Semaphore | None = None,
    guard_timeout: float | None = 0.05,
) -> TranscriptionResult:
    """Convert one already-saved private upload and transcribe it once."""
    _validate_content_type(content_type)
    converted = source.with_name("audio.wav")
    timeout = float(settings.voice_ffmpeg_timeout_seconds)
    allowed_duration = (
        settings.voice_max_duration_seconds + _MAX_DURATION_TOLERANCE_SECONDS
    )
    correlation_id = f"voice-{uuid.uuid4().hex[:12]}"
    source_bytes = source.stat().st_size
    started = time.perf_counter()
    duration: float | None = None
    probe_ms: float | None = None
    convert_ms: float | None = None
    speech_ms: float | None = None
    detected_language: str | None = None
    model_name = settings.whisper_model_name
    stage = "probe"
    try:
        probe_started = time.perf_counter()
        probed_duration = await _probe_duration(source, timeout=timeout)
        probe_ms = (time.perf_counter() - probe_started) * 1000
        if probed_duration is not None and probed_duration > allowed_duration:
            raise ValidationFailed(
                f"Audio must be no longer than {settings.voice_max_duration_seconds} seconds."
            )

        stage = "convert"
        convert_started = time.perf_counter()
        duration = await _convert_to_pcm_wav(
            source,
            converted,
            timeout=timeout,
            # Leave a margin above the accepted limit so a no-metadata source
            # longer than the limit decodes to a duration we can reject rather
            # than being silently truncated to an apparently valid length.
            max_duration=allowed_duration + 1.0,
            filters=_preprocessing_filter(settings),
        )
        convert_ms = (time.perf_counter() - convert_started) * 1000
        if duration > allowed_duration:
            raise ValidationFailed(
                f"Audio must be no longer than {settings.voice_max_duration_seconds} seconds."
            )

        stage = "speech"
        speech_started = time.perf_counter()
        whisper_result = await _call_whisper_guarded(
            converted,
            language=language,
            settings=settings,
            transport=transport,
            inference_guard=inference_guard,
            guard_timeout=guard_timeout,
        )
        speech_ms = (time.perf_counter() - speech_started) * 1000
        detected_language = whisper_result.language
        model_name = whisper_result.model or settings.whisper_model_name
        if whisper_result.language not in {"en", "bg"}:
            raise ValidationFailed(
                "Speech recognition supports Bulgarian and English only. "
                "Please speak in Bulgarian or English, or choose a language manually."
            )
        result = TranscriptionResult(
            text=whisper_result.text.strip(),
            language=whisper_result.language,
            model=whisper_result.model or settings.whisper_model_name,
            duration_seconds=round(duration, 2),
        )
        stage = "done"
        return result
    finally:
        # Operational timings only: no audio, transcript, or clinical content.
        logger.info(
            "voice pipeline timing",
            extra={
                "correlation_id": correlation_id,
                "model": model_name,
                "language": language,
                "detected_language": detected_language,
                "preprocessing": settings.voice_preprocessing,
                "vad": settings.voice_vad_enabled,
                "prompt_language": (
                    language
                    if duration is not None and _prompt_for(settings, language, duration)
                    else None
                ),
                "audio_bytes": source_bytes,
                "audio_duration_seconds": round(duration, 2) if duration is not None else None,
                "probe_ms": round(probe_ms, 2) if probe_ms is not None else None,
                "convert_ms": round(convert_ms, 2) if convert_ms is not None else None,
                "speech_ms": round(speech_ms, 2) if speech_ms is not None else None,
                "total_ms": round((time.perf_counter() - started) * 1000, 2),
                "stage": stage,
                "outcome": "success" if stage == "done" else "error",
            },
        )


def _safe_job_error(error: Exception) -> dict[str, Any]:
    """Map a worker failure to a short, client-safe job error."""
    if isinstance(error, RateLimited):
        return {
            "code": "rate_limited",
            "message": error.message,
            "retry_after": error.retry_after,
        }
    if isinstance(error, SpeechTimeout):
        return {"code": "timeout", "message": error.message}
    if isinstance(error, DependencyUnavailable):
        return {"code": "dependency_unavailable", "message": error.message}
    if isinstance(error, ValidationFailed):
        return {"code": "validation_error", "message": error.message}
    return {
        "code": "transcription_failed",
        "message": "Speech recognition could not process this audio. Please try again.",
    }


class VoiceJobManager:
    """Single-process, bounded async transcription jobs.

    The current deployment runs one app replica. Audio is kept in a private
    per-job temp directory only while the job runs; the transcript is kept in
    memory for ``voice_job_ttl_seconds`` and never written to a database or
    log. A multi-replica deployment would need a shared job store/queue and a
    shared capacity guard; this in-memory manager is not a scale-out queue.
    """

    def __init__(self, settings: Settings, inference_guard: asyncio.Semaphore):
        self._settings = settings
        self._guard = inference_guard
        self._max_active = max(1, settings.voice_max_concurrent_inferences)
        self._ttl = max(60, settings.voice_job_ttl_seconds)
        self._jobs: dict[str, VoiceJob] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        self._expiry_tasks: dict[str, asyncio.Task] = {}
        self._lock = asyncio.Lock()
        self._closing = False

    async def create_job(
        self,
        *,
        upload: UploadFile,
        language: Literal["en", "bg", "auto"],
        user_id: str,
        actor_user_id: uuid.UUID | None = None,
        request_id: str | None = None,
        ip: str | None = None,
    ) -> VoiceJob:
        _validate_content_type(upload.content_type)
        max_bytes = min(self._settings.voice_max_upload_bytes, 8 * 1024 * 1024)
        async with self._lock:
            active = sum(1 for task in self._tasks.values() if not task.done())
            if active >= self._max_active:
                raise RateLimited(
                    "Speech recognition is at capacity. Please retry later.",
                    retry_after=2,
                )
            job_id = uuid.uuid4().hex
            directory = Path(tempfile.mkdtemp(prefix="voice-job-"))
            directory.chmod(0o700)
            source = directory / "input.bin"
            try:
                await _persist_upload(upload, source, max_bytes=max_bytes)
            except BaseException:
                shutil.rmtree(directory, ignore_errors=True)
                raise
            now = time.monotonic()
            job = VoiceJob(
                id=job_id,
                user_id=user_id,
                language=language,
                content_type=upload.content_type or "application/octet-stream",
                directory=directory,
                source=source,
                created_at=now,
                updated_at=now,
                actor_user_id=actor_user_id,
                request_id=request_id,
                ip=ip,
            )
            self._jobs[job_id] = job
            task = asyncio.create_task(self._run(job), name=f"voice-job-{job_id}")
            job.task = task
            self._tasks[job_id] = task
            return job

    def public_payload(self, job: VoiceJob) -> dict[str, Any]:
        transcript: dict[str, Any] | None = None
        if job.result is not None:
            transcript = {
                "text": job.result.text,
                "language": job.result.language,
                "model": job.result.model,
                "duration_seconds": job.result.duration_seconds,
            }
        return {
            "job_id": job.id,
            "status": job.status,
            "transcript": transcript,
            "error": job.error,
        }

    async def get_job(self, job_id: str, user_id: str) -> VoiceJob | None:
        async with self._lock:
            job = self._jobs.get(job_id)
            if job is None or job.user_id != user_id:
                return None
            if job.expires_at is not None and job.expires_at <= time.monotonic():
                self._jobs.pop(job_id, None)
                return None
            return job

    async def cancel_job(self, job_id: str, user_id: str) -> bool:
        async with self._lock:
            job = self._jobs.get(job_id)
            if job is None or job.user_id != user_id:
                return False
            if job.status in {"queued", "processing"}:
                # Let the worker finish/clean up its private temp directory and
                # release the inference slot; discard its eventual result.
                job.status = "cancelled"
                job.updated_at = time.monotonic()
            self._jobs.pop(job_id, None)
            expiry = self._expiry_tasks.pop(job_id, None)
            if expiry is not None and not expiry.done():
                expiry.cancel()
            return True

    async def _run(self, job: VoiceJob) -> None:
        if job.status == "cancelled":
            shutil.rmtree(job.directory, ignore_errors=True)
            self._tasks.pop(job.id, None)
            return
        job.status = "processing"
        job.updated_at = time.monotonic()
        try:
            result = await _transcribe_saved_file(
                job.source,
                content_type=job.content_type,
                language=job.language,
                settings=self._settings,
                inference_guard=self._guard,
                guard_timeout=None,
            )
            if job.status != "cancelled":
                job.result = result
                if job.actor_user_id is not None:
                    await record_audit_event(
                        actor_user_id=job.actor_user_id,
                        action="voice.transcription",
                        resource_type="voice_transcription",
                        resource_id=None,
                        outcome="success",
                        request_id=job.request_id,
                        ip=job.ip,
                    )
                if job.status != "cancelled":
                    job.status = "completed"
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - mapped to a safe client error
            if job.status != "cancelled":
                job.error = _safe_job_error(error)
                job.status = "failed"
            if not isinstance(error, (RateLimited, SpeechTimeout, DependencyUnavailable, ValidationFailed)):
                logger.warning("voice job failed", extra={"job_id": job.id})
        finally:
            job.updated_at = time.monotonic()
            shutil.rmtree(job.directory, ignore_errors=True)
            self._tasks.pop(job.id, None)
            if job.status in {"completed", "failed"} and job.id in self._jobs:
                job.expires_at = time.monotonic() + self._ttl
                self._schedule_expiry(job.id)

    def _schedule_expiry(self, job_id: str) -> None:
        if self._closing:
            return
        async def expire() -> None:
            try:
                await asyncio.sleep(self._ttl)
            except asyncio.CancelledError:
                return
            async with self._lock:
                self._jobs.pop(job_id, None)
                self._expiry_tasks.pop(job_id, None)
        try:
            self._expiry_tasks[job_id] = asyncio.create_task(
                expire(), name=f"voice-job-expiry-{job_id}"
            )
        except RuntimeError:
            # Event loop is closing; shutdown will clear the in-memory entry.
            return

    async def shutdown(self) -> None:
        self._closing = True
        expiry = list(self._expiry_tasks.values())
        for task in expiry:
            task.cancel()
        if expiry:
            await asyncio.gather(*expiry, return_exceptions=True)
        self._expiry_tasks.clear()
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        for job in list(self._jobs.values()):
            shutil.rmtree(job.directory, ignore_errors=True)
        self._jobs.clear()


async def transcribe_upload(
    *,
    upload: UploadFile,
    language: Literal["en", "bg", "auto"],
    settings: Settings,
    transport: httpx.AsyncBaseTransport | None = None,
    inference_guard: asyncio.Semaphore | None = None,
) -> TranscriptionResult:
    """Convert one uploaded recording and return its transcript.

    The synchronous route uses ``inference_guard`` with a short acquire
    timeout; asynchronous jobs reuse the same guard through
    ``_transcribe_saved_file``.
    """
    _validate_content_type(upload.content_type)
    max_bytes = min(settings.voice_max_upload_bytes, 8 * 1024 * 1024)

    with tempfile.TemporaryDirectory(prefix="voice-") as temp_dir:
        directory = Path(temp_dir)
        directory.chmod(0o700)
        source = directory / "input.bin"
        await _persist_upload(upload, source, max_bytes=max_bytes)
        return await _transcribe_saved_file(
            source,
            content_type=upload.content_type,
            language=language,
            settings=settings,
            transport=transport,
            inference_guard=inference_guard,
            guard_timeout=0.05,
        )
