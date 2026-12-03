"""Private multi-turn AI threads (additive to the legacy exchange history).

Every query is scoped to one caller-owned thread. The service never offers an
unscoped list/read, and patient-scoped access is additionally checked by the
API before these helpers are called. Writes do not commit; the ask endpoint
commits the thread/message rows, the legacy exchange row and the audit event in
one request lifecycle.
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.ai import AiMessage, AiThread
from app.services.ai_history import decode_list, encode_list

TITLE_MAX = 80
TITLE_FALLBACK = "New conversation"
HISTORY_MAX_MESSAGES = 8
HISTORY_MAX_CHARS = 6000


def title_for_question(question: str) -> str:
    normalized = re.sub(r"\s+", " ", question or "").strip()
    return (normalized[:TITLE_MAX].rstrip() or TITLE_FALLBACK)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def create_thread(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    patient_id: uuid.UUID | None,
    title: str | None = None,
) -> AiThread:
    row = AiThread(
        user_id=user_id,
        patient_id=patient_id,
        title=(title or "").strip()[:TITLE_MAX] or TITLE_FALLBACK,
    )
    db.add(row)
    await db.flush()
    return row


async def list_threads(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    limit: int,
    offset: int,
    q: str | None = None,
    pinned: bool | None = None,
    patient_id: uuid.UUID | None = None,
    scope: str | None = None,
) -> tuple[list[tuple[AiThread, int]], int]:
    filters = [AiThread.user_id == user_id]
    if pinned is not None:
        filters.append(AiThread.pinned.is_(pinned))
    if scope == "general":
        filters.append(AiThread.patient_id.is_(None))
    elif scope == "patient":
        filters.append(AiThread.patient_id == patient_id)
    elif patient_id is not None:
        filters.append(AiThread.patient_id == patient_id)

    search = (q or "").strip()
    if search:
        escaped = f"%{_escape_like(search)}%"
        filters.append(
            or_(
                AiThread.title.ilike(escaped, escape="\\"),
                exists(
                    select(AiMessage.id).where(
                        AiMessage.thread_id == AiThread.id,
                        AiMessage.content.ilike(escaped, escape="\\"),
                    )
                ),
            )
        )

    total = (
        await db.scalar(select(func.count()).select_from(AiThread).where(*filters))
    ) or 0
    message_count = (
        select(func.count(AiMessage.id))
        .where(AiMessage.thread_id == AiThread.id)
        .correlate(AiThread)
        .scalar_subquery()
    )
    rows = (
        await db.execute(
            select(AiThread, message_count)
            .where(*filters)
            .order_by(AiThread.updated_at.desc(), AiThread.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [(row[0], int(row[1] or 0)) for row in rows], int(total)


async def get_thread(
    db: AsyncSession, *, user_id: uuid.UUID, thread_id: uuid.UUID
) -> AiThread | None:
    return await db.scalar(
        select(AiThread).where(AiThread.id == thread_id, AiThread.user_id == user_id)
    )


async def get_messages(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    thread_id: uuid.UUID,
    limit: int,
    offset: int,
) -> tuple[list[AiMessage], int] | None:
    thread = await get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        return None
    total = (
        await db.scalar(
            select(func.count())
            .select_from(AiMessage)
            .where(AiMessage.thread_id == thread_id)
        )
    ) or 0
    rows = (
        await db.execute(
            select(AiMessage)
            .where(AiMessage.thread_id == thread_id)
            .order_by(AiMessage.created_at.asc(), AiMessage.id.asc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()
    return list(rows), int(total)


async def update_thread(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    thread_id: uuid.UUID,
    title: str | None = None,
    pinned: bool | None = None,
) -> AiThread | None:
    row = await get_thread(db, user_id=user_id, thread_id=thread_id)
    if row is None:
        return None
    if title is not None:
        row.title = title.strip()[:TITLE_MAX] or TITLE_FALLBACK
    if pinned is not None:
        row.pinned = bool(pinned)
    await db.flush()
    return row


async def delete_thread(
    db: AsyncSession, *, user_id: uuid.UUID, thread_id: uuid.UUID
) -> bool:
    row = await get_thread(db, user_id=user_id, thread_id=thread_id)
    if row is None:
        return False
    await db.delete(row)
    await db.flush()
    return True


async def clear_threads(db: AsyncSession, *, user_id: uuid.UUID) -> int:
    count = (
        await db.scalar(
            select(func.count()).select_from(AiThread).where(AiThread.user_id == user_id)
        )
    ) or 0
    await db.execute(delete(AiThread).where(AiThread.user_id == user_id))
    await db.flush()
    return int(count)


async def append_exchange(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    thread_id: uuid.UUID,
    question: str,
    answer: str,
    used_tools: list[str],
    citations: list[dict[str, str]],
    model: str,
    source: str = "typed",
) -> AiThread | None:
    thread = await get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        return None
    now = datetime.now(timezone.utc)
    db.add_all(
        [
            AiMessage(
                thread_id=thread.id,
                role="user",
                content=question,
                source=source,
                used_tools="[]",
                citations="[]",
                model=None,
                created_at=now,
            ),
            AiMessage(
                thread_id=thread.id,
                role="assistant",
                content=answer,
                source=source,
                used_tools=encode_list(used_tools),
                citations=encode_list(citations),
                model=model,
                created_at=now + timedelta(milliseconds=1),
            ),
        ]
    )
    if thread.title in {TITLE_FALLBACK, ""}:
        thread.title = title_for_question(question)
    thread.updated_at = now
    await db.flush()
    return thread


async def history_for_llm(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    thread_id: uuid.UUID,
) -> list[dict[str, str]]:
    """Bounded prior turns from exactly one owned thread, oldest first."""
    thread = await get_thread(db, user_id=user_id, thread_id=thread_id)
    if thread is None:
        return []
    rows = (
        await db.execute(
            select(AiMessage)
            .where(AiMessage.thread_id == thread_id)
            .order_by(AiMessage.created_at.desc(), AiMessage.id.desc())
            .limit(HISTORY_MAX_MESSAGES)
        )
    ).scalars().all()
    history: list[dict[str, str]] = [
        {"role": row.role, "content": row.content}
        for row in reversed(rows)
        if row.role in {"user", "assistant"} and row.content.strip()
    ]
    total = 0
    trimmed: list[dict[str, str]] = []
    for entry in reversed(history):
        length = len(entry["content"])
        if trimmed and total + length > HISTORY_MAX_CHARS:
            break
        trimmed.append(entry)
        total += length
        if total >= HISTORY_MAX_CHARS:
            break
    return list(reversed(trimmed))


def message_lists(message: AiMessage) -> tuple[list[str], list[dict[str, str]]]:
    tools = [str(tool) for tool in decode_list(message.used_tools)]
    citations: list[dict[str, str]] = []
    for entry in decode_list(message.citations):
        if isinstance(entry, dict) and isinstance(entry.get("type"), str) and isinstance(entry.get("id"), str):
            citations.append({"type": entry["type"], "id": entry["id"]})
    return tools, citations
