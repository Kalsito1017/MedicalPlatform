"""AI assistant endpoint (docs/API.md "AI assistant", ARCHITECTURE.md data flow (b)).

`POST /api/v1/ai/ask` - two modes over one endpoint:

* patient-scoped (`{"patient_id", "question"}`) - permission `patient:read`
  plus patient access (the concealment contract: an inaccessible patient is
  `404 not_found`, never 403),
* general lookup (`{"question"}`, no patient_id) - permission `patient:read`;
  the model may search and read records across the patients the
  caller is authorized for, and every tool call is authorization-checked again
  inside the tool layer.

`GET /api/v1/ai/conversations` and `DELETE /api/v1/ai/conversations[/{id}]`
serve the caller's own persisted history (permission `patient:read`, scoped to
the session user server-side - never another user's rows). Every successful ask
persists its exchange to that history in the same request lifecycle and commit
as the `ai.ask` audit event; the frozen ask response shape is unchanged.

Non-GET is CSRF-protected by app.auth.csrf middleware.

An optional `Idempotency-Key` header makes the ask safe to retry
(app.api.idempotency, docs/API.md "Idempotent mutations"): a replay of the same
key + payload returns the recorded answer without a second LLM call, history
row, or audit event.

Flow: authn (session) -> authz (policy + check_patient_access in patient mode,
re-check #1) -> per-user rate limit and request bounds (shared by both modes)
-> bounded LLM tool loop where every MCP tool re-authorizes (re-check #2) ->
exact frozen response shape. Every call is audited (`ai.ask` outcome, plus the
`mcp.*` tool events from the tool layer). No prompt, question text, or clinical
payload is ever audited or logged.

When the LLM is disabled or unreachable the endpoint answers 503
`dependency_unavailable`; the rest of the platform is unaffected.
"""
from __future__ import annotations

import time
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app.api.deps import DbSession, Pagination, RequestId, reject_unknown_query
from app.api.idempotency import ENDPOINT_AI_ASK, IdempotencyContext, IdempotencyKey
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.authorization.policy import Principal, require_permission
from app.errors import (
    DependencyUnavailable,
    Forbidden,
    NotFound,
    RateLimited,
    Unauthenticated,
    ValidationFailed,
)
from app.llm.guardrails import GUARDRAIL_BLOCK_MESSAGE, GuardrailBlocked
from app.llm.limiter import ai_rate_limiter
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
from app.schemas.ai import (
    AskRequest,
    AskResponse,
    Citation,
    ConversationOut,
    ThreadCreate,
    ThreadMessageOut,
    ThreadOut,
    ThreadUpdate,
)
from app.schemas.common import Page
from app.services import ai_history, ai_threads
from app.services.ai_citations import enrich_citations
from app.services.access import check_patient_access

router = APIRouter(tags=["ai"])

# Audit resource reference for a general-lookup ask (no single patient subject).
GENERAL_LOOKUP_RESOURCE_TYPE = "ai_lookup"
# Audit resource references for conversation-history mutations and reads.
HISTORY_RESOURCE_TYPE = "ai_conversation"
THREAD_RESOURCE_TYPE = "ai_thread"
HISTORY_READ_RESOURCE_TYPE = "ai_history"


async def _audit_history_read(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
    resource_type: str = HISTORY_READ_RESOURCE_TYPE,
    resource_id: str | None = None,
) -> None:
    """Metadata-only audit for a successful AI history/thread read."""
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.history.read",
        resource_type=resource_type,
        resource_id=resource_id,
        outcome="success",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()


async def _audit_ask(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
    resource_type: str | None,
    resource_id: str | None,
    outcome: str,
) -> None:
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.ask",
        resource_type=resource_type,
        resource_id=resource_id,
        outcome=outcome,
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()


