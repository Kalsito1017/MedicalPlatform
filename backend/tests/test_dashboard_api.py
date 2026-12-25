"""My Day aggregate endpoint tests (permission scoping, counts, honest follow-ups)."""
from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

MY_DAY = "/api/v1/dashboard/my-day"


def _at(day, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=ZoneInfo("Europe/Sofia")).astimezone(
        timezone.utc
    )


@pytest.mark.postgres
async def test_my_day_is_owner_scoped_and_honest_about_followups(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    from app.models.ai import AiJob
    from app.models.admin import Message
    from app.models.scheduling import Appointment

    doctor = await make_user(roles=("doctor",), display_name="Dr My Day")
    other_doctor = await make_user(roles=("doctor",), display_name="Dr Other")
    patient_id = clinical_data.patient_id
    zone = ZoneInfo("Europe/Sofia")
    today = datetime.now(zone).date()
    now = datetime.now(timezone.utc)
    first = _at(today, 9)
    completed = _at(today, 10)
    later = _at(today, 11)
    other = _at(today, 12)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        db.add_all(
            [
                Appointment(
                    patient_id=patient_id,
                    doctor_id=doctor.id,
                    start_at=first,
                    end_at=first + timedelta(minutes=30),
                    appointment_type="Routine consultation",
                    status="completed",
                ),
                Appointment(
                    patient_id=patient_id,
                    doctor_id=doctor.id,
                    start_at=completed,
                    end_at=completed + timedelta(minutes=30),
                    appointment_type="Follow-up Visit",
                    status="scheduled",
                ),
                Appointment(
                    patient_id=patient_id,
                    doctor_id=doctor.id,
                    start_at=later,
                    end_at=later + timedelta(minutes=30),
                    appointment_type="Cancelled visit",
                    status="cancelled",
                ),
                Appointment(
                    patient_id=patient_id,
                    doctor_id=other_doctor.id,
                    start_at=other,
                    end_at=other + timedelta(minutes=30),
                    appointment_type="Other doctor",
                    status="scheduled",
                ),
                Message(
                    sender_id=other_doctor.id,
                    recipient_id=doctor.id,
                    subject="Unread",
                    body="Call the clinic.",
                ),
                Message(
                    sender_id=doctor.id,
                    recipient_id=other_doctor.id,
                    subject="Sent",
                    body="Acknowledged.",
                ),
                AiJob(
                    user_id=doctor.id,
                    patient_id=patient_id,
                    question="Summarize this patient",
                    source="typed",
                    status="running",
                    created_at=now,
                    updated_at=now,
                ),
                AiJob(
                    user_id=doctor.id,
                    question="General query",
                    source="typed",
                    status="completed",
                    answer="done",
                    created_at=now,
                    updated_at=now,
                    completed_at=now,
                ),
                AiJob(
                    user_id=other_doctor.id,
                    question="Other user's job",
                    source="typed",
                    status="running",
                    created_at=now,
                    updated_at=now,
                ),
            ]
        )
        await db.commit()

    client = await auth_client(doctor)
    response = await client.get(MY_DAY)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["current_user"]["display_name"] == "Dr My Day"
    assert body["scope"] == "personal"
    assert body["timezone"] == "Europe/Sofia"
    assert body["follow_ups"]["available"] is True
    assert body["follow_ups"]["active_count"] == 0
    assert body["follow_ups"]["overdue_count"] == 0
    assert body["follow_ups"]["items"] == []

    own_items = body["appointments"]["items"]
    assert all(item["doctor_id"] == str(doctor.id) for item in own_items)
    assert len(own_items) >= 3
    assert body["appointments"]["counts"]["cancelled"] >= 1
    assert body["appointments"]["counts"]["total"] >= 2
    assert body["messages"]["available"] is True
    assert body["messages"]["unread_total"] == 1
    assert body["ai_activity"]["available"] is True
    assert body["ai_activity"]["active_count"] == 1
    assert body["ai_activity"]["completed_unacknowledged"] == 1
    assert len(body["ai_activity"]["items"]) == 2


@pytest.mark.postgres
async def test_my_day_nurse_uses_read_only_clinic_scope(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    from app.models.scheduling import Appointment

    doctor = await make_user(roles=("doctor",), display_name="Dr Clinic")
    other = await make_user(roles=("doctor",), display_name="Dr Second")
    nurse = await make_user(roles=("nurse",), display_name="Nurse My Day")
    zone = ZoneInfo("Europe/Sofia")
    today = datetime.now(zone).date()
    start = _at(today, 13)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        for doctor_id in (doctor.id, other.id):
            db.add(
                Appointment(
                    patient_id=clinical_data.patient_id,
                    doctor_id=doctor_id,
                    start_at=start,
                    end_at=start + timedelta(minutes=30),
                    appointment_type="Clinic view",
                    status="scheduled",
                )
            )
        await db.commit()

    client = await auth_client(nurse)
    response = await client.get(MY_DAY)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["scope"] == "clinic"
    doctor_ids = {item["doctor_id"] for item in body["appointments"]["items"]}
    assert str(doctor.id) in doctor_ids
    assert str(other.id) in doctor_ids
    assert body["appointments"]["available"] is True
    assert body["messages"]["available"] is True


@pytest.mark.postgres
async def test_my_day_admin_keeps_clinic_schedule_but_own_private_activity(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    from app.models.ai import AiJob
    from app.models.admin import Message
    from app.models.scheduling import Appointment

    admin = await make_user(roles=("clinical_admin",), display_name="Admin My Day")
    doctor = await make_user(roles=("doctor",), display_name="Dr Clinic A")
    other = await make_user(roles=("doctor",), display_name="Dr Clinic B")
    zone = ZoneInfo("Europe/Sofia")
    today = datetime.now(zone).date()
    now = datetime.now(timezone.utc)
    start = _at(today, 14)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        for doctor_id in (doctor.id, other.id):
            db.add(
                Appointment(
                    patient_id=clinical_data.patient_id,
                    doctor_id=doctor_id,
                    start_at=start,
                    end_at=start + timedelta(minutes=30),
                    appointment_type="Clinic view",
                    status="scheduled",
                )
            )
        admin_job = AiJob(
            user_id=admin.id,
            question="Admin lookup",
            source="typed",
            status="running",
            created_at=now,
            updated_at=now,
        )
        db.add_all(
            [
                Message(
                    sender_id=doctor.id,
                    recipient_id=admin.id,
                    subject="For admin",
                    body="Unread for admin only.",
                ),
                Message(
                    sender_id=admin.id,
                    recipient_id=other.id,
                    subject="Sent",
                    body="Unread for the other doctor, not the admin.",
                ),
                admin_job,
                AiJob(
                    user_id=other.id,
                    question="Other lookup",
                    source="typed",
                    status="running",
                    created_at=now,
                    updated_at=now,
                ),
            ]
        )
        await db.commit()

    client = await auth_client(admin)
    response = await client.get(MY_DAY)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["scope"] == "clinic"
    doctor_ids = {item["doctor_id"] for item in body["appointments"]["items"]}
    assert {str(doctor.id), str(other.id)} <= doctor_ids
    assert body["messages"]["unread_total"] == 1
    assert body["ai_activity"]["active_count"] == 1
    assert [item["id"] for item in body["ai_activity"]["items"]] == [str(admin_job.id)]


@pytest.mark.postgres
async def test_my_day_without_permissions_returns_no_patient_data(
    auth_client, make_user
) -> None:
    user = await make_user(roles=(), display_name="No Access")
    client = await auth_client(user)
    response = await client.get(MY_DAY)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["scope"] == "personal"
    assert body["appointments"]["available"] is False
    assert body["appointments"]["items"] == []
    assert body["messages"]["available"] is False
    assert body["ai_activity"]["available"] is False
    assert body["follow_ups"]["available"] is False
    assert body["upcoming_visits"] == []
    assert body["recent_completed"] == []


@pytest.mark.postgres
async def test_my_day_ai_counts_cover_more_than_the_visible_window(
    auth_client, make_user, db_engine
) -> None:
    from app.models.ai import AiJob

    doctor = await make_user(roles=("doctor",), display_name="Dr Count")
    now = datetime.now(timezone.utc)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        for index in range(10):
            db.add(
                AiJob(
                    user_id=doctor.id,
                    question=f"Completed question {index}",
                    source="typed",
                    status="completed",
                    answer="Synthetic answer.",
                    created_at=now,
                    updated_at=now,
                    completed_at=now,
                )
            )
        await db.commit()

    client = await auth_client(doctor)
    response = await client.get(MY_DAY)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ai_activity"]["completed_unacknowledged"] == 10
    assert len(body["ai_activity"]["items"]) == 8
