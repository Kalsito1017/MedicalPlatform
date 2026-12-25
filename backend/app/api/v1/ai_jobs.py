"""Background AI request endpoints (durable status + owner-scoped notifications).

The synchronous `/ai/ask` route remains for API compatibility. Browser clients
use this job workflow so navigation and page reloads do not lose the request.
Processing itself stays in-process; see app.services.ai_jobs for the restart
semantics.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse

from app.api.deps import DbSession, Pagination, RequestId, reject_unknown_query
from app.api.idempotency import (
    ENDPOINT_AI_JOB_CREATE,
    IdempotencyContext,
    IdempotencyKey,
)
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.authorization.policy import Principal, require_permission
from app.errors import (
    DependencyUnavailable,
    NotFound,
    RateLimited,
    Unauthenticated,
    ValidationFailed,
)
from app.llm.limiter import ai_rate_limiter
from app.llm.provider import NullProvider, build_provider
from app.logs.service import record_operational_event
from app.models.ai import AiJob
from app.schemas.ai import (
    AiJobCreate,
    AiJobDetailOut,
    AiJobErrorOut,
    AiJobOut,
    Citation,
)
from app.schemas.common import Page
from app.services import ai_jobs, ai_threads
from app.services.access import check_patient_access

router = APIRouter(tags=["ai"])


def _owner(principal: Principal) -> uuid.UUID:
    user_id = principal.user_uuid
    if user_id is None:
        raise Unauthenticated()
    return user_id


def _job_out(job: AiJob) -> AiJobOut:
    return AiJobOut(
        id=job.id,
        kind=ai_jobs.job_kind(job),
        status=job.status,
        patient_id=job.patient_id,
        thread_id=job.thread_id,
        question=job.question,
        source=job.source,
        created_at=job.created_at,
        started_at=job.started_at,
        completed_at=job.completed_at,
        acknowledged=job.acknowledged_at is not None,
        answer_available=bool(job.answer) and job.status == "completed",
        error=(
            AiJobErrorOut(code=job.error_code, message=job.error_message)
            if job.error_code and job.error_message
            else None
        ),
    )


def _job_detail(job: AiJob) -> AiJobDetailOut:
    base = _job_out(job)
    citations: list[Citation] = []
    if job.answer:
        from app.services.ai_history import decode_list

        for entry in decode_list(job.citations):
            try:
                citations.append(Citation.model_validate(entry))
            except Exception:  # noqa: BLE001 - malformed stored provenance is ignored
                continue
        tools = [str(tool) for tool in decode_list(job.used_tools)]
    else:
        tools = []
    return AiJobDetailOut(
        **base.model_dump(),
        answer=job.answer,
        used_tools=tools,
        citations=citations,
        model=job.model,
    )


async def _audit_denied(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
    patient_id: uuid.UUID | None,
) -> None:
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.ask",
        resource_type="patient" if patient_id is not None else "ai_lookup",
        resource_id=str(patient_id) if patient_id is not None else None,
        outcome="denied",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()


@router.post("/ai/jobs", response_model=AiJobOut, status_code=202)
async def create_ai_job(
    request: Request,
    response: Response,
    body: AiJobCreate,
    db: DbSession,
    request_id: RequestId,
    idem_key: IdempotencyKey,
    principal: Principal = Depends(require_permission("patient:read")),
) -> AiJobOut | JSONResponse:
    """Accept an AI request and return its durable job id without waiting for the LLM."""
    settings = request.app.state.settings
    manager = request.app.state.ai_jobs
    user_id = _owner(principal)

    idem = IdempotencyContext.build(
        key=idem_key,
        user_id=user_id,
        endpoint=ENDPOINT_AI_JOB_CREATE,
        payload=body.model_dump(mode="json"),
    )
    if idem is not None:
        replay = await idem.lookup(db)
        if replay is not None:
            return replay.response()

    if body.patient_id is not None:
        allowed = await check_patient_access(principal, body.patient_id, db=db)
        if not allowed:
            await _audit_denied(
                db,
                request=request,
                request_id=request_id,
                principal=principal,
                patient_id=body.patient_id,
            )
            raise NotFound()

    thread = None
    if body.thread_id is not None:
        thread = await ai_threads.get_thread(
            db, user_id=user_id, thread_id=body.thread_id
        )
        if thread is None:
            raise NotFound()
        if thread.patient_id != body.patient_id:
            raise ValidationFailed(
                "This conversation belongs to a different patient context. Start a new chat."
            )
        if thread.patient_id is not None:
            allowed = await check_patient_access(principal, thread.patient_id, db=db)
            if not allowed:
                await _audit_denied(
                    db,
                    request=request,
                    request_id=request_id,
                    principal=principal,
                    patient_id=thread.patient_id,
                )
                raise NotFound()
    elif body.patient_id is None:
        # General lookups always have a conversation to return to. Create it
        # in the same transaction as the job; the client receives its id.
        thread = await ai_threads.create_thread(
            db,
            user_id=user_id,
            patient_id=None,
            title=ai_threads.title_for_question(body.question),
        )

    rate_key = principal.user_id or client_ip(request) or "unknown"
    retry_after = ai_rate_limiter.retry_after_seconds(rate_key)
    if retry_after is not None:
        await _audit_denied(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            patient_id=body.patient_id,
        )
        raise RateLimited(retry_after=retry_after)
    ai_rate_limiter.record(rate_key)

    provider = build_provider(settings)
    if isinstance(provider, NullProvider):
        raise DependencyUnavailable(
            "The AI assistant is disabled on this server (LLM_ENABLED=false or no LLM_API_KEY)."
        )

    job = await ai_jobs.create_job(
        db,
        user_id=user_id,
        question=body.question,
        patient_id=body.patient_id,
        thread_id=thread.id if thread is not None else None,
        source=body.source,
        request_id=request_id,
        ip=client_ip(request),
    )
    payload = _job_out(job)
    if idem is not None:
        replay = await idem.record(
            db, status_code=202, body=payload.model_dump(mode="json")
        )
        if replay is not None:
            await db.rollback()
            return replay.response()

    await db.commit()
    if job.thread_id is not None:
        response.headers["X-AI-Thread-Id"] = str(job.thread_id)
    try:
        await manager.enqueue(job.id)
    except Exception:  # noqa: BLE001 - never leave an accepted job silently queued
        await ai_jobs.fail_job(
            db,
            job_id=job.id,
            code="enqueue_failed",
            message="The AI request could not be started. Please try again.",
        )
        await db.commit()
    await record_operational_event(
        event_type="ai.request.started",
        actor_id=user_id,
        request_id=request_id,
        resource_type="patient" if body.patient_id is not None else "ai_lookup",
        resource_id=str(body.patient_id) if body.patient_id is not None else None,
        outcome="info",
        metadata={
            "mode": "patient" if body.patient_id is not None else "general",
            "background": True,
        },
    )
    return payload


@router.get("/ai/jobs", response_model=Page[AiJobOut])
async def list_ai_jobs(
    db: DbSession,
    pagination: Pagination,
    _unknown: None = Depends(reject_unknown_query("limit", "offset")),
    principal: Principal = Depends(require_permission("patient:read")),
) -> Page[AiJobOut]:
    """Active jobs plus completed/failed jobs not yet acknowledged by the owner."""
    user_id = _owner(principal)
    rows, total = await ai_jobs.list_jobs(
        db,
        user_id=user_id,
        limit=pagination.limit,
        offset=pagination.offset,
    )
    return Page[AiJobOut](
        items=[_job_out(job) for job in rows],
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


@router.get("/ai/jobs/{job_id}", response_model=AiJobDetailOut)
async def get_ai_job(
    job_id: uuid.UUID,
    db: DbSession,
    principal: Principal = Depends(require_permission("patient:read")),
) -> AiJobDetailOut:
    user_id = _owner(principal)
    job = await ai_jobs.get_job(db, user_id=user_id, job_id=job_id)
    if job is None:
        raise NotFound()
    if job.patient_id is not None:
        allowed = await check_patient_access(principal, job.patient_id, db=db)
        if not allowed:
            raise NotFound()
    return _job_detail(job)


@router.post("/ai/jobs/{job_id}/cancel", response_model=AiJobOut)
async def cancel_ai_job(
    job_id: uuid.UUID,
    request: Request,
    db: DbSession,
    principal: Principal = Depends(require_permission("patient:read")),
) -> AiJobOut:
    """Stop an owned queued/running AI job; terminal jobs return unchanged."""
    user_id = _owner(principal)
    job = await ai_jobs.get_job(db, user_id=user_id, job_id=job_id)
    if job is None:
        raise NotFound()
    if job.patient_id is not None:
        allowed = await check_patient_access(principal, job.patient_id, db=db)
        if not allowed:
            raise NotFound()
    job = await ai_jobs.cancel_job(db, user_id=user_id, job_id=job_id)
    if job is None:
        raise NotFound()
    cancelled = job.status == "failed" and job.error_code == "cancelled"
    await db.commit()
    if cancelled:
        await request.app.state.ai_jobs.cancel(job_id)
    return _job_out(job)


@router.post("/ai/jobs/{job_id}/ack", status_code=204)
async def acknowledge_ai_job(
    job_id: uuid.UUID,
    db: DbSession,
    principal: Principal = Depends(require_permission("patient:read")),
) -> Response:
    user_id = _owner(principal)
    if not await ai_jobs.acknowledge_job(db, user_id=user_id, job_id=job_id):
        raise NotFound()
    await db.commit()
    return Response(status_code=204)
