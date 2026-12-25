"""`scheduling` schema models: doctor availability and appointments.

Appointments are scheduling metadata, not clinical records. Cancellation is a
status transition (rows are retained for the record); there is no soft-delete
column. All timestamps are timezone-aware UTC in PostgreSQL; local wall-clock
interpretation uses the configured clinic timezone at the service boundary.
"""
from __future__ import annotations

import uuid
from datetime import datetime, time

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    Time,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.mixins import TimestampMixin

SCHEMA = "scheduling"

APPOINTMENT_STATUSES = (
    "scheduled",
    "confirmed",
    "arrived",
    "in_room",
    "completed",
    "cancelled",
    "no_show",
)
UPCOMING_APPOINTMENT_STATUSES = ("scheduled", "confirmed")
CHECKED_IN_APPOINTMENT_STATUSES = ("arrived", "in_room")


class DoctorSchedule(TimestampMixin, Base):
    """Per-doctor booking defaults."""

    __tablename__ = "doctor_schedule"
    __table_args__ = (
        CheckConstraint(
            "default_duration_minutes BETWEEN 5 AND 240",
            name="ck_doctor_schedule_duration",
        ),
        CheckConstraint(
            "slot_increment_minutes BETWEEN 5 AND 60",
            name="ck_doctor_schedule_increment",
        ),
        {"schema": SCHEMA},
    )

    doctor_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("admin.staff_user.id", ondelete="CASCADE"),
        primary_key=True,
    )
    default_duration_minutes: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=30, server_default="30"
    )
    slot_increment_minutes: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=30, server_default="30"
    )


class WorkingHours(TimestampMixin, Base):
    """One working interval for one weekday (0=Monday ... 6=Sunday)."""

    __tablename__ = "working_hours"
    __table_args__ = (
        CheckConstraint("weekday BETWEEN 0 AND 6", name="ck_working_hours_weekday"),
        CheckConstraint("end_time > start_time", name="ck_working_hours_order"),
        Index("ix_working_hours_doctor_weekday", "doctor_id", "weekday"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.doctor_schedule.doctor_id", ondelete="CASCADE"),
        nullable=False,
    )
    weekday: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    start_time: Mapped[time] = mapped_column(Time, nullable=False)
    end_time: Mapped[time] = mapped_column(Time, nullable=False)


class TimeOff(TimestampMixin, Base):
    """A blocked period (break, day off, vacation) in UTC."""

    __tablename__ = "time_off"
    __table_args__ = (
        CheckConstraint("end_at > start_at", name="ck_time_off_order"),
        Index("ix_time_off_doctor_start", "doctor_id", "start_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.doctor_schedule.doctor_id", ondelete="CASCADE"),
        nullable=False,
    )
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("admin.staff_user.id", ondelete="SET NULL"),
        nullable=True,
    )


class Appointment(TimestampMixin, Base):
    """One doctor/patient appointment. Cancellation is a status, not a delete."""

    __tablename__ = "appointment"
    __table_args__ = (
        CheckConstraint("end_at > start_at", name="ck_appointment_order"),
        CheckConstraint(
            "status IN ('scheduled', 'confirmed', 'arrived', 'in_room', "
            "'completed', 'cancelled', 'no_show')",
            name="ck_appointment_status",
        ),
        Index("ix_appointment_doctor_start", "doctor_id", "start_at"),
        Index("ix_appointment_patient_start", "patient_id", "start_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    patient_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("patients.patient.id", ondelete="RESTRICT"),
        nullable=False,
    )
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("admin.staff_user.id", ondelete="RESTRICT"),
        nullable=False,
    )
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    appointment_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="scheduled", server_default="scheduled"
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Calendar visibility, not record deletion: cancelled appointments are
    # auto-hidden 5 minutes after cancellation, and an Admin may hide one
    # immediately. The row and its audit trail are retained.
    calendar_removed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    # Waiting room / check-in workflow timestamps (nullable for older rows).
    arrived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    roomed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("admin.staff_user.id", ondelete="SET NULL"),
        nullable=True,
    )


# Helpers for service-layer queries (kept next to the model vocabulary).
class AppointmentEvent(Base):
    """Immutable lifecycle event for an appointment.

    Keeps the original/rescheduled times and status transitions that the single
    current appointment row cannot preserve. It intentionally contains no
    clinical notes, patient identifiers, or free-form payloads.
    """

    __tablename__ = "appointment_event"
    __table_args__ = (
        CheckConstraint(
            "event_type IN ('created', 'updated', 'rescheduled', 'status_changed', 'calendar_removed')",
            name="ck_appointment_event_type",
        ),
        CheckConstraint(
            "old_status IS NULL OR old_status IN "
            "('scheduled', 'confirmed', 'arrived', 'in_room', 'completed', "
            "'cancelled', 'no_show')",
            name="ck_appointment_event_old_status",
        ),
        CheckConstraint(
            "new_status IS NULL OR new_status IN "
            "('scheduled', 'confirmed', 'arrived', 'in_room', 'completed', "
            "'cancelled', 'no_show')",
            name="ck_appointment_event_new_status",
        ),
        Index(
            "ix_appointment_event_appointment_created",
            "appointment_id",
            "created_at",
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    appointment_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey(f"{SCHEMA}.appointment.id", ondelete="RESTRICT"),
        nullable=False,
    )
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("admin.staff_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    old_start_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    old_end_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    new_start_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    new_end_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    old_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    new_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


ACTIVE_APPOINTMENT_STATUSES = ("scheduled", "confirmed", "arrived", "in_room")
