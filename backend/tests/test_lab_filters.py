"""Lab result filters and previous/delta comparison tests."""
from __future__ import annotations

import pytest

from conftest import audit_rows


@pytest.mark.postgres
async def test_lab_results_include_flag_and_previous_change(
    auth_client, make_user, clinical_data
) -> None:
    doctor = await make_user(roles=("doctor",))
    client = await auth_client(doctor)
    response = await client.get(
        f"/api/v1/patients/{clinical_data.patient_id}/labs?limit=10"
    )
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    by_id = {item["id"]: item for item in items}

    latest_glu = by_id[str(clinical_data.lab_ids[1])]
    assert latest_glu["flag"] == "high"
    assert latest_glu["previous_value_num"] == "5.500"
    assert latest_glu["change_abs"] == "0.600"
    assert latest_glu["change_pct"] == "10.91"
    assert latest_glu["previous_collected_at"].startswith("2026-10-01T07:30:00")

    older_glu = by_id[str(clinical_data.lab_ids[0])]
    assert older_glu["flag"] == "normal"
    assert older_glu["previous_value_num"] is None
    assert older_glu["change_abs"] is None

    potassium = by_id[str(clinical_data.lab_ids[2])]
    assert potassium["flag"] == "normal"
    assert potassium["change_abs"] is None

    tsh = by_id[str(clinical_data.lab_ids[3])]
    assert tsh["flag"] == "unclassified"
    assert tsh["change_abs"] is None

    rows = await audit_rows(action="labs.read")
    assert any(row.resource_id == str(clinical_data.patient_id) for row in rows)


@pytest.mark.postgres
async def test_lab_results_abnormal_and_date_filters(
    auth_client, make_user, clinical_data
) -> None:
    doctor = await make_user(roles=("doctor",))
    client = await auth_client(doctor)
    base = f"/api/v1/patients/{clinical_data.patient_id}/labs"

    abnormal = await client.get(f"{base}?abnormal_only=true")
    assert abnormal.status_code == 200, abnormal.text
    body = abnormal.json()
    assert body["total"] == 1
    assert body["items"][0]["id"] == str(clinical_data.lab_ids[1])
    assert body["items"][0]["flag"] == "high"

    ranged = await client.get(f"{base}?from_date=2026-10-02&to_date=2026-10-02")
    assert ranged.status_code == 200, ranged.text
    assert [item["id"] for item in ranged.json()["items"]] == [
        str(clinical_data.lab_ids[2])
    ]

    combined = await client.get(
        f"{base}?abnormal_only=true&from_date=2026-10-01&to_date=2026-10-02"
    )
    assert combined.status_code == 200
    assert combined.json()["items"] == []

    invalid = await client.get(f"{base}?from_date=2026-10-05&to_date=2026-10-01")
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "validation_error"

    unknown = await client.get(f"{base}?unknown_filter=1")
    assert unknown.status_code == 400
    assert unknown.json()["error"]["code"] == "validation_error"
