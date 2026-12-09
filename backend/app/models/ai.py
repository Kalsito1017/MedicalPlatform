"""`admin` schema model: per-user AI assistant conversation history.

Privacy position: `ai_conversation` is a PER-USER PRIVATE history of
AI-assistant conversations (questions, AI-generated answers, provenance),
scoped to its owner (`user_id`) and readable only by that owner through the
API. It stores synthetic content only. It is deliberately NOT an audit
table: `admin.audit_event` keeps recording only `ai.ask`/`mcp.*` metadata as
before and never payloads. There is deliberately NO soft delete and no
retention job yet; a production build with real clinical content must add a
retention/erasure policy first (docs/BACKLOG.md).
"""
from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.mixins import TimestampMixin

SCHEMA = "admin"


class AiConversation(Base):
    """One persisted question/answer exchange owned by one staff user.

    `patient_id` is NULL for general-lookup questions and carries the synthetic
    patient id for patient-scoped questions. It is intentionally NOT a foreign
    key: history survives record churn and lives in the `admin` (workflow)
    schema, not the clinical schemas. `used_tools` and `citations` are
    JSON-encoded lists in TEXT columns (decoded at the API boundary).
    """

    __tablename__ = "ai_conversation"
    __table_args__ = (
        Index("ix_ai_conversation_user_id_created_at", "user_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.staff_user.id", ondelete="CASCADE"),
        nullable=False,
    )
    patient_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True, default=None)
    question: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str] = mapped_column(Text, nullable=False)
    used_tools: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default=text("'[]'"))
    citations: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default=text("'[]'"))
    model: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class AiThread(Base):
    """One private multi-turn conversation owned by one staff user.

    A thread carries an optional patient context and a server-persisted pinned
    flag. General-lookup threads have ``patient_id = NULL``; patient-scoped
    threads keep the verified patient id. Thread deletion cascades messages.
    """

    __tablename__ = "ai_thread"
    __table_args__ = (
        Index("ix_ai_thread_user_updated", "user_id", "updated_at", "id"),
        Index("ix_ai_thread_user_pinned_updated", "user_id", "pinned", "updated_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.staff_user.id", ondelete="CASCADE"),
        nullable=False,
    )
    patient_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True, default=None)
    title: Mapped[str] = mapped_column(Text, nullable=False, default="New conversation")
    pinned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class AiMessage(Base):
    """One user or assistant turn inside an owned AI thread."""

    __tablename__ = "ai_message"
    __table_args__ = (
        CheckConstraint("role IN ('user', 'assistant')", name="ck_ai_message_role"),
        CheckConstraint("source IN ('typed', 'voice')", name="ck_ai_message_source"),
        Index("ix_ai_message_thread_created", "thread_id", "created_at", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    thread_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.ai_thread.id", ondelete="CASCADE"),
        nullable=False,
    )
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="typed", server_default=text("'typed'"))
    used_tools: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default=text("'[]'"))
    citations: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default=text("'[]'"))
    model: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class AiJob(TimestampMixin, Base):
    """One background AI request owned by one staff user.

    Jobs are a durable status envelope around the existing thread/legacy
    history. The LLM answer is written to `ai_message`/`ai_conversation` before
    the job becomes `completed`; the job row itself keeps a private copy for
    the owner's status/notification view. Execution is in-process only: an
    application restart marks any queued/running rows failed explicitly.
    """

    __tablename__ = "ai_job"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'completed', 'failed')",
            name="ck_ai_job_status",
        ),
        CheckConstraint(
            "source IN ('typed', 'voice')",
            name="ck_ai_job_source",
        ),
        Index("ix_ai_job_user_created", "user_id", "created_at", "id"),
        Index("ix_ai_job_user_status_ack", "user_id", "status", "acknowledged_at"),
        Index("ix_ai_job_thread", "thread_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.staff_user.id", ondelete="CASCADE"),
        nullable=False,
    )
    thread_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.ai_thread.id", ondelete="CASCADE"),
        nullable=True,
        default=None,
    )
    patient_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True, default=None)
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.ai_conversation.id", ondelete="SET NULL"),
        nullable=True,
        default=None,
    )
    question: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="typed", server_default=text("'typed'"))
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="queued", server_default=text("'queued'"))
    answer: Mapped[str | None] = mapped_column(Text, nullable=True)
    used_tools: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default=text("'[]'"))
    citations: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default=text("'[]'"))
    model: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
