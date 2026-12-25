"""Unified patient timeline read model (merges existing authorized sources)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ValidationFailed
from app.models.admin import StaffUser
from app.models.lab import LabResult
from app.models.medication import Prescription
from app.models.patient import ClinicalNote, Encounter, FollowUp, LabReview
from app.models.scheduling import Appointment
from app.services import labs as labs_service

ALL_KINDS: tuple[str, ...] = (
    "encounter",
    "lab",
    "prescription",
    "followup",
    "appointment",
    "note",
)
KIND_PERMISSIONS: dict[str, str] = {
    "encounter": "patient:read",
    "lab": "lab:read",
    "prescription": "prescription:read",
    "followup": "followup:read",
    "appointment": "appointment:read",
    "note": "patient:read",
}
MAX_RANGE_DAYS = 366


def _flag(value: Decimal | None, ref_low: Decimal | None, ref_high: Decimal | None) -> str:
    if value is None:
        return "unclassified"
    if ref_high is not None and value > ref_high:
        return "high"
    if ref_low is not None and value < ref_low:
        return "low"
    if ref_low is not None or ref_high is not None:
        return "normal"
    return "unclassified"


def _day_bounds(
    from_date: date | None, to_date: date | None
) -> tuple[datetime | None, datetime | None]:
    if from_date is not None and to_date is not None and from_date > to_date:
        raise ValidationFailed("from_date must be on or before to_date.")
    if from_date is not None and to_date is not None:
        span = (to_date - from_date).days
        if span > MAX_RANGE_DAYS:
            raise ValidationFailed(
                f"The timeline range may not exceed {MAX_RANGE_DAYS} days."
            )
    start = labs_service.clinic_day_start(from_date) if from_date is not None else None
    end = (
        labs_service.clinic_day_start(to_date + timedelta(days=1))
        if to_date is not None
        else None
    )
    return start, end


def _range(column, start: datetime | None, end: datetime | None) -> list[Any]:
    clauses: list[Any] = []
    if start is not None:
        clauses.append(column >= start)
    if end is not None:
        clauses.append(column < end)
    return clauses


async def _encounter_events(
    db: AsyncSession,
    patient_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    author = StaffUser
    conditions = [
        Encounter.patient_id == patient_id,
        Encounter.not_deleted(),
        *_range(Encounter.occurred_at, start, end),
    ]
    total = int(
        await db.scalar(select(func.count()).select_from(Encounter).where(*conditions)) or 0
    )
    rows = (
        await db.execute(
            select(Encounter, author.display_name)
            .outerjoin(author, author.id == Encounter.practitioner_id)
            .where(*conditions)
            .order_by(Encounter.occurred_at.desc(), Encounter.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = []
    for row, practitioner in rows:
        summary = (row.summary or "").strip()
        items.append(
            {
                "kind": "encounter",
                "id": row.id,
                "patient_id": row.patient_id,
                "occurred_at": row.occurred_at,
                "date_precision": "datetime",
                "title": row.encounter_type or "Encounter",
                "subtitle": (summary[:300] + ("…" if len(summary) > 300 else "")) if summary else None,
                "encounter_type": row.encounter_type,
                "author_display_name": practitioner,
            }
        )
    return items, total


async def _lab_events(
    db: AsyncSession,
    patient_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    conditions = [
        LabResult.patient_id == patient_id,
        LabResult.not_deleted(),
        *_range(LabResult.collected_at, start, end),
    ]
    total = int(
        await db.scalar(select(func.count()).select_from(LabResult).where(*conditions)) or 0
    )
    rows = (
        await db.execute(
            select(LabResult, LabReview, FollowUp)
            .outerjoin(LabReview, LabReview.lab_result_id == LabResult.id)
            .outerjoin(
                FollowUp,
                (FollowUp.id == LabReview.follow_up_id) & FollowUp.not_deleted(),
            )
            .where(*conditions)
            .order_by(LabResult.collected_at.desc(), LabResult.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = []
    for row, review, follow_up in rows:
        flag = _flag(row.value_num, row.ref_low, row.ref_high)
        abnormal = flag in ("high", "low")
        review_status = (review.status if review is not None else "open") if abnormal else None
        items.append(
            {
                "kind": "lab",
                "id": row.id,
                "patient_id": row.patient_id,
                "occurred_at": row.collected_at,
                "date_precision": "datetime",
                "title": row.test_name,
                "subtitle": row.test_code,
                "status": flag,
                "lab_test_code": row.test_code,
                "lab_test_name": row.test_name,
                "lab_value_num": row.value_num,
                "lab_value_text": row.value_text,
                "lab_unit": row.unit,
                "lab_ref_low": row.ref_low,
                "lab_ref_high": row.ref_high,
                "lab_flag": flag,
                "lab_review_status": review_status,
                "lab_follow_up_status": follow_up.status if follow_up is not None else None,
            }
        )
    return items, total


async def _prescription_events(
    db: AsyncSession,
    patient_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    conditions = [Prescription.patient_id == patient_id, Prescription.not_deleted()]
    if start is not None:
        conditions.append(Prescription.start_date >= start.date())
    if end is not None:
        conditions.append(Prescription.start_date < end.date())
    total = int(
        await db.scalar(select(func.count()).select_from(Prescription).where(*conditions)) or 0
    )
    rows = (
        await db.scalars(
            select(Prescription)
            .where(*conditions)
            .order_by(Prescription.start_date.desc(), Prescription.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = []
    for row in rows:
        subtitle = " · ".join(
            part
            for part in (
                (
                    f"{row.dose_amount} {row.dose_unit}"
                    if row.dose_amount is not None and row.dose_unit
                    else row.dose_unit
                ),
                row.route,
                row.frequency,
            )
            if part
        )
        items.append(
            {
                "kind": "prescription",
                "id": row.id,
                "patient_id": row.patient_id,
                "occurred_at": labs_service.clinic_day_start(row.start_date),
                "date_precision": "date",
                "title": row.medication_name,
                "subtitle": subtitle or None,
                "status": row.status,
                "medication_name": row.medication_name,
                "dose_amount": row.dose_amount,
                "dose_unit": row.dose_unit,
                "route": row.route,
                "frequency": row.frequency,
            }
        )
    return items, total


async def _followup_events(
    db: AsyncSession,
    patient_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    conditions = [
        FollowUp.patient_id == patient_id,
        FollowUp.not_deleted(),
        *_range(FollowUp.created_at, start, end),
    ]
    total = int(
        await db.scalar(select(func.count()).select_from(FollowUp).where(*conditions)) or 0
    )
    rows = (
        await db.scalars(
            select(FollowUp)
            .where(*conditions)
            .order_by(FollowUp.created_at.desc(), FollowUp.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = [
        {
            "kind": "followup",
            "id": row.id,
            "patient_id": row.patient_id,
            "occurred_at": row.created_at,
            "date_precision": "datetime",
            "title": row.reason,
            "status": row.status,
            "follow_up_due_date": row.due_date,
            "lab_result_id": row.lab_result_id,
        }
        for row in rows
    ]
    return items, total


async def _appointment_events(
    db: AsyncSession,
    patient_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    conditions = [
        Appointment.patient_id == patient_id,
        *_range(Appointment.start_at, start, end),
    ]
    total = int(
        await db.scalar(select(func.count()).select_from(Appointment).where(*conditions)) or 0
    )
    rows = (
        await db.execute(
            select(Appointment, StaffUser.display_name)
            .outerjoin(StaffUser, StaffUser.id == Appointment.doctor_id)
            .where(*conditions)
            .order_by(Appointment.start_at.desc(), Appointment.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = []
    for row, doctor in rows:
        items.append(
            {
                "kind": "appointment",
                "id": row.id,
                "patient_id": row.patient_id,
                "occurred_at": row.start_at,
                "date_precision": "datetime",
                "title": row.appointment_type or "Appointment",
                "subtitle": doctor,
                "status": row.status,
                "doctor_display_name": doctor,
                "appointment_type": row.appointment_type,
            }
        )
    return items, total


async def _note_events(
    db: AsyncSession,
    patient_id: uuid.UUID,
    start: datetime | None,
    end: datetime | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    conditions = [
        ClinicalNote.patient_id == patient_id,
        ClinicalNote.not_deleted(),
        *_range(ClinicalNote.created_at, start, end),
    ]
    total = int(
        await db.scalar(select(func.count()).select_from(ClinicalNote).where(*conditions)) or 0
    )
    rows = (
        await db.execute(
            select(ClinicalNote, StaffUser.display_name)
            .outerjoin(StaffUser, StaffUser.id == ClinicalNote.author_id)
            .where(*conditions)
            .order_by(ClinicalNote.created_at.desc(), ClinicalNote.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = []
    for row, author in rows:
        items.append(
            {
                "kind": "note",
                "id": row.id,
                "patient_id": row.patient_id,
                "occurred_at": row.created_at,
                "date_precision": "datetime",
                "title": row.note_type,
                "subtitle": author,
                "note_type": row.note_type,
                "author_display_name": author,
            }
        )
    return items, total


_LOADERS = {
    "encounter": _encounter_events,
    "lab": _lab_events,
    "prescription": _prescription_events,
    "followup": _followup_events,
    "appointment": _appointment_events,
    "note": _note_events,
}


async def list_timeline(
    db: AsyncSession,
    patient_id: uuid.UUID,
    *,
    allowed_kinds: tuple[str, ...],
    requested_kinds: tuple[str, ...] | None,
    from_date: date | None,
    to_date: date | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    if requested_kinds is not None:
        unknown = set(requested_kinds) - set(ALL_KINDS)
        if unknown:
            raise ValidationFailed("Unknown timeline type filter.")
    start, end = _day_bounds(from_date, to_date)
    kinds = [kind for kind in ALL_KINDS if kind in allowed_kinds]
    if requested_kinds is not None:
        kinds = [kind for kind in kinds if kind in set(requested_kinds)]
    if not kinds:
        return [], 0

    # Each source contributes its top offset+limit events; merging those sets
    # is exact for the global top offset+limit page.
    fetch_limit = limit + offset
    merged: list[dict[str, Any]] = []
    total = 0
    for kind in kinds:
        items, count = await _LOADERS[kind](
            db, patient_id, start, end, fetch_limit, 0
        )
        total += count
        merged.extend(items)

    def sort_key(item: dict[str, Any]):
        return (
            item["occurred_at"],
            str(item["kind"]),
            str(item["id"]),
        )

    merged.sort(key=sort_key, reverse=True)
    return merged[offset : offset + limit], total


async def get_note(
    db: AsyncSession, patient_id: uuid.UUID, note_id: uuid.UUID
) -> tuple[ClinicalNote, str | None] | None:
    row = (
        await db.execute(
            select(ClinicalNote, StaffUser.display_name)
            .outerjoin(StaffUser, StaffUser.id == ClinicalNote.author_id)
            .where(
                ClinicalNote.id == note_id,
                ClinicalNote.patient_id == patient_id,
                ClinicalNote.not_deleted(),
            )
        )
    ).first()
    if row is None:
        return None
    return row[0], row[1]
