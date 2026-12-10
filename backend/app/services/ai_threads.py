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
from app.services.ai_history import decode_citation_entry, decode_list, encode_list

TITLE_MAX = 80
TITLE_MAX_WORDS = 5
TITLE_FALLBACK = "New conversation"
HISTORY_MAX_MESSAGES = 8
HISTORY_MAX_CHARS = 6000

# Small deterministic title vocabulary. These are presentation words only;
# the original question is never altered and no model/provider is called.
_TESTS = (
    (("potassium", "калий"), ("Potassium", "Калий")),
    (("glucose", "глюкоза"), ("Glucose", "Глюкоза")),
    (("sodium", "натрий"), ("Sodium", "Натрий")),
    (("creatinine", "креатинин"), ("Creatinine", "Креатинин")),
    (("hemoglobin", "хемоглобин", "haemoglobin"), ("Hemoglobin", "Хемоглобин")),
    (("platelet", "тромбоцит"), ("Platelets", "Тромбоцити")),
    (("cholesterol", "холестерол"), ("Cholesterol", "Холестерол")),
    (("hba1c", "гликиран"), ("HbA1c", "HbA1c")),
    (("tsh", "тиреостимулиращ"), ("TSH", "TSH")),
    (("egfr", "гломерулна"), ("eGFR", "eGFR")),
    (("vitamin d", "витамин d"), ("Vitamin D", "Витамин D")),
)

_EN_STOPWORDS = {
    "a", "an", "the", "and", "or", "of", "for", "in", "on", "at", "to", "from",
    "with", "by", "about", "is", "are", "was", "were", "be", "been", "being",
    "do", "does", "did", "have", "has", "had", "can", "could", "would", "should",
    "which", "what", "who", "whom", "whose", "when", "where", "why", "how",
    "show", "me", "find", "list", "give", "tell", "please", "patient", "patients",
    "this", "that", "these", "those", "my", "our", "your", "their", "his", "her",
    "recently", "recent", "last", "month", "year", "week", "day", "today",
    "results", "result", "levels", "level", "values", "value", "record", "records",
}
_BG_STOPWORDS = {
    "а", "и", "или", "на", "за", "в", "във", "от", "до", "с", "със", "по", "при",
    "е", "са", "беше", "бяха", "има", "имат", "може", "моля", "кои", "кой", "какво",
    "кога", "къде", "защо", "как", "покажи", "ми", "намери", "дай", "списък",
    "този", "тази", "тези", "онзи", "пациент", "пациенти", "пациентът",
    "пациентите", "скоро", "наскоро", "последните", "последен", "последна",
    "резултат", "резултати", "стойности", "стойност", "данни", "записи",
}


def _clean_question(question: str) -> str:
    return re.sub(r"\s+", " ", question or "").strip()


def _is_bulgarian(text: str) -> bool:
    cyrillic = len(re.findall(r"[\u0400-\u04FF]", text))
    latin = len(re.findall(r"[A-Za-z]", text))
    return cyrillic > latin


def _format_title(words: list[str], *, bulgarian: bool) -> str:
    words = [word for word in words if word][:TITLE_MAX_WORDS]
    if not words:
        return TITLE_FALLBACK
    if bulgarian:
        text = " ".join(words)
        return text[:1].upper() + text[1:]
    small = {"a", "an", "the", "and", "or", "of", "for", "in", "on", "at", "to", "with", "by"}
    output: list[str] = []
    for index, word in enumerate(words):
        if index > 0 and word.lower() in small:
            output.append(word.lower())
        elif any(char.isupper() for char in word[1:]) or any(char.isdigit() for char in word):
            output.append(word)
        else:
            output.append(word[:1].upper() + word[1:].lower())
    return " ".join(output)


def _test_topic(lower: str, *, bulgarian: bool) -> tuple[str, str] | None:
    for markers, labels in _TESTS:
        if any(marker in lower for marker in markers):
            return labels
    return None


def _meaningful_words(text: str, *, bulgarian: bool) -> list[str]:
    words = re.findall(r"[A-Za-z\u0400-\u04FF][A-Za-z0-9\u0400-\u04FF'’-]*", text)
    stopwords = _BG_STOPWORDS if bulgarian else _EN_STOPWORDS
    return [word for word in words if word.lower() not in stopwords and len(word) > 1]


