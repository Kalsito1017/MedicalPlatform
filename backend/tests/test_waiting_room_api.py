"""Waiting room / check-in flow API tests."""
from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.scheduling import Appointment
from conftest import audit_rows, csrf_headers

CLINIC = ZoneInfo("Europe/Sofia")
WAITING = "/api/v1/appointments/waiting-room"


def _today_local() -> datetime:
    return datetime.now(CLINIC)


def _local(day, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=CLINIC).astimezone(timezone.utc)


@pytest.mark.postgres
async def test_waiting_room_clinic_wide_scope_and_check_in_room_complete_flow(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",), display_name="Waiting Doctor")
    other_doctor = await make_user(roles=("doctor",), display_name="Other Waiting Doctor")
    nurse = await make_user(roles=("nurse",), display_name="Waiting Nurse")
    admin = await make_user(roles=("clinical_admin",), display_name="Waiting Admin")
    doctor_client = await auth_client(doctor)
    other_client = await auth_client(other_doctor)
    nurse_client = await auth_client(nurse)
    admin_client = await auth_client(admin)
    day = _today_local().date()
    start = _local(day, 9)
    other_start = _local(day, 10)
    past_start = _local(day, 7)
    past_end = _local(day, 7, 30)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        own = Appointment(
            patient_id=clinical_data.patient_id,
            doctor_id=doctor.id,
            start_at=start,
            end_at=start + timedelta(minutes=30),
            appointment_type="Consultation",
            status="scheduled",
        )
        other = Appointment(
            patient_id=clinical_data.empty_patient_id,
            doctor_id=other_doctor.id,
            start_at=other_start,
            end_at=other_start + timedelta(minutes=30),
            appointment_type="Follow-up Visit",
            status="scheduled",
        )
        past_arrived = Appointment(
            patient_id=clinical_data.patient_id,
            doctor_id=doctor.id,
            start_at=past_start,
            end_at=past_end,
            appointment_type="Urgent Consultation",
            status="arrived",
            arrived_at=past_start - timedelta(minutes=5),
        )
        db.add_all([own, other, past_arrived])
        await db.commit()
        own_id = own.id
        other_id = other.id
        past_id = past_arrived.id

    # Doctor: own calendar only.
    own_room = await doctor_client.get(WAITING)
    assert own_room.status_code == 200, own_room.text
    body = own_room.json()
    own_ids = {item["id"] for item in body["items"]}
    assert str(own_id) in own_ids and str(past_id) in own_ids
    assert str(other_id) not in own_ids
    assert body["counts"]["scheduled"] == 1
    assert body["counts"]["arrived"] == 1
    denied_scope = await doctor_client.get(WAITING, params={"doctor_id": str(other_doctor.id)})
    assert denied_scope.status_code == 403

    # Nurse/Admin: clinic-wide all doctors by default, optional doctor filter.
    nurse_room = await nurse_client.get(WAITING)
    assert nurse_room.status_code == 200, nurse_room.text
    nurse_ids = {item["id"] for item in nurse_room.json()["items"]}
    assert {str(own_id), str(other_id), str(past_id)} <= nurse_ids
    filtered = await nurse_client.get(WAITING, params={"doctor_id": str(other_doctor.id)})
    assert filtered.status_code == 200
    assert {item["id"] for item in filtered.json()["items"]} == {str(other_id)}
    admin_room = await admin_client.get(WAITING)
    assert admin_room.status_code == 200
    assert {str(own_id), str(other_id), str(past_id)} <= {
        item["id"] for item in admin_room.json()["items"]
    }

    # Rooming requires check-in first.
    too_early = await nurse_client.post(
        f"/api/v1/appointments/{own_id}/room", headers=csrf_headers(nurse_client)
    )
    assert too_early.status_code == 409

    # Nurse checks in another doctor's scheduled appointment (clinic-wide write scope).
    checked_in = await nurse_client.post(
        f"/api/v1/appointments/{other_id}/check-in", headers=csrf_headers(nurse_client)
    )
    assert checked_in.status_code == 200, checked_in.text
    assert checked_in.json()["status"] == "arrived"
    assert checked_in.json()["arrived_at"] is not None
    again = await nurse_client.post(
        f"/api/v1/appointments/{other_id}/check-in", headers=csrf_headers(nurse_client)
    )
    assert again.status_code == 200
    assert again.json()["arrived_at"] == checked_in.json()["arrived_at"]

    roomed = await nurse_client.post(
        f"/api/v1/appointments/{other_id}/room", headers=csrf_headers(nurse_client)
    )
    assert roomed.status_code == 200, roomed.text
    assert roomed.json()["status"] == "in_room"
    assert roomed.json()["roomed_at"] is not None
    assert (
        await nurse_client.post(
            f"/api/v1/appointments/{other_id}/check-in", headers=csrf_headers(nurse_client)
        )
    ).status_code == 409

    # Rescheduling is blocked once checked in; completion is allowed.
    reschedule = await other_client.patch(
        f"/api/v1/appointments/{other_id}",
        json={"start_at": _local(day, 11).isoformat()},
        headers=csrf_headers(other_client),
    )
    assert reschedule.status_code == 409
    completed = await other_client.patch(
        f"/api/v1/appointments/{other_id}",
        json={"status": "completed"},
        headers=csrf_headers(other_client),
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()["status"] == "completed"

    # Arrived visit past its scheduled end remains visible in the waiting room and
    # in active calendar reads until completed/cancelled.
    assert str(past_id) in {
        item["id"] for item in (await doctor_client.get(WAITING)).json()["items"]
    }
    active = await doctor_client.get(
        "/api/v1/appointments",
        params={
            "start": _local(day, 0).isoformat(),
            "end": _local(day + timedelta(days=1), 0).isoformat(),
        },
    )
    assert active.status_code == 200, active.text
    assert str(past_id) in {item["id"] for item in active.json()["items"]}

    cancelled = await nurse_client.post(
        f"/api/v1/appointments/{past_id}/cancel", headers=csrf_headers(nurse_client)
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"

    assert await audit_rows(action="appointment.check_in", resource_id=str(other_id))
    assert await audit_rows(action="appointment.room", resource_id=str(other_id))

    # Clinic policy can disable nurse write; view remains clinic-wide.
    disabled = await admin_client.put(
        "/api/v1/staff/permission-policy/nurse/appointment:write",
        json={"enabled": False},
        headers=csrf_headers(admin_client),
    )
    assert disabled.status_code == 200
    try:
        denied = await nurse_client.post(
            f"/api/v1/appointments/{own_id}/check-in", headers=csrf_headers(nurse_client)
        )
        assert denied.status_code == 403
        assert (await nurse_client.get(WAITING)).status_code == 200
    finally:
        enabled = await admin_client.put(
            "/api/v1/staff/permission-policy/nurse/appointment:write",
            json={"enabled": True},
            headers=csrf_headers(admin_client),
        )
        assert enabled.status_code == 200
