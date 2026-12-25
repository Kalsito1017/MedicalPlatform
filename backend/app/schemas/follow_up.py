"""Follow-up / recall workflow schemas (synthetic data only)."""
from __future__ import annotations

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.common import Timestamp

FollowUpStatus = Literal["due", "booked", "completed", "cancelled"]


def _clean_reason(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Follow-up reason must not be blank.")
    return cleaned


class FollowUpCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=500)
    due_date: date
    encounter_id: UUID | None = None

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str) -> str:
        return _clean_reason(value)


class FollowUpUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, min_length=1, max_length=500)
    due_date: date | None = None
    status: FollowUpStatus | None = None

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str | None) -> str | None:
        return None if value is None else _clean_reason(value)

    @model_validator(mode="after")
    def _has_patch(self) -> "FollowUpUpdate":
        if self.reason is None and self.due_date is None and self.status is None:
            raise ValueError("At least one follow-up field must be provided.")
        return self


class FollowUpOut(BaseModel):
    id: UUID
    patient_id: UUID
    encounter_id: UUID | None = None
    lab_result_id: UUID | None = None
    reason: str
    due_date: date
    status: FollowUpStatus
    overdue: bool = False
    created_by: UUID | None = None
    completed_at: Timestamp | None = None
    created_at: Timestamp
    updated_at: Timestamp
