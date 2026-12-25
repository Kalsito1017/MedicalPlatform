"""Follow-up / recall workflow service (explicit clinician records only)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.errors import NotFound, ValidationFailed
from app.models.patient import Encounter, FollowUp, Patient

ACTIVE_STATUSES = ("due", "booked")
TERMINAL_STATUSES = ("completed", "cancelled")
DEFAULT_MY_DAY_LIMIT = 10


def clinic_today() -> date:
    return datetime.now(ZoneInfo(get_settings().clinic_timezone)).date()


def is_overdue(row: FollowUp, today: date) -> bool:
    return row.status in ACTIVE_STATUSES and row.due_date < today


def follow_up_payload(row: FollowUp, today: date) -> dict[str, Any]:
    return {
        "id": row.id,
        "patient_id": row.patient_id,
        "encounter_id": row.encounter_id,
        "lab_result_id": row.lab_result_id,
        "reason": row.reason,
        "due_date": row.due_date,
        "status": row.status,
        "overdue": is_overdue(row, today),
        "created_by": row.created_by,
        "completed_at": row.completed_at,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


async def list_follow_ups(
    db: AsyncSession, patient_id: uuid.UUID, *, limit: int, offset: int
) -> tuple[list[FollowUp], int]:
    base = select(FollowUp).where(
        FollowUp.patient_id == patient_id,
        FollowUp.not_deleted(),
    )
    total = (await db.scalar(select(func.count()).select_from(base.subquery()))) or 0
    active_first = case((FollowUp.status.in_(ACTIVE_STATUSES), 0), else_=1)
    rows = list(
        (
            await db.scalars(
                base.order_by(active_first, FollowUp.due_date.asc(), FollowUp.id)
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    return rows, int(total)


async def create_follow_up(
    db: AsyncSession,
    *,
    patient_id: uuid.UUID,
    reason: str,
    due_date: date,
    encounter_id: uuid.UUID | None,
    created_by: uuid.UUID | None,
    lab_result_id: uuid.UUID | None = None,
) -> FollowUp:
    if encounter_id is not None:
        encounter = await db.scalar(
            select(Encounter.id).where(
                Encounter.id == encounter_id,
                Encounter.patient_id == patient_id,
                Encounter.not_deleted(),
            )
        )
        if encounter is None:
            raise ValidationFailed(
                "encounter_id must belong to this patient.",
                details={
                    "fields": [
                        {
                            "loc": "body.encounter_id",
                            "msg": "Unknown encounter for this patient.",
                            "type": "invalid_encounter",
                        }
                    ]
                },
            )
    row = FollowUp(
        patient_id=patient_id,
        encounter_id=encounter_id,
        lab_result_id=lab_result_id,
        reason=reason,
        due_date=due_date,
        status="due",
        created_by=created_by,
    )
    db.add(row)
    await db.flush()
    await db.refresh(row)
    return row


async def get_follow_up(
    db: AsyncSession, *, patient_id: uuid.UUID, follow_up_id: uuid.UUID
) -> FollowUp | None:
    return await db.scalar(
        select(FollowUp).where(
            FollowUp.id == follow_up_id,
            FollowUp.patient_id == patient_id,
            FollowUp.not_deleted(),
        )
    )


async def update_follow_up(
    db: AsyncSession,
    *,
    patient_id: uuid.UUID,
    follow_up_id: uuid.UUID,
    reason: str | None,
    due_date: date | None,
    status: str | None,
    actor_id: uuid.UUID | None,
) -> FollowUp:
    row = await get_follow_up(db, patient_id=patient_id, follow_up_id=follow_up_id)
    if row is None:
        raise NotFound()
    if reason is not None:
        row.reason = reason
    if due_date is not None:
        row.due_date = due_date
    if status is not None and status != row.status:
        row.status = status
        if status == "completed":
            row.completed_at = datetime.now(timezone.utc)
            row.completed_by = actor_id
        else:
            row.completed_at = None
            row.completed_by = None
    await db.flush()
    await db.refresh(row)
    return row


async def my_day_follow_ups(
    db: AsyncSession,
    *,
    user_id: uuid.UUID | None,
    scope: str,
    today: date,
    limit: int = DEFAULT_MY_DAY_LIMIT,
) -> dict[str, Any]:
    conditions = [
        FollowUp.not_deleted(),
        FollowUp.status.in_(ACTIVE_STATUSES),
    ]
    if scope != "clinic":
        if user_id is None:
            return {"items": [], "active_count": 0, "overdue_count": 0}
        conditions.append(FollowUp.created_by == user_id)
    count_row = (
        await db.execute(
            select(
                func.count(),
                func.count().filter(FollowUp.due_date < today),
            ).where(*conditions)
        )
    ).one()
    overdue_first = case((FollowUp.due_date < today, 0), else_=1)
    rows = (
        await db.execute(
            select(FollowUp, Patient.display_name, Patient.mrn)
            .join(Patient, Patient.id == FollowUp.patient_id)
            .where(*conditions, Patient.not_deleted())
            .order_by(overdue_first, FollowUp.due_date.asc(), FollowUp.id)
            .limit(limit)
        )
    ).all()
    return {
        "items": [
            {
                "id": row.id,
                "patient_id": row.patient_id,
                "patient_display_name": name,
                "patient_mrn": mrn,
                "reason": row.reason,
                "due_date": row.due_date.isoformat(),
                "status": row.status,
                "overdue": is_overdue(row, today),
            }
            for row, name, mrn in rows
        ],
        "active_count": int(count_row[0] or 0),
        "overdue_count": int(count_row[1] or 0),
    }
