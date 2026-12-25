"""Lab review inbox workflow service (abnormal numeric results only)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.errors import Conflict, NotFound, ValidationFailed
from app.models.admin import StaffUser
from app.models.lab import LabResult
from app.models.patient import FollowUp, LabReview, Patient
from app.services import follow_ups as follow_ups_service
from app.services import labs as labs_service
from app.services import appointments as appointments_service

ALLOWED_STATUS_FILTERS = (
    "active",
    "all",
    "open",
    "acknowledged",
    "followed_up",
    "reviewed",
)
ALLOWED_FLAGS = ("high", "low")
ALLOWED_SORTS = ("newest", "oldest")
COUNT_KEYS = ("open", "acknowledged", "followed_up", "reviewed")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _search_pattern(term: str) -> str:
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _lab_conditions(
    *,
    status: str,
    assigned_to: uuid.UUID | None,
    flag: str | None,
    test_code: str | None,
    from_date: date | None,
    to_date: date | None,
    q: str | None,
) -> list[Any]:
    conditions: list[Any] = [
        LabResult.not_deleted(),
        Patient.not_deleted(),
        LabResult.value_num.is_not(None),
        labs_service.abnormal_condition(),
    ]
    if status != "all":
        if status == "active":
            conditions.append(
                or_(LabReview.status.is_(None), LabReview.status != "reviewed")
            )
        elif status == "open":
            conditions.append(or_(LabReview.status.is_(None), LabReview.status == "open"))
        else:
            conditions.append(LabReview.status == status)
    if assigned_to is not None:
        conditions.append(LabReview.assigned_to == assigned_to)
    if flag == "high":
        conditions.append(
            and_(LabResult.ref_high.is_not(None), LabResult.value_num > LabResult.ref_high)
        )
    elif flag == "low":
        conditions.append(
            and_(LabResult.ref_low.is_not(None), LabResult.value_num < LabResult.ref_low)
        )
    if test_code:
        conditions.append(LabResult.test_code == test_code)
    if from_date is not None:
        conditions.append(LabResult.collected_at >= labs_service.clinic_day_start(from_date))
    if to_date is not None:
        conditions.append(
            LabResult.collected_at
            < labs_service.clinic_day_start(to_date + timedelta(days=1))
        )
    if q:
        pattern = _search_pattern(q)
        conditions.append(
            or_(
                Patient.display_name.ilike(pattern, escape="\\"),
                Patient.mrn.ilike(pattern, escape="\\"),
            )
        )
    return conditions


def _item_payload(
    lab: LabResult,
    patient: Patient,
    review: LabReview | None,
    follow_up: FollowUp | None,
    assigned_name: str | None,
    reviewed_name: str | None,
    extras: dict[str, Any],
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "lab_result_id": lab.id,
        "patient_id": patient.id,
        "patient_display_name": patient.display_name,
        "patient_mrn": patient.mrn,
        "test_code": lab.test_code,
        "test_name": lab.test_name,
        "value_num": lab.value_num,
        "value_text": lab.value_text,
        "unit": lab.unit,
        "ref_low": lab.ref_low,
        "ref_high": lab.ref_high,
        "collected_at": lab.collected_at,
        "review_status": review.status if review is not None else "open",
        "assigned_to": review.assigned_to if review is not None else None,
        "assigned_to_display_name": assigned_name,
        "acknowledged_at": review.acknowledged_at if review is not None else None,
        "follow_up_id": review.follow_up_id if review is not None else None,
        "follow_up_status": follow_up.status if follow_up is not None else None,
        "follow_up_due_date": follow_up.due_date if follow_up is not None else None,
        "follow_up_reason": follow_up.reason if follow_up is not None else None,
        "reviewed_at": review.reviewed_at if review is not None else None,
        "reviewed_by": review.reviewed_by if review is not None else None,
        "reviewed_by_display_name": reviewed_name,
    }
    payload.update(extras)
    return payload


def _select_columns():
    assigned_user = aliased(StaffUser)
    reviewed_user = aliased(StaffUser)
    stmt = (
        select(
            LabResult,
            Patient,
            LabReview,
            FollowUp,
            assigned_user.display_name.label("assigned_name"),
            reviewed_user.display_name.label("reviewed_name"),
        )
        .join(Patient, Patient.id == LabResult.patient_id)
        .outerjoin(LabReview, LabReview.lab_result_id == LabResult.id)
        .outerjoin(
            FollowUp,
            and_(FollowUp.id == LabReview.follow_up_id, FollowUp.not_deleted()),
        )
        .outerjoin(assigned_user, assigned_user.id == LabReview.assigned_to)
        .outerjoin(reviewed_user, reviewed_user.id == LabReview.reviewed_by)
    )
    return stmt, assigned_user, reviewed_user


async def list_lab_reviews(
    db: AsyncSession,
    *,
    status: str = "active",
    assigned_to: uuid.UUID | None = None,
    flag: str | None = None,
    test_code: str | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    query: str | None = None,
    sort: str = "newest",
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int, dict[str, int]]:
    if status not in ALLOWED_STATUS_FILTERS:
        raise ValidationFailed("Unknown lab review status filter.")
    if flag is not None and flag not in ALLOWED_FLAGS:
        raise ValidationFailed("flag must be high or low.")
    if sort not in ALLOWED_SORTS:
        raise ValidationFailed("sort must be newest or oldest.")
    if from_date is not None and to_date is not None and from_date > to_date:
        raise ValidationFailed("from_date must be on or before to_date.")
    if test_code is not None and len(test_code) > 32:
        raise ValidationFailed("test_code is too long.")
    search = query.strip() if query else None
    if search is not None and len(search) > 100:
        raise ValidationFailed("query is too long.")

    conditions = _lab_conditions(
        status=status,
        assigned_to=assigned_to,
        flag=flag,
        test_code=test_code,
        from_date=from_date,
        to_date=to_date,
        q=search,
    )
    count_conditions = _lab_conditions(
        status="all",
        assigned_to=assigned_to,
        flag=flag,
        test_code=test_code,
        from_date=from_date,
        to_date=to_date,
        q=search,
    )

    stmt, _, _ = _select_columns()
    order = (
        (LabResult.collected_at.asc(), LabResult.id.asc())
        if sort == "oldest"
        else (LabResult.collected_at.desc(), LabResult.id.asc())
    )
    stmt = stmt.where(*conditions).order_by(*order)
    total = int(
        (
            await db.scalar(
                select(func.count())
                .select_from(LabResult)
                .join(Patient, Patient.id == LabResult.patient_id)
                .outerjoin(LabReview, LabReview.lab_result_id == LabResult.id)
                .where(*conditions)
            )
        )
        or 0
    )
    rows = (await db.execute(stmt.limit(limit).offset(offset))).all()
    labs = [row[0] for row in rows]
    extras = await labs_service.lab_result_extras(db, None, labs)
    items = [
        _item_payload(
            row[0],
            row[1],
            row[2],
            row[3],
            row[4],
            row[5],
            extras.get(row[0].id, {}),
        )
        for row in rows
    ]

    status_expr = func.coalesce(LabReview.status, "open")
    count_rows = (
        await db.execute(
            select(status_expr.label("status"), func.count().label("count"))
            .select_from(LabResult)
            .join(Patient, Patient.id == LabResult.patient_id)
            .outerjoin(LabReview, LabReview.lab_result_id == LabResult.id)
            .where(*count_conditions)
            .group_by(status_expr)
        )
    ).all()
    counts = {key: 0 for key in COUNT_KEYS}
    for status_key, count in count_rows:
        if str(status_key) in counts:
            counts[str(status_key)] = int(count)
    return items, total, counts


async def get_lab_review_item(
    db: AsyncSession, lab_result_id: uuid.UUID
) -> dict[str, Any] | None:
    stmt, _, _ = _select_columns()
    row = (await db.execute(stmt.where(LabResult.id == lab_result_id))).first()
    if row is None:
        return None
    extras = await labs_service.lab_result_extras(db, None, [row[0]])
    return _item_payload(
        row[0],
        row[1],
        row[2],
        row[3],
        row[4],
        row[5],
        extras.get(row[0].id, {}),
    )


async def get_abnormal_lab(
    db: AsyncSession, lab_result_id: uuid.UUID
) -> tuple[LabResult, Patient]:
    row = (
        await db.execute(
            select(LabResult, Patient)
            .join(Patient, Patient.id == LabResult.patient_id)
            .where(
                LabResult.id == lab_result_id,
                LabResult.not_deleted(),
                Patient.not_deleted(),
            )
        )
    ).first()
    if row is None:
        raise NotFound()
    lab, patient = row
    if not labs_service.is_abnormal(lab.value_num, lab.ref_low, lab.ref_high):
        raise ValidationFailed("Only abnormal lab results can be reviewed.")
    return lab, patient


async def _ensure_review_row(
    db: AsyncSession, *, lab_result_id: uuid.UUID, actor_id: uuid.UUID | None
) -> LabReview:
    await db.execute(
        pg_insert(LabReview)
        .values(
            lab_result_id=lab_result_id,
            status="open",
            created_by=actor_id,
        )
        .on_conflict_do_nothing(index_elements=["lab_result_id"])
    )
    row = await db.scalar(
        select(LabReview)
        .where(LabReview.lab_result_id == lab_result_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:  # pragma: no cover - insert/select invariant
        raise NotFound()
    return row


async def acknowledge_lab(
    db: AsyncSession, *, lab_result_id: uuid.UUID, actor_id: uuid.UUID | None
) -> None:
    await get_abnormal_lab(db, lab_result_id)
    row = await _ensure_review_row(db, lab_result_id=lab_result_id, actor_id=actor_id)
    if row.acknowledged_at is None:
        row.acknowledged_by = actor_id
        row.acknowledged_at = _now()
    if row.status == "open":
        row.status = "acknowledged"
    await db.flush()


async def assign_lab(
    db: AsyncSession,
    *,
    lab_result_id: uuid.UUID,
    doctor_id: uuid.UUID,
    actor_id: uuid.UUID | None,
) -> None:
    try:
        await appointments_service.ensure_doctor(db, doctor_id)
    except NotFound:
        raise ValidationFailed(
            "doctor_id must identify an active doctor.",
            details={
                "fields": [
                    {
                        "loc": "body.doctor_id",
                        "msg": "Unknown or inactive doctor.",
                        "type": "invalid_doctor",
                    }
                ]
            },
        ) from None
    await get_abnormal_lab(db, lab_result_id)
    row = await _ensure_review_row(db, lab_result_id=lab_result_id, actor_id=actor_id)
    if row.status == "reviewed":
        raise Conflict("Reviewed lab results cannot be reassigned.")
    row.assigned_to = doctor_id
    await db.flush()


async def create_linked_follow_up(
    db: AsyncSession,
    *,
    lab_result_id: uuid.UUID,
    reason: str,
    due_date: date,
    actor_id: uuid.UUID | None,
) -> FollowUp:
    lab, _patient = await get_abnormal_lab(db, lab_result_id)
    row = await _ensure_review_row(db, lab_result_id=lab_result_id, actor_id=actor_id)
    if row.status == "reviewed":
        raise Conflict("Reviewed lab results cannot be modified.")
    if row.follow_up_id is not None:
        linked = await db.scalar(
            select(FollowUp).where(
                FollowUp.id == row.follow_up_id, FollowUp.not_deleted()
            )
        )
        if linked is not None and linked.status != "cancelled":
            raise Conflict("This lab result already has an active linked follow-up.")
    follow_up = await follow_ups_service.create_follow_up(
        db,
        patient_id=lab.patient_id,
        reason=reason,
        due_date=due_date,
        encounter_id=None,
        created_by=actor_id,
        lab_result_id=lab.id,
    )
    row.follow_up_id = follow_up.id
    row.status = "followed_up"
    row.reviewed_by = None
    row.reviewed_at = None
    await db.flush()
    return follow_up


async def review_lab(
    db: AsyncSession, *, lab_result_id: uuid.UUID, actor_id: uuid.UUID | None
) -> None:
    await get_abnormal_lab(db, lab_result_id)
    row = await _ensure_review_row(db, lab_result_id=lab_result_id, actor_id=actor_id)
    if row.status == "reviewed":
        return
    if row.status != "followed_up" or row.follow_up_id is None:
        raise Conflict("Link a follow-up before marking this lab reviewed.")
    linked = await db.scalar(
        select(FollowUp).where(
            FollowUp.id == row.follow_up_id, FollowUp.not_deleted()
        )
    )
    if linked is None or linked.status == "cancelled":
        raise Conflict("The linked follow-up is cancelled; link a new follow-up before review.")
    row.status = "reviewed"
    row.reviewed_by = actor_id
    row.reviewed_at = _now()
    await db.flush()
