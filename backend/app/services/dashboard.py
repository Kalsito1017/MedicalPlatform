"""My Day aggregate read model.

One bounded endpoint for the operational dashboard. All identity comes from the
verified principal. Doctors see their own calendar; Nurse/Admin get the
clinic-wide appointment scope. Messages are always caller-private and AI jobs are
always owner-scoped. Follow-ups come only from explicit ``patients.follow_up``
records, never inferred from visits, labs or AI.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, time, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.authorization.policy import Principal, principal_has_permission
from app.models.admin import Message, StaffUser
from app.schemas.dashboard import (
    MyDayAiActivityOut,
    MyDayAiJobOut,
    MyDayAppointmentCountsOut,
    MyDayAppointmentOut,
    MyDayAppointmentsOut,
    MyDayFollowUpOut,
    MyDayFollowUpsOut,
    MyDayMessagesOut,
    MyDayOut,
    MyDayUserOut,
)
from app.services import ai_jobs, appointments as appointments_service, follow_ups as follow_ups_service

logger = logging.getLogger(__name__)

CLINIC_SCOPE_ROLES = {"clinical_admin", "nurse"}


def _clinic_scope(principal: Principal) -> tuple[str, uuid.UUID | None]:
    if CLINIC_SCOPE_ROLES & set(principal.roles):
        return "clinic", None
    return "personal", principal.user_uuid


def _appointment_out(row, *, now: datetime) -> MyDayAppointmentOut:
    appointment, patient_name, patient_mrn, doctor_name = row
    duration = max(1, int((appointment.end_at - appointment.start_at).total_seconds() // 60))
    return MyDayAppointmentOut(
        id=appointment.id,
        patient_id=appointment.patient_id,
        patient_display_name=str(patient_name),
        patient_mrn=str(patient_mrn),
        doctor_id=appointment.doctor_id,
        doctor_display_name=str(doctor_name),
        start_at=appointment.start_at,
        end_at=appointment.end_at,
        duration_minutes=duration,
        appointment_type=appointment.appointment_type,
        status=appointment.status,
        display_status=appointments_service.appointment_display_status(
            appointment.status, appointment.end_at, now=now
        ),
    )


async def build_my_day(
    db: AsyncSession, *, principal: Principal, timezone_name: str
) -> MyDayOut:
    zone = appointments_service.clinic_zone()
    now_local = datetime.now(zone)
    now = datetime.now(timezone.utc)
    day_start = datetime.combine(now_local.date(), time.min, tzinfo=zone).astimezone(timezone.utc)
    day_end = datetime.combine(
        now_local.date() + timedelta(days=1), time.min, tzinfo=zone
    ).astimezone(timezone.utc)
    scope, doctor_id = _clinic_scope(principal)

    user_uuid = principal.user_uuid
    display_name = principal.email or "Staff"
    if user_uuid is not None:
        try:
            async with db.begin_nested():
                found = await db.scalar(
                    select(StaffUser.display_name).where(StaffUser.id == user_uuid)
                )
            if found:
                display_name = str(found)
        except Exception:  # noqa: BLE001 - a display name must not blank the dashboard
            logger.warning("my-day display name lookup failed")

    appointments_available = principal_has_permission(principal, "appointment:read")
    appointment_reason: str | None = None
    if not appointments_available:
        appointment_reason = "Appointment access is not enabled for this account."
    elif scope == "personal" and doctor_id is None:
        appointments_available = False
        appointment_reason = "This account is not linked to a staff calendar."

    day_rows: list = []
    if appointments_available:
        try:
            async with db.begin_nested():
                day_rows = await appointments_service.list_day_appointments(
                    db, start=day_start, end=day_end, doctor_id=doctor_id, limit=200
                )
        except Exception:  # noqa: BLE001 - a section failure must not hide the rest
            logger.warning("my-day day appointments lookup failed")
            appointments_available = False
            appointment_reason = "Today's appointments are temporarily unavailable."

    appointments = [_appointment_out(row, now=now) for row in day_rows]
    counts = MyDayAppointmentCountsOut(
        total=len(appointments),
        upcoming=sum(
            1 for item in appointments
            if item.status in {"scheduled", "confirmed"} and item.end_at > now
        ),
        completed=sum(1 for item in appointments if item.status == "completed"),
        cancelled=sum(1 for item in appointments if item.status == "cancelled"),
        no_show=sum(1 for item in appointments if item.status == "no_show"),
    )

    upcoming_rows: list = []
    recent_rows: list = []
    if appointments_available:
        try:
            async with db.begin_nested():
                upcoming_rows, _ = await appointments_service.list_appointments(
                    db,
                    start=now,
                    end=now + timedelta(days=7),
                    doctor_id=doctor_id,
                    patient_id=None,
                    status=None,
                    limit=50,
                    offset=0,
                )
            # The active-calendar query also keeps recently cancelled rows for
            # the five-minute calendar grace period, and overlaps an in-progress
            # visit. Upcoming means a not-yet-started scheduled/confirmed visit.
            upcoming_rows = [
                row
                for row in upcoming_rows
                if row[0].status in {"scheduled", "confirmed"}
                and row[0].start_at > now
            ][:3]
        except Exception:  # noqa: BLE001
            logger.warning("my-day upcoming appointments lookup failed")
        try:
            # "Recently completed" is bounded to the last 90 clinic days and
            # excludes any future row whose status was set early.
            async with db.begin_nested():
                recent_rows, _ = await appointments_service.list_appointment_history(
                    db,
                    start=now - timedelta(days=90),
                    end=now,
                    doctor_id=doctor_id,
                    patient_id=None,
                    status="completed",
                    visit_type=None,
                    query=None,
                    limit=5,
                    offset=0,
                )
            recent_rows = [row for row in recent_rows if row[0].end_at <= now]
        except Exception:  # noqa: BLE001
            logger.warning("my-day recent completed lookup failed")

    messages = MyDayMessagesOut(
        available=False,
        reason="Message access is not enabled for this account.",
    )
    if principal_has_permission(principal, "message:read") and user_uuid is not None:
        try:
            async with db.begin_nested():
                unread = (
                    await db.scalar(
                        select(func.count())
                        .select_from(Message)
                        .where(Message.recipient_id == user_uuid, Message.read_at.is_(None))
                    )
                ) or 0
            messages = MyDayMessagesOut(available=True, unread_total=int(unread))
        except Exception:  # noqa: BLE001
            logger.warning("my-day message count lookup failed")
            messages = MyDayMessagesOut(
                available=False,
                reason="Unread messages are temporarily unavailable.",
            )

    ai_activity = MyDayAiActivityOut(
        available=False,
        active_count=0,
        completed_unacknowledged=0,
        failed_unacknowledged=0,
    )
    if principal_has_permission(principal, "patient:read") and user_uuid is not None:
        try:
            async with db.begin_nested():
                jobs = await ai_jobs.list_recent_jobs(db, user_id=user_uuid, limit=8)
                active_count, completed_unacknowledged, failed_unacknowledged = (
                    await ai_jobs.job_activity_counts(db, user_id=user_uuid)
                )
            ai_activity = MyDayAiActivityOut(
                available=True,
                active_count=active_count,
                completed_unacknowledged=completed_unacknowledged,
                failed_unacknowledged=failed_unacknowledged,
                items=[
                    MyDayAiJobOut(
                        id=job.id,
                        kind=ai_jobs.job_kind(job),
                        status=job.status,
                        patient_id=job.patient_id,
                        thread_id=job.thread_id,
                        created_at=job.created_at,
                        completed_at=job.completed_at,
                        acknowledged=job.acknowledged_at is not None,
                    )
                    for job in jobs
                ],
            )
        except Exception:  # noqa: BLE001
            logger.warning("my-day AI activity lookup failed")
            ai_activity = MyDayAiActivityOut(
                available=False,
                active_count=0,
                completed_unacknowledged=0,
                failed_unacknowledged=0,
                reason="AI activity is temporarily unavailable.",
            )
    else:
        ai_activity.reason = "AI activity requires patient-record access."

    follow_ups = MyDayFollowUpsOut(available=False, reason="Follow-up access requires patient-record access.")
    if principal_has_permission(principal, "patient:read"):
        try:
            async with db.begin_nested():
                summary = await follow_ups_service.my_day_follow_ups(
                    db,
                    user_id=user_uuid,
                    scope=scope,
                    today=now_local.date(),
                    limit=10,
                )
            follow_ups = MyDayFollowUpsOut(
                available=True,
                active_count=int(summary["active_count"]),
                overdue_count=int(summary["overdue_count"]),
                items=[MyDayFollowUpOut(**item) for item in summary["items"]],
            )
        except Exception:  # noqa: BLE001 - a section failure must not hide the rest
            logger.warning("my-day follow-up lookup failed")
            follow_ups = MyDayFollowUpsOut(
                available=False,
                reason="Follow-up requirements are temporarily unavailable.",
            )

    return MyDayOut(
        current_user=MyDayUserOut(
            id=str(user_uuid) if user_uuid is not None else "",
            display_name=display_name,
            roles=sorted({str(role) for role in principal.roles}),
        ),
        date=now_local.date().isoformat(),
        timezone=timezone_name,
        scope=scope,
        generated_at=now,
        appointments=MyDayAppointmentsOut(
            available=appointments_available,
            reason=appointment_reason,
            counts=counts,
            items=appointments,
        ),
        upcoming_visits=[_appointment_out(row, now=now) for row in upcoming_rows],
        recent_completed=[_appointment_out(row, now=now) for row in recent_rows],
        messages=messages,
        ai_activity=ai_activity,
        follow_ups=follow_ups,
    )
