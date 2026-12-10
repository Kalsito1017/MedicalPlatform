"""AI assistant payloads (docs/API.md "AI assistant").

`POST /api/v1/ai/ask` accepts two modes over ONE endpoint:

* patient-scoped: body `{"patient_id", "question"}` - one bounded question
  about one patient the caller may read,
* general lookup: body `{"question"}` - a bounded question across the
  patients the caller is authorized to read.

Both modes respond with exactly `{"answer", "used_tools", "citations", "model",
"ai_generated": true}`. `used_tools` lists the MCP tools actually
called; `citations` reference the records used
(patient/encounter/lab/prescription ids) and may span multiple patients in
general mode. `question` is always 1..QUESTION_MAX_CHARS characters and never
blank.

History (`GET/DELETE /api/v1/ai/conversations`) returns the caller's own
persisted exchanges in the standard pagination envelope
(`{"items", "total", "limit", "offset"}`); each item is `ConversationOut`.
History is per-user private workflow data (see app.models.ai for the privacy
position) - never audit data, never another user's rows.
"""
from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_serializer, model_validator

from app.schemas.common import Timestamp

QUESTION_MAX_CHARS = 2000

CitationType = Literal["patient", "encounter", "clinical_note", "lab_result", "prescription"]


class Citation(BaseModel):
    """Reference to one record used to build the answer.

    ``label`` and ``detail`` are optional, authorized display metadata added by
    the API after the tool loop (patient name/MRN, visit/lab/medication context).
    They are presentation hints only; clients must keep ``type`` and ``id`` as
    the canonical reference and must not invent labels for unknown records.
    """

    type: CitationType
    id: str
    label: str | None = Field(default=None, max_length=160)
    detail: str | None = Field(default=None, max_length=240)

    @model_serializer(mode="wrap")
    def _omit_empty_metadata(self, handler):
        data = handler(self)
        return {key: value for key, value in data.items() if value is not None}


class AskRequest(BaseModel):
    """One bounded question: patient-scoped (patient_id) or general lookup."""

    patient_id: UUID | None = None
    question: str = Field(min_length=1, max_length=QUESTION_MAX_CHARS)
    thread_id: UUID | None = None
    source: Literal["typed", "voice"] = "typed"

    @field_validator("question")
    @classmethod
    def _question_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("question must not be blank")
        return value


class AskResponse(BaseModel):
    """Exact frozen response shape (docs/API.md). Five keys, nothing else."""

    answer: str
    used_tools: list[str]
    citations: list[Citation]
    model: str
    ai_generated: Literal[True] = True


class ConversationOut(BaseModel):
    """One persisted exchange from the caller's own AI history.

    `patient_id` is NULL for general-lookup questions. `used_tools` and
    `citations` mirror the provenance returned with the original answer.
    """

    id: UUID
    patient_id: UUID | None = None
    question: str
    answer: str
    used_tools: list[str]
    citations: list[Citation]
    model: str
    created_at: Timestamp


class ThreadOut(BaseModel):
    """One owned multi-turn conversation summary for the AI sidebar."""

    id: UUID
    patient_id: UUID | None = None
    title: str
    pinned: bool
    message_count: int = Field(ge=0)
    created_at: Timestamp
    updated_at: Timestamp


class ThreadCreate(BaseModel):
    patient_id: UUID | None = None
    title: str | None = Field(default=None, max_length=100)
    # First user question used for deterministic 3-5 word auto-title. Never
    # stored as title text; only the generated summary is persisted.
    title_hint: str | None = Field(default=None, max_length=QUESTION_MAX_CHARS)


class ThreadUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=100)
    pinned: bool | None = None

    @model_validator(mode="after")
    def _at_least_one_field(self):
        if self.title is None and self.pinned is None:
            raise ValueError("At least one of title or pinned must be provided.")
        return self


class ThreadMessageOut(BaseModel):
    """One persisted user/assistant turn in a thread."""

    id: UUID
    role: Literal["user", "assistant"]
    content: str
    source: Literal["typed", "voice"]
    used_tools: list[str] = Field(default_factory=list)
    citations: list[Citation] = Field(default_factory=list)
    model: str | None = None
    created_at: Timestamp


class AiJobCreate(BaseModel):
    """Submit one background AI request (same validation as /ai/ask)."""

    patient_id: UUID | None = None
    question: str = Field(min_length=1, max_length=QUESTION_MAX_CHARS)
    thread_id: UUID | None = None
    source: Literal["typed", "voice"] = "typed"

    @field_validator("question")
    @classmethod
    def _job_question_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("question must not be blank")
        return value


class AiJobErrorOut(BaseModel):
    code: str
    message: str


class AiJobOut(BaseModel):
    """Owner-scoped status envelope used by the notification manager."""

    id: UUID
    kind: Literal["assistant", "patient"]
    status: Literal["queued", "running", "completed", "failed"]
    patient_id: UUID | None = None
    thread_id: UUID | None = None
    question: str
    source: Literal["typed", "voice"]
    created_at: Timestamp
    started_at: Timestamp | None = None
    completed_at: Timestamp | None = None
    acknowledged: bool = False
    answer_available: bool = False
    error: AiJobErrorOut | None = None


class AiJobDetailOut(AiJobOut):
    """Full owner-scoped result; notification text never includes these fields."""

    answer: str | None = None
    used_tools: list[str] = Field(default_factory=list)
    citations: list[Citation] = Field(default_factory=list)
    model: str | None = None
