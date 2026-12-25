"""Unified patient timeline and read-only clinical note endpoint tests."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.patient import ClinicalNote
from app.models.scheduling import Appointment
from app.services import timeline as timeline_service
from conftest import audit_rows, csrf_headers


@pytest.mark.postgres
async def test_patient_timeline_merges_sources_filters_and_audits(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",))
    client = await auth_client(doctor)
    patient_id = clinical_data.patient_id

    note = ClinicalNote(
        patient_id=patient_id,
        encounter_id=clinical_data.encounter_id,
        author_id=doctor.id,
        note_type="progress_note",
        symptoms="Synthetic symptom text",
        assessment="Synthetic assessment",
        proposed_plan="Synthetic plan",
        body="Synthetic note body",
        created_at=datetime(2026, 10, 2, 9, 0, tzinfo=timezone.utc),
    )
    appointment = Appointment(
        patient_id=patient_id,
        doctor_id=doctor.id,
        start_at=datetime(2026, 10, 4, 9, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 10, 4, 9, 30, tzinfo=timezone.utc),
        appointment_type="Follow-up Visit",
        status="scheduled",
    )
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        db.add_all([note, appointment])
        await db.commit()
        note_id = note.id

    followup = await client.post(
        f"/api/v1/patients/{patient_id}/follow-ups",
        json={"reason": "Timeline follow-up", "due_date": (date.today() + timedelta(days=5)).isoformat()},
        headers=csrf_headers(client),
    )
    assert followup.status_code == 201, followup.text

    response = await client.get(f"/api/v1/patients/{patient_id}/timeline?limit=100")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body["available_types"]) == {
        "encounter", "lab", "prescription", "followup", "appointment", "note"
    }
    kinds = {item["kind"] for item in body["items"]}
    assert {"encounter", "lab", "prescription", "followup", "appointment", "note"} <= kinds
    assert all(item["patient_id"] == str(patient_id) for item in body["items"])
    timestamps = [item["occurred_at"] for item in body["items"]]
    assert timestamps == sorted(timestamps, reverse=True)

    rx_item = next(item for item in body["items"] if item["kind"] == "prescription")
    assert rx_item["date_precision"] == "date"
    assert rx_item["medication_name"]
    lab_item = next(
        item for item in body["items"] if item["kind"] == "lab" and item["id"] == str(clinical_data.lab_ids[1])
    )
    assert lab_item["lab_flag"] == "high"
    assert lab_item["lab_value_num"] == "6.100"
    assert lab_item["lab_review_status"] == "open"

    only_labs = await client.get(
        f"/api/v1/patients/{patient_id}/timeline?types=lab&from_date=2026-10-03&to_date=2026-10-03"
    )
    assert only_labs.status_code == 200
    assert {item["kind"] for item in only_labs.json()["items"]} == {"lab"}
    assert [item["id"] for item in only_labs.json()["items"]] == [str(clinical_data.lab_ids[1])]

    paged = await client.get(f"/api/v1/patients/{patient_id}/timeline?limit=2&offset=0")
    assert paged.status_code == 200
    assert len(paged.json()["items"]) == 2
    page_two = await client.get(f"/api/v1/patients/{patient_id}/timeline?limit=2&offset=2")
    assert page_two.status_code == 200
    assert len(page_two.json()["items"]) == 2
    assert paged.json()["items"][0]["id"] != page_two.json()["items"][0]["id"]

    bad_range = await client.get(
        f"/api/v1/patients/{patient_id}/timeline?from_date=2026-10-05&to_date=2026-10-01"
    )
    assert bad_range.status_code == 400
    too_wide = await client.get(
        f"/api/v1/patients/{patient_id}/timeline?from_date=2025-01-01&to_date=2026-10-01"
    )
    assert too_wide.status_code == 400
    unknown_type = await client.get(f"/api/v1/patients/{patient_id}/timeline?types=bogus")
    assert unknown_type.status_code == 400

    note_response = await client.get(f"/api/v1/patients/{patient_id}/notes/{note_id}")
    assert note_response.status_code == 200, note_response.text
    note_body = note_response.json()
    assert note_body["symptoms"] == "Synthetic symptom text"
    assert note_body["author_display_name"]
    assert await audit_rows(action="patient.timeline.read", resource_id=str(patient_id))
    assert await audit_rows(action="clinical_note.read", resource_id=str(note_id))

    # Concealment on a different/soft-deleted patient's note.
    hidden = await client.get(
        f"/api/v1/patients/{clinical_data.empty_patient_id}/notes/{note_id}"
    )
    assert hidden.status_code == 404


@pytest.mark.postgres
async def test_timeline_omits_unpermitted_types_and_respects_patient_access(
    auth_client, make_user, clinical_data, db_engine
) -> None:
    doctor = await make_user(roles=("doctor",))
    client = await auth_client(doctor)
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        items, total = await timeline_service.list_timeline(
            db,
            clinical_data.patient_id,
            allowed_kinds=("encounter",),
            requested_kinds=None,
            from_date=None,
            to_date=None,
            limit=100,
            offset=0,
        )
    assert total >= 2
    assert {item["kind"] for item in items} == {"encounter"}

    missing = await client.get(
        f"/api/v1/patients/{clinical_data.soft_deleted_patient_id}/timeline"
    )
    assert missing.status_code == 404
    missing_note = await client.get(
        f"/api/v1/patients/{clinical_data.patient_id}/notes/00000000-0000-0000-0000-000000000001"
    )
    assert missing_note.status_code == 404