def title_for_question(question: str) -> str:
    """Deterministic 3-5 word title for the first user question.

    The title is intentionally local and explainable: no model/provider call,
    no question text persisted anywhere except the message itself. It removes
    question scaffolding and keeps medical/technical terms. Short questions use
    the words they actually contain instead of artificial filler.
    """
    text = _clean_question(question)
    if not text:
        return TITLE_FALLBACK
    bulgarian = _is_bulgarian(text)
    lower = text.lower()
    topic = _test_topic(lower, bulgarian=bulgarian)
    topic_en = topic[0] if topic else ""
    topic_bg = topic[1] if topic else ""

    summary_terms = ("summar", "overview", "обобщ", "резюме")
    history_terms = ("history", "история", "истори")
    if any(term in lower for term in summary_terms):
        if any(term in lower for term in history_terms):
            return _format_title(["История", "на", "пациента"], bulgarian=True) if bulgarian else _format_title(["Patient", "History", "Summary"], bulgarian=False)
        return _format_title(["Обобщение", "на", "пациента"], bulgarian=True) if bulgarian else _format_title(["Patient", "Summary"], bulgarian=False)

    visit_terms = ("visit", "посещ", "преглед", "went through me", "преминали през мен")
    recent_terms = ("recent", "recently", "наскоро", "скоро", "последн")
    if any(term in lower for term in visit_terms) and (
        any(term in lower for term in recent_terms) or "went through me" in lower or "преминали през мен" in lower
    ):
        return _format_title(["Скорошни", "посещения"], bulgarian=True) if bulgarian else _format_title(["Recent", "Patient", "Visits"], bulgarian=False)

    prescription_terms = ("prescription", "medication", "рецепт", "лекарств")
    if any(term in lower for term in prescription_terms):
        if any(term in lower for term in ("recent", "last month", "наскоро", "минал", "последн")):
            return _format_title(["Скорошни", "рецепти"], bulgarian=True) if bulgarian else _format_title(["Recent", "Prescriptions"], bulgarian=False)
        return _format_title(["Преглед", "на", "лекарствата"], bulgarian=True) if bulgarian else _format_title(["Medication", "Review"], bulgarian=False)

    if topic and any(term in lower for term in ("latest", "last", "последн")):
        return _format_title(["Последен", "резултат", "за", topic_bg.lower()], bulgarian=True) if bulgarian else _format_title(["Latest", topic_en, "Result"], bulgarian=False)

    lab_terms = ("lab", "laborator", "лаборатор", "result", "резултат", "изследван")
    abnormal_terms = ("abnormal", "high", "low", "elevated", "извън", "висок", "нисък", "повишен", "понижен")
    change_terms = ("change", "trend", "промен", "тенденц")
    if any(term in lower for term in lab_terms):
        if any(term in lower for term in change_terms):
            return _format_title(["Промени", "в", "лабораторните", "резултати"], bulgarian=True) if bulgarian else _format_title(["Laboratory", "Changes", "Review"], bulgarian=False)
        if any(term in lower for term in abnormal_terms):
            if topic:
                high = any(term in lower for term in ("high", "elevated", "висок", "повишен"))
                low = any(term in lower for term in ("low", "нисък", "понижен"))
                if high:
                    return _format_title(["Пациенти", "с", "висока", topic_bg.lower()], bulgarian=True) if bulgarian else _format_title(["High", topic_en, "Patients"], bulgarian=False)
                if low:
                    return _format_title(["Пациенти", "с", "ниска", topic_bg.lower()], bulgarian=True) if bulgarian else _format_title(["Low", topic_en, "Patients"], bulgarian=False)
                return _format_title([topic_bg, "извън", "нормата"], bulgarian=True) if bulgarian else _format_title(["Abnormal", topic_en, "Results"], bulgarian=False)
            return _format_title(["Абнормни", "лабораторни", "резултати"], bulgarian=True) if bulgarian else _format_title(["Abnormal", "Lab", "Results"], bulgarian=False)
        if topic:
            latest = any(term in lower for term in ("latest", "last", "последн"))
            return _format_title(["Последен", "резултат", "за", topic_bg.lower()], bulgarian=True) if bulgarian and latest else (
                _format_title(["Резултат", "за", topic_bg.lower()], bulgarian=True) if bulgarian else (
                    _format_title(["Latest", topic_en, "Result"], bulgarian=False) if latest else _format_title([topic_en, "Results"], bulgarian=False)
                )
            )
        return _format_title(["Лабораторни", "резултати"], bulgarian=True) if bulgarian else _format_title(["Laboratory", "Results"], bulgarian=False)

    if topic and any(term in lower for term in ("patient", "пациент")):
        if any(term in lower for term in ("high", "elevated", "висок", "повишен")):
            return _format_title(["Пациенти", "с", "висока", topic_bg.lower()], bulgarian=True) if bulgarian else _format_title(["High", topic_en, "Patients"], bulgarian=False)
        if any(term in lower for term in ("low", "нисък", "понижен")):
            return _format_title(["Пациенти", "с", "ниска", topic_bg.lower()], bulgarian=True) if bulgarian else _format_title(["Low", topic_en, "Patients"], bulgarian=False)

    medication_names = (
        ("metformin", "метформин"), ("amlodipine", "амлодипин"), ("lisinopril", "лизиноприл"),
        ("atorvastatin", "аторвастатин"), ("salbutamol", "салбутамол"), ("amoxicillin", "амоксицилин"),
        ("levothyroxine", "левотироксин"), ("omeprazole", "омепразол"), ("sertraline", "сертралин"),
        ("ibuprofen", "ибупрофен"), ("prednisone", "преднизон"), ("montelukast", "монтелукаст"),
        ("insulin", "инсулин"), ("vitamin d3", "витамин d3"),
    )
    for en_name, bg_name in medication_names:
        if en_name in lower or bg_name in lower:
            name = bg_name if bulgarian else en_name
            if "patient" in lower or "пациент" in lower:
                return _format_title(["Пациенти", "на", name], bulgarian=True) if bulgarian else _format_title(["Patients", "on", _format_title([en_name], bulgarian=False)], bulgarian=False)
            return _format_title([name], bulgarian=bulgarian)

    words = _meaningful_words(text, bulgarian=bulgarian)
    if not words:
        return TITLE_FALLBACK
    return _format_title(words, bulgarian=bulgarian)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def create_thread(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    patient_id: uuid.UUID | None,
    title: str | None = None,
    title_hint: str | None = None,
) -> AiThread:
    explicit = (title or "").strip()
    generated = title_for_question(title_hint) if title_hint else ""
    row = AiThread(
        user_id=user_id,
        patient_id=patient_id,
        title=(explicit or generated)[:TITLE_MAX] or TITLE_FALLBACK,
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
        citation = decode_citation_entry(entry)
        if citation is not None:
            citations.append(citation)
    return tools, citations
