"""Unified patient timeline schemas (read-only, kind-tagged events)."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.common import Timestamp

TimelineKind = Literal[
    "encounter", "lab", "prescription", "followup", "appointment", "note"
]


class TimelineItemOut(BaseModel):
    kind: TimelineKind
    id: UUID
    patient_id: UUID
    occurred_at: Timestamp
    date_precision: Literal["datetime", "date"] = "datetime"
    title: str
    subtitle: str | None = None
    status: str | None = None
    encounter_type: str | None = None
    lab_test_code: str | None = None
    lab_test_name: str | None = None
    lab_value_num: Decimal | None = None
    lab_value_text: str | None = None
    lab_unit: str | None = None
    lab_ref_low: Decimal | None = None
    lab_ref_high: Decimal | None = None
    lab_flag: Literal["high", "low", "normal", "unclassified"] | None = None
    lab_review_status: str | None = None
    lab_follow_up_status: str | None = None
    medication_name: str | None = None
    dose_amount: Decimal | None = None
    dose_unit: str | None = None
    route: str | None = None
    frequency: str | None = None
    doctor_display_name: str | None = None
    appointment_type: str | None = None
    follow_up_due_date: date | None = None
    lab_result_id: UUID | None = None
    note_type: str | None = None
    author_display_name: str | None = None


class TimelinePageOut(BaseModel):
    items: list[TimelineItemOut] = Field(default_factory=list)
    total: int = Field(ge=0)
    limit: int = Field(ge=1, le=100)
    offset: int = Field(ge=0)
    available_types: list[TimelineKind] = Field(default_factory=list)


class ClinicalNoteOut(BaseModel):
    id: UUID
    patient_id: UUID
    encounter_id: UUID | None = None
    note_type: str
    symptoms: str
    assessment: str
    proposed_plan: str
    body: str
    author_display_name: str | None = None
    created_at: Timestamp
    updated_at: Timestamp