@router.post("/ai/ask", response_model=AskResponse)
async def ask(
    request: Request,
    response: Response,
    body: AskRequest,
    db: DbSession,
    request_id: RequestId,
    idem_key: IdempotencyKey,
    principal: Principal = Depends(require_permission("patient:read")),
) -> AskResponse | JSONResponse:
    """Answer one bounded question (AI-generated): one patient or a general lookup.

    Idempotency (docs/API.md "Idempotent mutations"): when the request carries
    an `Idempotency-Key`, a REPLAY of the same key + payload within the
    retention window returns the recorded answer with
    `Idempotency-Replayed: true` WITHOUT re-running the LLM tool loop and
    without writing a second history row or audit event; the same key with a
    different payload is 409 `conflict`. The replay check runs before the
    access check and rate limiter (the original request already passed both).
    """
    settings = request.app.state.settings

    idem = IdempotencyContext.build(
        key=idem_key,
        user_id=principal.user_uuid,
        endpoint=ENDPOINT_AI_ASK,
        payload=body.model_dump(mode="json"),
    )
    if idem is not None:
        replay = await idem.lookup(db)
        if replay is not None:
            return replay.response()

    patient_id = body.patient_id
    resource_type = "patient" if patient_id is not None else GENERAL_LOOKUP_RESOURCE_TYPE
    resource_id = str(patient_id) if patient_id is not None else None

    if patient_id is not None:
        allowed = await check_patient_access(principal, patient_id, db=db)
        if not allowed:
            await _audit_ask(
                db,
                request=request,
                request_id=request_id,
                principal=principal,
                resource_type=resource_type,
                resource_id=resource_id,
                outcome="denied",
            )
            raise NotFound()

    user_uuid = _history_user(principal)
    thread = None
    history: list[dict[str, str]] = []
    if body.thread_id is not None:
        thread = await ai_threads.get_thread(
            db, user_id=user_uuid, thread_id=body.thread_id
        )
        if thread is None:
            raise NotFound()
        if thread.patient_id != patient_id:
            raise ValidationFailed(
                "This conversation belongs to a different patient context. Start a new chat."
            )
        if thread.patient_id is not None:
            allowed = await check_patient_access(principal, thread.patient_id, db=db)
            if not allowed:
                raise NotFound()
        history = await ai_threads.history_for_llm(
            db, user_id=user_uuid, thread_id=thread.id
        )

    rate_key = principal.user_id or client_ip(request) or "unknown"
    retry_after = ai_rate_limiter.retry_after_seconds(rate_key)
    if retry_after is not None:
        await _audit_ask(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            resource_type=resource_type,
            resource_id=resource_id,
            outcome="denied",
        )
        raise RateLimited(retry_after=retry_after)
    ai_rate_limiter.record(rate_key)
    mode = "patient" if patient_id is not None else "general"
    started = time.perf_counter()
    await record_operational_event(
        event_type="ai.request.started",
        actor_id=principal.user_uuid,
        request_id=request_id,
        outcome="info",
        metadata={"mode": mode},
    )

    provider = build_provider(settings)
    tool_context = ToolContext(
        principal=principal,
        db=db,
        request_id=request_id,
        ip=client_ip(request),
    )
    try:
        outcome = await run_assistant(
            provider=provider,
            mcp=mcp_server,
            question=body.question,
            patient_id=str(patient_id) if patient_id is not None else None,
            tool_context=tool_context,
            settings=settings,
            history=history,
        )
    except GuardrailBlocked as exc:
        await record_operational_event(
            event_type="ai.request.failed",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="error",
            metadata={
                "mode": mode,
                "duration_ms": round((time.perf_counter() - started) * 1000),
                "error_code": "guardrail_blocked",
                # Bounded non-content diagnostic (e.g. unauthorized_id).
                "reason": exc.reason,
            },
        )
        await _audit_ask(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            resource_type=resource_type,
            resource_id=resource_id,
            outcome="denied",
        )
        raise Forbidden(GUARDRAIL_BLOCK_MESSAGE) from None
    except LLMRateLimited as exc:
        await record_operational_event(
            event_type="ai.request.rate_limited",
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="warning",
            metadata={"mode": mode, "duration_ms": round((time.perf_counter() - started) * 1000), "error_code": "provider_rate_limit"},
        )
        await _audit_ask(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            resource_type=resource_type,
            resource_id=resource_id,
            outcome="error",
        )
        raise RateLimited(exc.message, retry_after=exc.retry_after)
    except (LLMUnavailable, LLMTimeout, LLMRejected, ToolLoopAbort) as exc:
        if isinstance(exc, LLMTimeout):
            event_type = "ai.request.timeout"
        elif isinstance(exc, LLMUnavailable):
            event_type = "ai.request.unavailable"
        else:
            event_type = "ai.request.failed"
        await record_operational_event(
            event_type=event_type,
            actor_id=principal.user_uuid,
            request_id=request_id,
            outcome="error",
            metadata={"mode": mode, "duration_ms": round((time.perf_counter() - started) * 1000), "error_code": type(exc).__name__},
        )
        await _audit_ask(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            resource_type=resource_type,
            resource_id=resource_id,
            outcome="error",
        )
        raise DependencyUnavailable(exc.message)

    citations: list[Citation] = []
    for reference in outcome.citations:
        try:
            citations.append(Citation.model_validate(reference))
        except ValidationError:
            continue  # never fail the answer on a malformed reference
    citations = [
        Citation.model_validate(entry)
        for entry in await enrich_citations(
            db,
            [citation.model_dump(exclude_none=True) for citation in citations],
            principal,
        )
    ]

    # Persist the exchange to the caller's private history before the single
    # commit below: one transaction for history row + ai.ask audit event, so a
    # request lifecycle can never double-write (app.services.ai_history).
    if principal.user_uuid is not None:
        await ai_history.save_conversation(
            db,
            user_id=principal.user_uuid,
            patient_id=patient_id,
            question=body.question,
            answer=outcome.answer,
            used_tools=outcome.used_tools,
            citations=[citation.model_dump() for citation in citations],
            model=outcome.model,
        )
        # Threads are opt-in. The AI workspace creates one explicitly before
        # the first ask; patient-tab and plain API asks keep only the legacy
        # exchange history and must not accumulate hidden patient threads.
        if thread is not None:
            appended = await ai_threads.append_exchange(
                db,
                user_id=user_uuid,
                thread_id=thread.id,
                question=body.question,
                answer=outcome.answer,
                used_tools=outcome.used_tools,
                citations=[citation.model_dump() for citation in citations],
                model=outcome.model,
                source=body.source,
            )
            if appended is not None:
                response.headers["X-AI-Thread-Id"] = str(thread.id)

    answer_response = AskResponse(
        answer=outcome.answer,
        used_tools=outcome.used_tools,
        citations=citations,
        model=outcome.model,
        ai_generated=True,
    )
    if idem is not None:
        # Recorded before the single commit below so the idempotency row commits
        # in the same transaction as the history row and the ai.ask audit event.
        # The answer contains no secrets (it is stored in history anyway).
        replay = await idem.record(
            db, status_code=200, body=answer_response.model_dump(mode="json")
        )
        if replay is not None:
            return replay.response()

    await record_operational_event(
        event_type="ai.request.completed",
        actor_id=principal.user_uuid,
        request_id=request_id,
        outcome="success",
        metadata={
            "mode": mode,
            "duration_ms": round((time.perf_counter() - started) * 1000),
            "model": outcome.model,
            "tool_calls": len(outcome.used_tools or []),
        },
    )
    await _audit_ask(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        resource_type=resource_type,
        resource_id=resource_id,
        outcome="success",
    )
    return answer_response


