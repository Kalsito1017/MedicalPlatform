"""Lab-review inbox schemas (workflow state, not clinical interpretation)."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.common import Timestamp
from app.schemas.follow_up import _clean_reason

LabReviewStatus = Literal["open", "acknowledged", "followed_up", "reviewed"]


class LabReviewCountsOut(BaseModel):
    open: int = Field(ge=0)
    acknowledged: int = Field(ge=0)
    followed_up: int = Field(ge=0)
    reviewed: int = Field(ge=0)


class LabReviewItemOut(BaseModel):
    lab_result_id: UUID
    patient_id: UUID
    patient_display_name: str
    patient_mrn: str
    test_code: str
    test_name: str
    value_num: Decimal | None = None
    value_text: str | None = None
    unit: str | None = None
    ref_low: Decimal | None = None
    ref_high: Decimal | None = None
    collected_at: Timestamp
    flag: Literal["high", "low", "normal", "unclassified"] = "unclassified"
    previous_value_num: Decimal | None = None
    previous_collected_at: Timestamp | None = None
    change_abs: Decimal | None = None
    change_pct: Decimal | None = None
    review_status: LabReviewStatus = "open"
    assigned_to: UUID | None = None
    assigned_to_display_name: str | None = None
    acknowledged_at: Timestamp | None = None
    follow_up_id: UUID | None = None
    follow_up_status: str | None = None
    follow_up_due_date: date | None = None
    follow_up_reason: str | None = None
    reviewed_at: Timestamp | None = None
    reviewed_by: UUID | None = None
    reviewed_by_display_name: str | None = None


class LabReviewPageOut(BaseModel):
    items: list[LabReviewItemOut] = Field(default_factory=list)
    total: int = Field(ge=0)
    limit: int = Field(ge=1, le=100)
    offset: int = Field(ge=0)
    counts: LabReviewCountsOut


class LabReviewDoctorOut(BaseModel):
    id: UUID
    display_name: str


class LabReviewDoctorListOut(BaseModel):
    items: list[LabReviewDoctorOut] = Field(default_factory=list)


class LabReviewAssignRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    doctor_id: UUID


class LabReviewFollowUpCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=500)
    due_date: date

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str) -> str:
        return _clean_reason(value)
