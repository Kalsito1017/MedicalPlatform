"""Authenticated voice transcription for appointment scheduling.

`POST /api/v1/voice/transcriptions` accepts one bounded audio recording plus a
language (`en`, `bg`, or `auto`) and returns editable text. With `auto` the
whisper.cpp model detects Bulgarian or English from the audio; the response
reports the detected language. The browser records with MediaRecorder; the
server converts with FFmpeg and calls the private whisper.cpp service. Audio
and transcripts are never logged, audited, or persisted. The final appointment
is only created after an explicit doctor confirmation through the normal
appointment API.
"""
from __future__ import annotations

import time

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile

from app.api.deps import DbSession, RequestId
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.authorization.policy import Principal, require_permission
from app.errors import DependencyUnavailable, NotFound, RateLimited, ValidationFailed
from app.logs.service import record_operational_event
from app.schemas.voice import (
    TranscriptionOut,
    VoiceJobCreatedOut,
    VoiceJobStatusOut,
    VoiceLanguageRequest,
)
from app.services.voice import SpeechTimeout, transcribe_upload, voice_rate_limiter

router = APIRouter(tags=["voice"])


async def _audit_transcription(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
) -> None:
    """Metadata-only audit for a successful transcription (no audio/transcript)."""
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="voice.transcription",
        resource_type="voice_transcription",
        resource_id=None,
        outcome="success",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()


@router.post("/voice/transcriptions", response_model=TranscriptionOut)
async def create_transcription(
    request: Request,
    request_id: RequestId,
    db: DbSession,
    file: UploadFile = File(...),
    language: VoiceLanguageRequest = Form(...),
    principal: Principal = Depends(require_permission("appointment:write")),
) -> TranscriptionOut:
    settings = request.app.state.settings
    rate_key = principal.user_id or client_ip(request) or "unknown"
    retry_after = voice_rate_limiter.retry_after_seconds(rate_key)
    if retry_after is not None:
        await record_operational_event(
            event_type="voice.transcription.rate_limited",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="warning",
            metadata={"reason": "rate_limit", "language": language},
        )
        raise RateLimited(
            "Too many transcription requests. Please retry later.",
            retry_after=retry_after,
        )
    voice_rate_limiter.record(rate_key)
    started = time.perf_counter()
    await record_operational_event(
        event_type="voice.transcription.started",
        actor_id=principal.user_uuid,
        request_id=request_id,
        outcome="info",
        metadata={"language": language, "provider": "whisper"},
    )
    try:
        result = await transcribe_upload(
            upload=file,
            language=language,
            settings=settings,
            inference_guard=request.app.state.voice_inference_semaphore,
        )
    except SpeechTimeout:
        await record_operational_event(
            event_type="voice.transcription.timeout",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="error",
            metadata={
                "language": language,
                "duration_ms": round((time.perf_counter() - started) * 1000),
                "error_code": "timeout",
                "provider": "whisper",
            },
        )
        raise
    except RateLimited:
        await record_operational_event(
            event_type="voice.transcription.busy",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="warning",
            metadata={"reason": "capacity", "language": language, "mode": "sync"},
        )
        raise
    except DependencyUnavailable:
        await record_operational_event(
            event_type="voice.transcription.unavailable",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="error",
            metadata={
                "language": language,
                "duration_ms": round((time.perf_counter() - started) * 1000),
                "error_code": "dependency_unavailable",
                "provider": "whisper",
            },
        )
        raise
    except ValidationFailed:
        await record_operational_event(
            event_type="voice.transcription.validation_failed",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="warning",
            metadata={
                "language": language,
                "duration_ms": round((time.perf_counter() - started) * 1000),
                "error_code": "validation_error",
                "provider": "whisper",
            },
        )
        raise
    except Exception:
        await record_operational_event(
            event_type="voice.transcription.failed",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="error",
            metadata={
                "language": language,
                "duration_ms": round((time.perf_counter() - started) * 1000),
                "error_code": "internal_error",
                "provider": "whisper",
            },
        )
        raise
    await record_operational_event(
        event_type="voice.transcription.completed",
        actor_id=principal.user_uuid,
        request_id=request_id,
        outcome="success",
        metadata={
            "language": result.language,
            "duration_ms": round((time.perf_counter() - started) * 1000),
            "audio_duration_seconds": result.duration_seconds,
            "model": result.model,
            "provider": "whisper",
        },
    )
    await _audit_transcription(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
    )
    return TranscriptionOut(
        text=result.text,
        language=result.language,
        model=result.model,
        duration_seconds=result.duration_seconds,
    )