# --- conversation history (per-user private, docs/API.md "AI assistant") ----


def _history_user(principal: Principal) -> uuid.UUID:
    """The caller's own user id; sessions without one are unauthenticated."""
    user_id = principal.user_uuid
    if user_id is None:
        raise Unauthenticated()
    return user_id


def _thread_out(thread, message_count: int) -> ThreadOut:
    return ThreadOut(
        id=thread.id,
        patient_id=thread.patient_id,
        title=thread.title,
        pinned=bool(thread.pinned),
        message_count=message_count,
        created_at=thread.created_at,
        updated_at=thread.updated_at,
    )


def _message_out(message) -> ThreadMessageOut:
    tools, raw_citations = ai_threads.message_lists(message)
    citations: list[Citation] = []
    for entry in raw_citations:
        try:
            citations.append(Citation.model_validate(entry))
        except ValidationError:
            continue
    return ThreadMessageOut(
        id=message.id,
        role=message.role,
        content=message.content,
        source=message.source,
        used_tools=tools,
        citations=citations,
        model=message.model,
        created_at=message.created_at,
    )


async def _check_thread_patient_access(
    principal: Principal, thread, db
) -> None:
    """Reauthorize the thread's patient context on every read/mutation."""
    if thread.patient_id is None:
        return
    allowed = await check_patient_access(principal, thread.patient_id, db=db)
    if not allowed:
        raise NotFound()


