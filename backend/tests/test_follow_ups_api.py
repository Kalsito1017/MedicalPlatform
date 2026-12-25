"""Follow-up / recall endpoints and My Day integration tests."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.patient import FollowUp
from conftest import audit_rows, csrf_headers

MY_DAY = "/api/v1/dashboard/my-day"


def _followups_path(patient_id) -> str:
    return f"/api/v1/patients/{patient_id}/follow-ups"


@pytest.mark.postgres
async def test_follow_up_create_list_update_and_audit(
    auth_client, make_user, clinical_data
) -> None:
    doctor = await make_user(roles=("doctor",), display_name="Dr Follow-up")
    client = await auth_client(doctor)
    path = _followups_path(clinical_data.patient_id)
    due = (date.today() + timedelta(days=5)).isoformat()

    created = await client.post(
        path,
        json={"reason": "Review potassium in two weeks", "due_date": due},
        headers=csrf_headers(client),
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["reason"] == "Review potassium in two weeks"
    assert body["due_date"] == due
    assert body["status"] == "due"
    assert body["overdue"] is False
    assert body["created_by"] == str(doctor.id)
    follow_up_id = body["id"]

    listed = await client.get(path)
    assert listed.status_code == 200
    assert listed.json()["total"] == 1
    assert listed.json()["items"][0]["id"] == follow_up_id

    completed = await client.patch(
        f"{path}/{follow_up_id}",
        json={"status": "completed"},
        headers=csrf_headers(client),
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()["status"] == "completed"
    assert completed.json()["completed_at"] is not None
    assert completed.json()["created_by"] == str(doctor.id)

    reopened = await client.patch(
        f"{path}/{follow_up_id}",
        json={"status": "due", "reason": "Repeat potassium next month"},
        headers=csrf_headers(client),
    )
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["status"] == "due"
    assert reopened.json()["completed_at"] is None
    assert reopened.json()["reason"] == "Repeat potassium next month"

    create_rows = await audit_rows(action="followup.create")
    update_rows = await audit_rows(action="followup.update")
    assert any(row.action == "followup.create" for row in create_rows)
    assert any(row.action == "followup.update" for row in update_rows)


@pytest.mark.postgres
async def test_follow_up_permissions_validation_and_concealment(
    auth_client, make_user, clinical_data
) -> None:
    doctor = await make_user(roles=("doctor",))
    nurse = await make_user(roles=("nurse",))
    doctor_client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)
    path = _followups_path(clinical_data.patient_id)
    due = (date.today() + timedelta(days=3)).isoformat()

    blank = await doctor_client.post(
        path,
        json={"reason": "   ", "due_date": due},
        headers=csrf_headers(doctor_client),
    )
    assert blank.status_code == 400
    extra = await doctor_client.post(
        path,
        json={"reason": "Valid", "due_date": due, "status": "completed"},
        headers=csrf_headers(doctor_client),
    )
    assert extra.status_code == 400
    bad_encounter = await doctor_client.post(
        path,
        json={
            "reason": "Valid",
            "due_date": due,
            "encounter_id": str(uuid.uuid4()),
        },
        headers=csrf_headers(doctor_client),
    )
    assert bad_encounter.status_code == 400

    created = await doctor_client.post(
        path,
        json={"reason": "Nurse can read this", "due_date": due},
        headers=csrf_headers(doctor_client),
    )
    assert created.status_code == 201
    follow_up_id = created.json()["id"]

    assert (await nurse_client.get(path)).status_code == 200
    nurse_create = await nurse_client.post(
        path,
        json={"reason": "Nurse follow-up review", "due_date": due},
        headers=csrf_headers(nurse_client),
    )
    assert nurse_create.status_code == 201, nurse_create.text
    assert nurse_create.json()["created_by"] == str(nurse.id)
    nurse_follow_up_id = nurse_create.json()["id"]
    nurse_update = await nurse_client.patch(
        f"{path}/{nurse_follow_up_id}",
        json={"status": "completed"},
        headers=csrf_headers(nurse_client),
    )
    assert nurse_update.status_code == 200, nurse_update.text
    assert nurse_update.json()["status"] == "completed"

    # The dedicated follow-up permission does not grant patient creation.
    patient_write = await nurse_client.post(
        "/api/v1/patients",
        json={"given_name": "Blocked", "family_name": "Nurse", "sex": "unknown"},
        headers=csrf_headers(nurse_client),
    )
    assert patient_write.status_code == 403

    missing_patient = await doctor_client.get(
        _followups_path(clinical_data.soft_deleted_patient_id)
    )
    assert missing_patient.status_code == 404
    missing_update = await doctor_client.patch(
        f"{path}/{uuid.uuid4()}",
        json={"status": "booked"},
        headers=csrf_headers(doctor_client),
    )
    assert missing_update.status_code == 404
    empty_patch = await doctor_client.patch(
        f"{path}/{follow_up_id}", json={}, headers=csrf_headers(doctor_client)
    )
    assert empty_patch.status_code == 400


@pytest.mark.postgres
async def test_follow_ups_appear_in_my_day_with_role_scope(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",), display_name="Dr Owner")
    other = await make_user(roles=("doctor",), display_name="Dr Other")
    nurse = await make_user(roles=("nurse",), display_name="Nurse Clinic")
    doctor_client = await auth_client(doctor)
    other_client = await auth_client(other)
    nurse_client = await auth_client(nurse)
    today = datetime.now(ZoneInfo("Europe/Sofia")).date()

    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        await db.execute(__import__("sqlalchemy").delete(FollowUp))
        db.add_all(
            [
                FollowUp(
                    patient_id=clinical_data.patient_id,
                    reason="Overdue potassium",
                    due_date=today - timedelta(days=2),
                    status="due",
                    created_by=doctor.id,
                ),
                FollowUp(
                    patient_id=clinical_data.patient_id,
                    reason="Upcoming review",
                    due_date=today + timedelta(days=7),
                    status="booked",
                    created_by=doctor.id,
                ),
                FollowUp(
                    patient_id=clinical_data.patient_id,
                    reason="Already completed",
                    due_date=today,
                    status="completed",
                    created_by=doctor.id,
                ),
                FollowUp(
                    patient_id=clinical_data.patient_id,
                    reason="Other doctor's overdue",
                    due_date=today - timedelta(days=1),
                    status="due",
                    created_by=other.id,
                ),
            ]
        )
        await db.commit()

    own = await doctor_client.get(MY_DAY)
    assert own.status_code == 200, own.text
    follow_ups = own.json()["follow_ups"]
    assert follow_ups["available"] is True
    assert follow_ups["active_count"] == 2
    assert follow_ups["overdue_count"] == 1
    assert [item["reason"] for item in follow_ups["items"]] == [
        "Overdue potassium",
        "Upcoming review",
    ]
    assert follow_ups["items"][0]["overdue"] is True
    assert follow_ups["items"][1]["overdue"] is False

    clinic = await nurse_client.get(MY_DAY)
    assert clinic.status_code == 200, clinic.text
    clinic_follow_ups = clinic.json()["follow_ups"]
    assert clinic_follow_ups["active_count"] == 3
    assert clinic_follow_ups["overdue_count"] == 2
    assert {item["reason"] for item in clinic_follow_ups["items"]} == {
        "Overdue potassium",
        "Upcoming review",
        "Other doctor's overdue",
    }

    # The other doctor still sees their own record in personal scope.
    other_body = (await other_client.get(MY_DAY)).json()["follow_ups"]
    assert other_body["active_count"] == 1
    assert other_body["items"][0]["reason"] == "Other doctor's overdue"