@router.post(
    "/voice/transcriptions/jobs",
    response_model=VoiceJobCreatedOut,
    status_code=202,
)
async def create_transcription_job(
    request: Request,
    request_id: RequestId,
    file: UploadFile = File(...),
    language: VoiceLanguageRequest = Form(...),
    principal: Principal = Depends(require_permission("appointment:write")),
) -> VoiceJobCreatedOut:
    """Accept a bounded recording and process it outside the HTTP deadline.

    The upload is validated and copied to a private per-job temp directory;
    the worker performs FFprobe/FFmpeg/whisper independently. The browser polls
    the authenticated status route and can cancel the job. Audio and transcripts
    are never logged or persisted to the database.
    """
    rate_key = principal.user_id or client_ip(request) or "unknown"
    retry_after = voice_rate_limiter.retry_after_seconds(rate_key)
    if retry_after is not None:
        await record_operational_event(
            event_type="voice.transcription.rate_limited",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="warning",
            metadata={"reason": "rate_limit", "language": language, "mode": "async"},
        )
        raise RateLimited(
            "Too many transcription requests. Please retry later.",
            retry_after=retry_after,
        )
    voice_rate_limiter.record(rate_key)
    user_id = str(principal.user_uuid or principal.user_id or "unknown")
    try:
        job = await request.app.state.voice_jobs.create_job(
            upload=file,
            language=language,
            user_id=user_id,
            actor_user_id=principal.user_uuid,
            request_id=request_id,
            ip=client_ip(request),
        )
    except RateLimited:
        await record_operational_event(
            event_type="voice.transcription.busy",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="warning",
            metadata={"reason": "capacity", "language": language, "mode": "async"},
        )
        raise
    await record_operational_event(
        event_type="voice.transcription.job_created",
        actor_id=principal.user_uuid,
        request_id=request_id,
        outcome="info",
        metadata={"language": language, "provider": "whisper", "mode": "async"},
    )
    return VoiceJobCreatedOut(
        job_id=job.id,
        status="queued",
        poll_after_ms=250,
    )


@router.get(
    "/voice/transcriptions/jobs/{job_id}",
    response_model=VoiceJobStatusOut,
)
async def get_transcription_job(
    job_id: str,
    request: Request,
    principal: Principal = Depends(require_permission("appointment:write")),
) -> VoiceJobStatusOut:
    """Return one owned job's status; foreign/unknown ids are concealed as 404."""
    user_id = str(principal.user_uuid or principal.user_id or "unknown")
    job = await request.app.state.voice_jobs.get_job(job_id, user_id)
    if job is None:
        raise NotFound("The requested transcription job was not found.")
    return VoiceJobStatusOut(**request.app.state.voice_jobs.public_payload(job))


@router.delete(
    "/voice/transcriptions/jobs/{job_id}",
    status_code=204,
)
async def cancel_transcription_job(
    job_id: str,
    request: Request,
    principal: Principal = Depends(require_permission("appointment:write")),
) -> Response:
    """Best-effort cancellation; the worker still cleans up its temp audio."""
    user_id = str(principal.user_uuid or principal.user_id or "unknown")
    cancelled = await request.app.state.voice_jobs.cancel_job(job_id, user_id)
    if not cancelled:
        raise NotFound("The requested transcription job was not found.")
    return Response(status_code=204)
