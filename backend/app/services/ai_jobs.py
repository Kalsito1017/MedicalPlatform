"""Durable background AI request envelopes and their in-process runner.

The job row is the source of truth for status and notification recovery. The
actual answer is still written to the existing `ai_thread` messages or the
legacy per-exchange history *before* the job becomes completed.

Execution is deliberately in-process (one application process, no Celery/Redis).
It is not durable across a restart: startup recovery marks queued/running rows
failed with an explicit `interrupted` error. This is documented in
docs/API.md and docs/ARCHITECTURE.md.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timezone
from typing import Literal

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit.logger import write_audit_event
from app.authorization.policy import Principal, principal_has_permission
from app.db.base import get_session_factory
from app.llm.guardrails import GUARDRAIL_BLOCK_MESSAGE, GuardrailBlocked
from app.llm.loop import ToolLoopAbort, run_assistant
from app.llm.provider import (
    LLMRateLimited,
    LLMRejected,
    LLMTimeout,
    LLMUnavailable,
    build_provider,
)
from app.logs.service import record_operational_event
from app.mcp.context import ToolContext
from app.mcp.server import mcp_server
from app.models.admin import Role, StaffUser, UserRole
from app.models.ai import AiJob
from app.services import ai_history, ai_threads
from app.services.access import check_patient_access
from app.services.ai_citations import enrich_citations
from app.services.role_policy import effective_permissions_for_roles

logger = logging.getLogger(__name__)

ACTIVE_STATUSES = ("queued", "running")
TERMINAL_STATUSES = ("completed", "failed")

INTERRUPTED_MESSAGE = (
    "The application restarted before this AI request finished. Please ask again."
)
SHUTDOWN_MESSAGE = (
    "The application stopped before this AI request finished. Please ask again."
)
CANCELLED_MESSAGE = "The AI request was cancelled."
GENERIC_MESSAGE = "The AI request failed. Please try again."


def _now() -> datetime:
    return datetime.now(timezone.utc)


def job_kind(job: AiJob) -> Literal["assistant", "patient"]:
    return "patient" if job.patient_id is not None else "assistant"


def job_resource(job: AiJob) -> tuple[str, str | None]:
    if job.patient_id is not None:
        return "patient", str(job.patient_id)
    return "ai_lookup", None


async def create_job(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    question: str,
    patient_id: uuid.UUID | None,
    thread_id: uuid.UUID | None,
    source: Literal["typed", "voice"],
    request_id: str | None,
    ip: str | None,
) -> AiJob:
    now = _now()
    row = AiJob(
        user_id=user_id,
        patient_id=patient_id,
        thread_id=thread_id,
        question=question,
        source=source,
        status="queued",
        request_id=request_id,
        ip=ip,
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    await db.flush()
    return row


async def get_job(
    db: AsyncSession, *, user_id: uuid.UUID, job_id: uuid.UUID
) -> AiJob | None:
    return await db.scalar(
        select(AiJob).where(AiJob.id == job_id, AiJob.user_id == user_id)
    )


async def _locked_job(db: AsyncSession, job_id: uuid.UUID) -> AiJob | None:
    """Load one job row under a row lock with fresh column values.

    Cancellation and worker completion race on the same row. Both paths must
    see the latest committed status so a stop request cannot be overwritten by
    a late answer (and a completed answer is not relabelled as cancelled).
    """
    return await db.scalar(
        select(AiJob)
        .where(AiJob.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def cancel_job(
    db: AsyncSession, *, user_id: uuid.UUID, job_id: uuid.UUID
) -> AiJob | None:
    """Owner-scoped stop: mark an active job failed/cancelled.

    Terminal jobs are returned unchanged so a fast completion race stays
    honest; another user's job is concealed as ``None``.
    """
    row = await db.scalar(
        select(AiJob)
        .where(AiJob.id == job_id, AiJob.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        return None
    if row.status in TERMINAL_STATUSES:
        return row
    await fail_job(
        db,
        job_id=job_id,
        code="cancelled",
        message=CANCELLED_MESSAGE,
        outcome="error",
    )
    return row


async def list_jobs(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    limit: int,
    offset: int,
) -> tuple[list[AiJob], int]:
    """Active jobs plus terminal jobs not yet acknowledged by this owner."""
    visible = or_(
        AiJob.status.in_(ACTIVE_STATUSES),
        and_(
            AiJob.status.in_(TERMINAL_STATUSES),
            AiJob.acknowledged_at.is_(None),
        ),
    )
    filters = [AiJob.user_id == user_id, visible]
    total = (await db.scalar(select(func.count()).select_from(AiJob).where(*filters))) or 0
    rows = (
        await db.execute(
            select(AiJob)
            .where(*filters)
            .order_by(AiJob.created_at.desc(), AiJob.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()
    return list(rows), int(total)


async def list_recent_jobs(
    db: AsyncSession, *, user_id: uuid.UUID, limit: int = 8
) -> list[AiJob]:
    """Recent owner jobs for the My Day read model (including acknowledged)."""
    rows = (
        await db.execute(
            select(AiJob)
            .where(AiJob.user_id == user_id)
            .order_by(AiJob.created_at.desc(), AiJob.id.desc())
            .limit(max(1, min(limit, 50)))
        )
    ).scalars().all()
    return list(rows)


async def job_activity_counts(
    db: AsyncSession, *, user_id: uuid.UUID
) -> tuple[int, int, int]:
    """All-time owner counts for the My Day AI KPI.

    Returns ``(active, completed_unacknowledged, failed_unacknowledged)`` over
    every job owned by the caller, not only the bounded recent-items window.
    """
    row = (
        await db.execute(
            select(
                func.count().filter(AiJob.status.in_(ACTIVE_STATUSES)),
                func.count().filter(
                    and_(
                        AiJob.status == "completed",
                        AiJob.acknowledged_at.is_(None),
                    )
                ),
                func.count().filter(
                    and_(
                        AiJob.status == "failed",
                        AiJob.acknowledged_at.is_(None),
                    )
                ),
            ).where(AiJob.user_id == user_id)
        )
    ).one()
    return (int(row[0] or 0), int(row[1] or 0), int(row[2] or 0))


async def acknowledge_job(
    db: AsyncSession, *, user_id: uuid.UUID, job_id: uuid.UUID
) -> bool:
    row = await get_job(db, user_id=user_id, job_id=job_id)
    if row is None:
        return False
    if row.acknowledged_at is None:
        row.acknowledged_at = _now()
        await db.flush()
    return True


async def mark_interrupted(db: AsyncSession) -> int:
    now = _now()
    result = await db.execute(
        update(AiJob)
        .where(AiJob.status.in_(ACTIVE_STATUSES))
        .values(
            status="failed",
            error_code="interrupted",
            error_message=INTERRUPTED_MESSAGE,
            completed_at=now,
            updated_at=now,
        )
    )
    return int(result.rowcount or 0)


async def mark_active_failed(
    db: AsyncSession, *, code: str, message: str
) -> int:
    now = _now()
    result = await db.execute(
        update(AiJob)
        .where(AiJob.status.in_(ACTIVE_STATUSES))
        .values(
            status="failed",
            error_code=code,
            error_message=message,
            completed_at=now,
            updated_at=now,
        )
    )
    return int(result.rowcount or 0)


async def load_principal(
    db: AsyncSession, *, user_id: uuid.UUID
) -> Principal | None:
    """Load the current active user + roles for a background re-authorization."""
    role_keys = func.array_agg(Role.key).label("role_keys")
    row = (
        await db.execute(
            select(StaffUser, role_keys)
            .outerjoin(UserRole, UserRole.user_id == StaffUser.id)
            .outerjoin(Role, Role.id == UserRole.role_id)
            .where(
                StaffUser.id == user_id,
                StaffUser.is_active.is_(True),
                StaffUser.not_deleted(),
            )
            .group_by(StaffUser.id)
        )
    ).first()
    if row is None:
        return None
    user, roles = row
    clean_roles = tuple(sorted({str(role) for role in (roles or []) if role}))
    return Principal(
        user_id=str(user.id),
        roles=clean_roles,
        is_active=True,
        email=user.email,
        permissions=await effective_permissions_for_roles(db, clean_roles),
    )


async def claim_job(db: AsyncSession, *, job_id: uuid.UUID) -> AiJob | None:
    row = (
        await db.execute(select(AiJob).where(AiJob.id == job_id).with_for_update())
    ).scalar_one_or_none()
    if row is None or row.status != "queued":
        return None
    row.status = "running"
    row.started_at = _now()
    row.updated_at = _now()
    await db.flush()
    return row


async def _audit_job(
    db: AsyncSession,
    *,
    job: AiJob,
    outcome: str,
) -> None:
    resource_type, resource_id = job_resource(job)
    await write_audit_event(
        db,
        actor_user_id=job.user_id,
        action="ai.ask",
        resource_type=resource_type,
        resource_id=resource_id,
        outcome=outcome,
        request_id=job.request_id,
        ip=job.ip,
    )


def _error_for(exc: BaseException) -> tuple[str, str]:
    if isinstance(exc, GuardrailBlocked):
        return "guardrail_blocked", GUARDRAIL_BLOCK_MESSAGE
    if isinstance(exc, LLMRateLimited):
        return "rate_limited", exc.message
    if isinstance(exc, LLMTimeout):
        return "timeout", exc.message
    if isinstance(exc, LLMUnavailable):
        return "dependency_unavailable", exc.message
    if isinstance(exc, LLMRejected):
        return "rejected", exc.message
    if isinstance(exc, ToolLoopAbort):
        return "processing_limit", exc.message
    return "failed", GENERIC_MESSAGE


async def fail_job(
    db: AsyncSession,
    *,
    job_id: uuid.UUID,
    code: str,
    message: str,
    outcome: str = "error",
) -> None:
    job = await _locked_job(db, job_id)
    if job is None or job.status in TERMINAL_STATUSES:
        return
    now = _now()
    job.status = "failed"
    job.error_code = code[:64]
    job.error_message = message
    job.completed_at = now
    job.updated_at = now
    await _audit_job(db, job=job, outcome=outcome)
    await db.flush()
    await record_operational_event(
        event_type="ai.request.failed",
        actor_id=job.user_id,
        request_id=job.request_id,
        resource_type=job_resource(job)[0],
        resource_id=job_resource(job)[1],
        outcome="error",
        metadata={
            "mode": "patient" if job.patient_id is not None else "general",
            "error_code": code[:64],
            "background": True,
        },
    )


async def complete_job(
    db: AsyncSession,
    *,
    job_id: uuid.UUID,
    outcome,
    citations: list[dict[str, str | None]],
) -> None:
    job = await _locked_job(db, job_id)
    if job is None or job.status in TERMINAL_STATUSES:
        return
    conversation = None
    if job.user_id is not None:
        conversation = await ai_history.save_conversation(
            db,
            user_id=job.user_id,
            patient_id=job.patient_id,
            question=job.question,
            answer=outcome.answer,
            used_tools=outcome.used_tools,
            citations=citations,
            model=outcome.model,
        )
        if job.thread_id is not None:
            await ai_threads.append_exchange(
                db,
                user_id=job.user_id,
                thread_id=job.thread_id,
                question=job.question,
                answer=outcome.answer,
                used_tools=outcome.used_tools,
                citations=citations,
                model=outcome.model,
                source=job.source,
            )
    now = _now()
    job.status = "completed"
    job.answer = outcome.answer
    job.used_tools = ai_history.encode_list(outcome.used_tools)
    job.citations = ai_history.encode_list(citations)
    job.model = outcome.model
    job.conversation_id = conversation.id if conversation is not None else None
    job.error_code = None
    job.error_message = None
    job.completed_at = now
    job.updated_at = now
    await _audit_job(db, job=job, outcome="success")
    await db.flush()
    await record_operational_event(
        event_type="ai.request.completed",
        actor_id=job.user_id,
        request_id=job.request_id,
        resource_type=job_resource(job)[0],
        resource_id=job_resource(job)[1],
        outcome="success",
        metadata={
            "mode": "patient" if job.patient_id is not None else "general",
            "model": outcome.model,
            "tool_calls": len(outcome.used_tools or []),
            "background": True,
        },
    )


class AiJobManager:
    """Run accepted jobs in-process with a bounded concurrency slot."""

    def __init__(self, settings, *, max_concurrent: int = 2) -> None:
        self._settings = settings
        self._semaphore = asyncio.Semaphore(max(1, int(max_concurrent)))
        self._tasks: dict[uuid.UUID, asyncio.Task] = {}

    async def recover_interrupted(self) -> int:
        async with get_session_factory()() as db:
            count = await mark_interrupted(db)
            await db.commit()
        return count

    async def enqueue(self, job_id: uuid.UUID) -> None:
        task = asyncio.create_task(self._run(job_id), name=f"ai-job-{job_id}")
        self._tasks[job_id] = task
        task.add_done_callback(lambda finished, key=job_id: self._forget(key, finished))

    def _forget(self, job_id: uuid.UUID, task: asyncio.Task) -> None:
        if self._tasks.get(job_id) is task:
            self._tasks.pop(job_id, None)

    async def cancel(self, job_id: uuid.UUID) -> bool:
        """Best-effort task cancellation for one tracked in-process job."""
        task = self._tasks.get(job_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        async with get_session_factory()() as db:
            await mark_active_failed(db, code="shutdown", message=SHUTDOWN_MESSAGE)
            await db.commit()

    async def wait_for_idle(self, timeout: float = 10.0) -> None:
        tasks = list(self._tasks.values())
        if not tasks:
            return
        await asyncio.wait_for(
            asyncio.gather(*tasks, return_exceptions=True), timeout=timeout
        )

    async def _run(self, job_id: uuid.UUID) -> None:
        async with self._semaphore:
            async with get_session_factory()() as db:
                job = await claim_job(db, job_id=job_id)
                if job is None:
                    return
                await db.commit()

            try:
                async with get_session_factory()() as db:
                    job = await db.get(AiJob, job_id)
                    if job is None:
                        return
                    principal = await load_principal(db, user_id=job.user_id)
                    if principal is None or not principal_has_permission(
                        principal, "patient:read"
                    ):
                        await fail_job(
                            db,
                            job_id=job_id,
                            code="owner_unavailable",
                            message="This AI request is no longer available for this account.",
                            outcome="denied",
                        )
                        await db.commit()
                        return
                    if job.patient_id is not None:
                        allowed = await check_patient_access(
                            principal, job.patient_id, db=db
                        )
                        if not allowed:
                            await fail_job(
                                db,
                                job_id=job_id,
                                code="patient_unavailable",
                                message="This patient record is no longer available for this account.",
                                outcome="denied",
                            )
                            await db.commit()
                            return
                    thread = None
                    if job.thread_id is not None:
                        thread = await ai_threads.get_thread(
                            db, user_id=job.user_id, thread_id=job.thread_id
                        )
                        if thread is None:
                            await fail_job(
                                db,
                                job_id=job_id,
                                code="thread_unavailable",
                                message="This conversation is no longer available.",
                            )
                            await db.commit()
                            return
                        history = await ai_threads.history_for_llm(
                            db, user_id=job.user_id, thread_id=job.thread_id
                        )
                    else:
                        history = []
                    provider = build_provider(self._settings)
                    tool_context = ToolContext(
                        principal=principal,
                        db=db,
                        request_id=job.request_id,
                        ip=job.ip,
                    )
                    outcome = await run_assistant(
                        provider=provider,
                        mcp=mcp_server,
                        question=job.question,
                        patient_id=str(job.patient_id) if job.patient_id is not None else None,
                        tool_context=tool_context,
                        settings=self._settings,
                        history=history,
                    )
                    citations: list[dict[str, str]] = []
                    for reference in outcome.citations:
                        if (
                            isinstance(reference, dict)
                            and isinstance(reference.get("type"), str)
                            and isinstance(reference.get("id"), str)
                        ):
                            citations.append(
                                {"type": reference["type"], "id": reference["id"]}
                            )
                    citations = await enrich_citations(db, citations, principal)
                    await complete_job(
                        db, job_id=job_id, outcome=outcome, citations=citations
                    )
                    await db.commit()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - job boundary maps to safe copy
                code, message = _error_for(exc)
                async with get_session_factory()() as db:
                    await fail_job(
                        db, job_id=job_id, code=code, message=message
                    )
                    await db.commit()
                logger.warning(
                    "background AI job failed",
                    extra={"job_id": str(job_id), "error_code": code},
                )
