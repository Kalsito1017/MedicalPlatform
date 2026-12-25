"""My Day dashboard read-model schemas.

The aggregate contains only bounded operational summaries: today's appointment
metadata, caller-private unread count, owner-scoped AI job envelopes and an
honest availability marker for structured follow-ups (which do not exist yet).
No notes, clinical payloads, prompts or answers are returned.
"""
from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.appointment import AppointmentStatus
from app.schemas.common import Timestamp


class MyDayAppointmentOut(BaseModel):
    id: UUID
    patient_id: UUID
    patient_display_name: str
    patient_mrn: str
    doctor_id: UUID
    doctor_display_name: str
    start_at: Timestamp
    end_at: Timestamp
    duration_minutes: int = Field(ge=1)
    appointment_type: str | None = None
    status: AppointmentStatus
    display_status: str


class MyDayAppointmentCountsOut(BaseModel):
    total: int = Field(ge=0)
    upcoming: int = Field(ge=0)
    completed: int = Field(ge=0)
    cancelled: int = Field(ge=0)
    no_show: int = Field(ge=0)


class MyDayAppointmentsOut(BaseModel):
    available: bool
    reason: str | None = None
    counts: MyDayAppointmentCountsOut
    items: list[MyDayAppointmentOut] = Field(default_factory=list)


class MyDayMessagesOut(BaseModel):
    available: bool
    reason: str | None = None
    unread_total: int | None = Field(default=None, ge=0)


class MyDayAiJobOut(BaseModel):
    id: UUID
    kind: Literal["assistant", "patient"]
    status: Literal["queued", "running", "completed", "failed"]
    patient_id: UUID | None = None
    thread_id: UUID | None = None
    created_at: Timestamp
    completed_at: Timestamp | None = None
    acknowledged: bool = False


class MyDayAiActivityOut(BaseModel):
    available: bool
    reason: str | None = None
    active_count: int = Field(ge=0)
    completed_unacknowledged: int = Field(ge=0)
    failed_unacknowledged: int = Field(ge=0)
    items: list[MyDayAiJobOut] = Field(default_factory=list)


class MyDayFollowUpOut(BaseModel):
    """One explicitly recorded clinician follow-up requirement."""

    id: UUID | None = None
    patient_id: UUID
    patient_display_name: str
    patient_mrn: str | None = None
    reason: str | None = None
    due_date: str | None = None
    status: str | None = None
    overdue: bool = False


class MyDayFollowUpsOut(BaseModel):
    available: bool
    reason: str | None = None
    active_count: int = Field(default=0, ge=0)
    overdue_count: int = Field(default=0, ge=0)
    items: list[MyDayFollowUpOut] = Field(default_factory=list)


class MyDayUserOut(BaseModel):
    id: str
    display_name: str
    roles: list[str]


class MyDayOut(BaseModel):
    current_user: MyDayUserOut
    date: str
    timezone: str
    scope: Literal["personal", "clinic"]
    generated_at: Timestamp
    appointments: MyDayAppointmentsOut
    upcoming_visits: list[MyDayAppointmentOut] = Field(default_factory=list)
    recent_completed: list[MyDayAppointmentOut] = Field(default_factory=list)
    messages: MyDayMessagesOut
    ai_activity: MyDayAiActivityOut
    follow_ups: MyDayFollowUpsOut