@router.get("/ai/threads", response_model=Page[ThreadOut])
async def list_ai_threads(
    db: DbSession,
    pagination: Pagination,
    request: Request,
    request_id: RequestId,
    pinned: bool | None = Query(default=None),
    scope: Literal["general", "patient"] | None = Query(default=None),
    patient_id: uuid.UUID | None = Query(default=None),
    q: str | None = Query(default=None, max_length=100),
    _unknown: None = Depends(reject_unknown_query("limit", "offset", "pinned", "scope", "patient_id", "q")),
    principal: Principal = Depends(require_permission("patient:read")),
) -> Page[ThreadOut]:
    """The caller's own threads, newest activity first, never another user's."""
    user_id = _history_user(principal)
    if scope == "patient" and patient_id is None:
        raise ValidationFailed("patient_id is required for patient-scoped threads.")
    if scope == "general" and patient_id is not None:
        raise ValidationFailed("patient_id is not valid for general threads.")
    if patient_id is not None:
        allowed = await check_patient_access(principal, patient_id, db=db)
        if not allowed:
            raise NotFound()

    rows, total = await ai_threads.list_threads(
        db,
        user_id=user_id,
        limit=pagination.limit,
        offset=pagination.offset,
        q=q,
        pinned=pinned,
        patient_id=patient_id,
        scope=scope,
    )
    items = [_thread_out(thread, count) for thread, count in rows]
    await _audit_history_read(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        resource_type=HISTORY_READ_RESOURCE_TYPE,
        resource_id=None,
    )
    return Page[ThreadOut](
        items=items,
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


@router.post("/ai/threads", response_model=ThreadOut, status_code=201)
async def create_ai_thread(
    body: ThreadCreate,
    db: DbSession,
    principal: Principal = Depends(require_permission("patient:read")),
) -> ThreadOut:
    user_id = _history_user(principal)
    if body.patient_id is not None:
        allowed = await check_patient_access(principal, body.patient_id, db=db)
        if not allowed:
            raise NotFound()
    thread = await ai_threads.create_thread(
        db,
        user_id=user_id,
        patient_id=body.patient_id,
        title=body.title,
        title_hint=body.title_hint,
    )
    await db.commit()
    return _thread_out(thread, 0)


@router.get("/ai/threads/{thread_id}", response_model=ThreadOut)
async def get_ai_thread(
    thread_id: uuid.UUID,
    db: DbSession,
    request: Request,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> ThreadOut:
    user_id = _history_user(principal)
    thread = await ai_threads.get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        raise NotFound()
    await _check_thread_patient_access(principal, thread, db)
    messages = await ai_threads.get_messages(
        db, user_id=user_id, thread_id=thread_id, limit=1, offset=0
    )
    payload = _thread_out(thread, messages[1] if messages else 0)
    await _audit_history_read(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        resource_type=THREAD_RESOURCE_TYPE,
        resource_id=str(thread_id),
    )
    return payload


@router.get("/ai/threads/{thread_id}/messages", response_model=Page[ThreadMessageOut])
async def list_ai_thread_messages(
    thread_id: uuid.UUID,
    db: DbSession,
    pagination: Pagination,
    request: Request,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> Page[ThreadMessageOut]:
    user_id = _history_user(principal)
    thread = await ai_threads.get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        raise NotFound()
    await _check_thread_patient_access(principal, thread, db)
    result = await ai_threads.get_messages(
        db,
        user_id=user_id,
        thread_id=thread_id,
        limit=pagination.limit,
        offset=pagination.offset,
    )
    if result is None:
        raise NotFound()
    messages, total = result
    items = [_message_out(message) for message in messages]
    await _audit_history_read(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        resource_type=THREAD_RESOURCE_TYPE,
        resource_id=str(thread_id),
    )
    return Page[ThreadMessageOut](
        items=items,
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


@router.patch("/ai/threads/{thread_id}", response_model=ThreadOut)
async def update_ai_thread(
    thread_id: uuid.UUID,
    body: ThreadUpdate,
    db: DbSession,
    principal: Principal = Depends(require_permission("patient:read")),
) -> ThreadOut:
    user_id = _history_user(principal)
    thread = await ai_threads.get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        raise NotFound()
    await _check_thread_patient_access(principal, thread, db)
    updated = await ai_threads.update_thread(
        db,
        user_id=user_id,
        thread_id=thread_id,
        title=body.title,
        pinned=body.pinned,
    )
    if updated is None:
        raise NotFound()
    await db.commit()
    messages = await ai_threads.get_messages(
        db, user_id=user_id, thread_id=thread_id, limit=1, offset=0
    )
    return _thread_out(updated, messages[1] if messages else 0)


@router.delete("/ai/threads/{thread_id}", status_code=204)
async def delete_ai_thread(
    thread_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> Response:
    user_id = _history_user(principal)
    thread = await ai_threads.get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        await write_audit_event(
            db,
            actor_user_id=principal.user_uuid,
            action="ai.history.delete",
            resource_type=THREAD_RESOURCE_TYPE,
            resource_id=str(thread_id),
            outcome="denied",
            request_id=request_id,
            ip=client_ip(request),
        )
        await db.commit()
        raise NotFound()
    await _check_thread_patient_access(principal, thread, db)
    deleted = await ai_threads.delete_thread(
        db, user_id=user_id, thread_id=thread_id
    )
    if not deleted:
        raise NotFound()
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.history.delete",
        resource_type=THREAD_RESOURCE_TYPE,
        resource_id=str(thread_id),
        outcome="success",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()
    return Response(status_code=204)


@router.delete("/ai/threads", status_code=204)
async def clear_ai_threads(
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> Response:
    user_id = _history_user(principal)
    await ai_threads.clear_threads(db, user_id=user_id)
    # Clear the legacy exchange rows in the same action so old and new history
    # cannot diverge after the user explicitly clears everything.
    await ai_history.clear_conversations(db, user_id=user_id)
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.history.clear",
        resource_type=THREAD_RESOURCE_TYPE,
        resource_id=None,
        outcome="success",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()
    return Response(status_code=204)


@router.get("/ai/conversations", response_model=Page[ConversationOut])
async def list_conversations(
    db: DbSession,
    pagination: Pagination,
    request: Request,
    request_id: RequestId,
    patient_id: uuid.UUID | None = Query(default=None),
    _unknown: None = Depends(reject_unknown_query("limit", "offset", "patient_id")),
    principal: Principal = Depends(require_permission("patient:read")),
) -> Page[ConversationOut]:
    """The caller's own history, newest first. Never another user's rows.

    `patient_id` optionally narrows to one patient's questions (patient-scoped
    exchanges only). Standard pagination envelope; `question` is bounded at
    write time (AskRequest, 1..2000 characters).
    """
    user_id = _history_user(principal)
    rows, total = await ai_history.list_conversations(
        db,
        user_id=user_id,
        limit=pagination.limit,
        offset=pagination.offset,
        patient_id=patient_id,
    )
    items = [
        ConversationOut(
            id=row.id,
            patient_id=row.patient_id,
            question=row.question,
            answer=row.answer,
            used_tools=ai_history.decode_used_tools(row),
            citations=[
                citation
                for entry in ai_history.decode_citations(row)
                if (citation := _valid_citation(entry)) is not None
            ],
            model=row.model,
            created_at=row.created_at,
        )
        for row in rows
    ]
    await _audit_history_read(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        resource_type=HISTORY_READ_RESOURCE_TYPE,
        resource_id=None,
    )
    return Page[ConversationOut](
        items=items,
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


def _valid_citation(entry: dict[str, str]) -> Citation | None:
    try:
        return Citation.model_validate(entry)
    except ValidationError:
        return None  # never fail a history read on a malformed stored reference


@router.delete("/ai/conversations", status_code=204)
async def clear_conversations(
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> Response:
    """Clear the caller's ENTIRE own history (204). Audited `ai.history.clear`."""
    user_id = _history_user(principal)
    await ai_history.clear_conversations(db, user_id=user_id)
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.history.clear",
        resource_type=HISTORY_RESOURCE_TYPE,
        resource_id=None,
        outcome="success",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()
    return Response(status_code=204)


@router.delete("/ai/conversations/{conversation_id}", status_code=204)
async def delete_conversation(
    conversation_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> Response:
    """Delete one OWNED exchange (204). A foreign/unknown id is 404 (concealment).

    Audited `ai.history.delete` (metadata only - never the question or answer).
    """
    user_id = _history_user(principal)
    deleted = await ai_history.delete_conversation(
        db, user_id=user_id, conversation_id=conversation_id
    )
    if not deleted:
        await write_audit_event(
            db,
            actor_user_id=principal.user_uuid,
            action="ai.history.delete",
            resource_type=HISTORY_RESOURCE_TYPE,
            resource_id=str(conversation_id),
            outcome="denied",
            request_id=request_id,
            ip=client_ip(request),
        )
        await db.commit()
        raise NotFound()
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action="ai.history.delete",
        resource_type=HISTORY_RESOURCE_TYPE,
        resource_id=str(conversation_id),
        outcome="success",
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()
    return Response(status_code=204)
