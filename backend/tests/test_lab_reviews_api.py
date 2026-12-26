"""Lab review inbox workflow, linked follow-up and permission tests."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import LabResult
from app.models.patient import LabReview
from conftest import audit_rows, csrf_headers

LAB_REVIEWS = "/api/v1/lab-reviews"


def _due(days: int = 7) -> str:
    return (date.today() + timedelta(days=days)).isoformat()


async def _clear_review(db_engine, lab_result_id) -> None:
    from sqlalchemy.ext.asyncio import AsyncSession

    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        row = await db.get(LabReview, lab_result_id)
        if row is not None:
            await db.delete(row)
            await db.commit()


@pytest.mark.postgres
async def test_lab_review_workflow_linked_followup_and_audit(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",), display_name="Lab Doctor")
    nurse = await make_user(roles=("nurse",), display_name="Lab Nurse")
    admin = await make_user(roles=("clinical_admin",), display_name="Lab Admin")
    doctor_client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)
    admin_client = await auth_client(admin)
    lab_id = str(clinical_data.lab_ids[1])  # abnormal high glucose
    await _clear_review(db_engine, clinical_data.lab_ids[1])

    listed = await doctor_client.get(
        LAB_REVIEWS, params={"q": clinical_data.patient_mrn, "limit": 100}
    )
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["total"] == 1
    assert body["counts"]["open"] == 1
    item = body["items"][0]
    assert item["lab_result_id"] == lab_id
    assert item["flag"] == "high"
    assert item["review_status"] == "open"
    assert item["patient_mrn"] == clinical_data.patient_mrn
    assert item["previous_value_num"] == "5.500"

    # Non-abnormal results are never part of the inbox / actions.
    non_abnormal = await nurse_client.post(
        f"{LAB_REVIEWS}/{clinical_data.lab_ids[0]}/acknowledge",
        json={},
        headers=csrf_headers(nurse_client),
    )
    assert non_abnormal.status_code == 400
    missing = await nurse_client.post(
        f"{LAB_REVIEWS}/{clinical_data.soft_deleted_lab_id}/acknowledge",
        json={},
        headers=csrf_headers(nurse_client),
    )
    assert missing.status_code == 404

    acknowledged = await nurse_client.post(
        f"{LAB_REVIEWS}/{lab_id}/acknowledge", json={}, headers=csrf_headers(nurse_client)
    )
    assert acknowledged.status_code == 200, acknowledged.text
    assert acknowledged.json()["review_status"] == "acknowledged"
    assert acknowledged.json()["acknowledged_at"] is not None

    # Doctor and Nurse can acknowledge, but assigning a doctor is Admin-only.
    for client, label in ((doctor_client, "doctor"), (nurse_client, "nurse")):
        denied_assign = await client.post(
            f"{LAB_REVIEWS}/{lab_id}/assign",
            json={"doctor_id": str(doctor.id)},
            headers=csrf_headers(client),
        )
        assert denied_assign.status_code == 403, f"{label} must not assign lab reviews"

    assigned = await admin_client.post(
        f"{LAB_REVIEWS}/{lab_id}/assign",
        json={"doctor_id": str(doctor.id)},
        headers=csrf_headers(admin_client),
    )
    assert assigned.status_code == 200, assigned.text
    assert assigned.json()["assigned_to"] == str(doctor.id)
    assert assigned.json()["assigned_to_display_name"] == "Lab Doctor"

    bad_doctor = await admin_client.post(
        f"{LAB_REVIEWS}/{lab_id}/assign",
        json={"doctor_id": "00000000-0000-0000-0000-000000000001"},
        headers=csrf_headers(admin_client),
    )
    assert bad_doctor.status_code == 400

    # Final clinical sign-off is Doctor/Admin only and requires a linked follow-up.
    nurse_signoff = await nurse_client.post(
        f"{LAB_REVIEWS}/{lab_id}/review", json={}, headers=csrf_headers(nurse_client)
    )
    assert nurse_signoff.status_code == 403
    too_early = await doctor_client.post(
        f"{LAB_REVIEWS}/{lab_id}/review", json={}, headers=csrf_headers(doctor_client)
    )
    assert too_early.status_code == 409

    linked = await nurse_client.post(
        f"{LAB_REVIEWS}/{lab_id}/follow-up",
        json={"reason": "Review elevated fasting glucose", "due_date": _due()},
        headers=csrf_headers(nurse_client),
    )
    assert linked.status_code == 200, linked.text
    linked_body = linked.json()
    assert linked_body["review_status"] == "followed_up"
    follow_up_id = linked_body["follow_up_id"]
    assert follow_up_id
    assert linked_body["follow_up_status"] == "due"

    followups = await nurse_client.get(
        f"/api/v1/patients/{clinical_data.patient_id}/follow-ups"
    )
    assert followups.status_code == 200
    followup_row = next(item for item in followups.json()["items"] if item["id"] == follow_up_id)
    assert followup_row["lab_result_id"] == lab_id

    duplicate = await nurse_client.post(
        f"{LAB_REVIEWS}/{lab_id}/follow-up",
        json={"reason": "Second follow-up", "due_date": _due(10)},
        headers=csrf_headers(nurse_client),
    )
    assert duplicate.status_code == 409

    reviewed = await doctor_client.post(
        f"{LAB_REVIEWS}/{lab_id}/review", json={}, headers=csrf_headers(doctor_client)
    )
    assert reviewed.status_code == 200, reviewed.text
    assert reviewed.json()["review_status"] == "reviewed"
    assert reviewed.json()["reviewed_at"] is not None
    assert reviewed.json()["reviewed_by"] == str(doctor.id)

    assert await audit_rows(action="labreview.acknowledge", resource_id=lab_id)
    assert await audit_rows(action="labreview.assign", resource_id=lab_id)
    assert await audit_rows(action="labreview.followup", resource_id=lab_id)
    assert await audit_rows(action="labreview.review", resource_id=lab_id)

    filtered = await doctor_client.get(
        LAB_REVIEWS,
        params={"q": clinical_data.patient_mrn, "status": "reviewed", "limit": 100},
    )
    assert filtered.status_code == 200
    assert [row["lab_result_id"] for row in filtered.json()["items"]] == [lab_id]


@pytest.mark.postgres
async def test_lab_review_cancelled_followup_blocks_signoff_until_relinked(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",))
    nurse = await make_user(roles=("nurse",))
    doctor_client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)
    lab_id = str(clinical_data.lab_ids[1])
    await _clear_review(db_engine, clinical_data.lab_ids[1])

    linked = await doctor_client.post(
        f"{LAB_REVIEWS}/{lab_id}/follow-up",
        json={"reason": "Check glucose", "due_date": _due()},
        headers=csrf_headers(doctor_client),
    )
    assert linked.status_code == 200, linked.text
    follow_up_id = linked.json()["follow_up_id"]
    cancelled = await nurse_client.patch(
        f"/api/v1/patients/{clinical_data.patient_id}/follow-ups/{follow_up_id}",
        json={"status": "cancelled"},
        headers=csrf_headers(nurse_client),
    )
    assert cancelled.status_code == 200, cancelled.text

    blocked = await doctor_client.post(
        f"{LAB_REVIEWS}/{lab_id}/review", json={}, headers=csrf_headers(doctor_client)
    )
    assert blocked.status_code == 409
    relinked = await doctor_client.post(
        f"{LAB_REVIEWS}/{lab_id}/follow-up",
        json={"reason": "Recheck glucose", "due_date": _due(3)},
        headers=csrf_headers(doctor_client),
    )
    assert relinked.status_code == 200, relinked.text
    assert relinked.json()["follow_up_id"] != follow_up_id
    reviewed = await doctor_client.post(
        f"{LAB_REVIEWS}/{lab_id}/review", json={}, headers=csrf_headers(doctor_client)
    )
    assert reviewed.status_code == 200, reviewed.text
    assert reviewed.json()["review_status"] == "reviewed"


@pytest.mark.postgres
async def test_lab_review_list_permissions_and_doctors(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    admin = await make_user(roles=("clinical_admin",))
    doctor = await make_user(roles=("doctor",), display_name="Assignable Doctor")
    nurse = await make_user(roles=("nurse",))
    admin_client = await auth_client(admin)
    doctor_client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)
    lab_id = str(clinical_data.lab_ids[1])
    await _clear_review(db_engine, clinical_data.lab_ids[1])

    admin_doctors = await admin_client.get(f"{LAB_REVIEWS}/doctors")
    assert admin_doctors.status_code == 200
    assert any(item["id"] == str(doctor.id) for item in admin_doctors.json()["items"])
    for client in (doctor_client, nurse_client):
        denied = await client.get(f"{LAB_REVIEWS}/doctors")
        assert denied.status_code == 403

    # Clinic policy can disable nurse triage; read access remains.
    disabled = await admin_client.put(
        "/api/v1/staff/permission-policy/nurse/labreview:triage",
        json={"enabled": False},
        headers=csrf_headers(admin_client),
    )
    assert disabled.status_code == 200, disabled.text
    try:
        me = await nurse_client.get("/api/v1/auth/me")
        assert "labreview:triage" not in me.json()["permissions"]
        assert "labreview:read" in me.json()["permissions"]
        denied = await nurse_client.post(
            f"{LAB_REVIEWS}/{lab_id}/acknowledge", json={}, headers=csrf_headers(nurse_client)
        )
        assert denied.status_code == 403
        assert (await nurse_client.get(f"{LAB_REVIEWS}?q={clinical_data.patient_mrn}")).status_code == 200
    finally:
        enabled = await admin_client.put(
            "/api/v1/staff/permission-policy/nurse/labreview:triage",
            json={"enabled": True},
            headers=csrf_headers(admin_client),
        )
        assert enabled.status_code == 200

    # Annotations validation on the list endpoint.
    bad_status = await doctor_client.get(f"{LAB_REVIEWS}?status=unknown")
    assert bad_status.status_code == 400
    bad_flag = await doctor_client.get(f"{LAB_REVIEWS}?flag=normal")
    assert bad_flag.status_code == 400
    bad_dates = await doctor_client.get(f"{LAB_REVIEWS}?from_date=2026-10-05&to_date=2026-10-01")
    assert bad_dates.status_code == 400
    unknown = await doctor_client.get(f"{LAB_REVIEWS}?bogus=1")
    assert unknown.status_code == 400


@pytest.mark.postgres
async def test_lab_review_sort_newest_oldest_and_stable_pagination(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",))
    client = await auth_client(doctor)
    extra_ids = [uuid.uuid4() for _ in range(3)]
    shared_time = datetime(2026, 10, 5, 7, 30, tzinfo=timezone.utc)
    early_time = datetime(2026, 10, 2, 7, 30, tzinfo=timezone.utc)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        db.add_all(
            [
                LabResult(
                    id=extra_ids[0],
                    patient_id=clinical_data.patient_id,
                    test_code="SORT",
                    test_name="Synthetic sort marker",
                    value_num=Decimal("7.000"),
                    unit="mmol/L",
                    ref_low=Decimal("1.000"),
                    ref_high=Decimal("5.000"),
                    status="final",
                    collected_at=shared_time,
                ),
                LabResult(
                    id=extra_ids[1],
                    patient_id=clinical_data.patient_id,
                    test_code="SORT",
                    test_name="Synthetic sort marker",
                    value_num=Decimal("6.500"),
                    unit="mmol/L",
                    ref_low=Decimal("1.000"),
                    ref_high=Decimal("5.000"),
                    status="final",
                    collected_at=shared_time,
                ),
                LabResult(
                    id=extra_ids[2],
                    patient_id=clinical_data.patient_id,
                    test_code="SORT",
                    test_name="Synthetic sort marker",
                    value_num=Decimal("8.000"),
                    unit="mmol/L",
                    ref_low=Decimal("1.000"),
                    ref_high=Decimal("5.000"),
                    status="final",
                    collected_at=early_time,
                ),
            ]
        )
        await db.commit()

    try:
        existing_time = datetime(2026, 10, 3, 7, 30, tzinfo=timezone.utc)
        records = [
            (shared_time, extra_ids[0]),
            (shared_time, extra_ids[1]),
            (early_time, extra_ids[2]),
            (existing_time, clinical_data.lab_ids[1]),
        ]
        expected_newest = [
            str(record_id)
            for _collected, record_id in sorted(
                records, key=lambda pair: (-pair[0].timestamp(), str(pair[1]))
            )
        ]
        expected_oldest = [
            str(record_id)
            for _collected, record_id in sorted(
                records, key=lambda pair: (pair[0].timestamp(), str(pair[1]))
            )
        ]
        base = {"q": clinical_data.patient_mrn, "limit": 100}

        default = await client.get(LAB_REVIEWS, params=base)
        assert default.status_code == 200, default.text
        assert [item["lab_result_id"] for item in default.json()["items"]] == expected_newest

        newest = await client.get(LAB_REVIEWS, params={**base, "sort": "newest"})
        assert newest.status_code == 200, newest.text
        assert [item["lab_result_id"] for item in newest.json()["items"]] == expected_newest

        oldest = await client.get(LAB_REVIEWS, params={**base, "sort": "oldest"})
        assert oldest.status_code == 200, oldest.text
        assert [item["lab_result_id"] for item in oldest.json()["items"]] == expected_oldest

        newest_page_1 = await client.get(
            LAB_REVIEWS, params={**base, "sort": "newest", "limit": 2, "offset": 0}
        )
        newest_page_2 = await client.get(
            LAB_REVIEWS, params={**base, "sort": "newest", "limit": 2, "offset": 2}
        )
        assert newest_page_1.status_code == 200 and newest_page_2.status_code == 200
        combined_newest = [
            item["lab_result_id"]
            for response in (newest_page_1, newest_page_2)
            for item in response.json()["items"]
        ]
        assert combined_newest == expected_newest

        oldest_page_1 = await client.get(
            LAB_REVIEWS, params={**base, "sort": "oldest", "limit": 2, "offset": 0}
        )
        oldest_page_2 = await client.get(
            LAB_REVIEWS, params={**base, "sort": "oldest", "limit": 2, "offset": 2}
        )
        assert oldest_page_1.status_code == 200 and oldest_page_2.status_code == 200
        combined_oldest = [
            item["lab_result_id"]
            for response in (oldest_page_1, oldest_page_2)
            for item in response.json()["items"]
        ]
        assert combined_oldest == expected_oldest

        invalid = await client.get(LAB_REVIEWS, params={**base, "sort": "sideways"})
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "validation_error"
    finally:
        async with AsyncSession(db_engine, expire_on_commit=False) as db:
            await db.execute(delete(LabResult).where(LabResult.id.in_(extra_ids)))
            await db.commit()
