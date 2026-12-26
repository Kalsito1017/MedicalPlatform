"""Admin-configurable role permission policy: defaults, overrides, audit and immediate effect."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import uuid

import pytest
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.admin import PermissionPolicy
from conftest import audit_rows, csrf_headers

POLICY_PATH = "/api/v1/staff/permission-policy"
FOLLOWUPS_PATH = "/api/v1/patients/{patient_id}/follow-ups"


@pytest.fixture
async def clean_permission_policy(db_engine):
    async def _clear() -> None:
        async with AsyncSession(db_engine, expire_on_commit=False) as session:
            await session.execute(delete(PermissionPolicy))
            await session.commit()

    await _clear()
    yield
    await _clear()


async def _set_policy(client, role: str, permission: str, enabled: bool):
    return await client.put(
        f"{POLICY_PATH}/{role}/{permission}",
        json={"enabled": enabled},
        headers=csrf_headers(client),
    )


@pytest.mark.postgres
async def test_policy_defaults_admin_controls_and_immediate_nurse_appointment_effect(
    clean_permission_policy, auth_client, make_user, clinical_data
) -> None:
    admin = await make_user(roles=("clinical_admin",), display_name="Policy Admin")
    doctor = await make_user(roles=("doctor",), display_name="Policy Doctor")
    nurse = await make_user(roles=("nurse",), display_name="Policy Nurse")
    admin_client = await auth_client(admin)
    doctor_client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)

    listed = await admin_client.get(POLICY_PATH)
    assert listed.status_code == 200, listed.text
    items = {f"{item['role']}:{item['permission']}": item for item in listed.json()["items"]}
    assert set(items) == {
        "nurse:patient:create",
        "nurse:appointment:write",
        "nurse:followup:write",
        "nurse:labreview:triage",
    }
    assert all(item["default_enabled"] is True for item in items.values())
    assert all(item["enabled"] is True for item in items.values())
    assert all(item["overridden"] is False for item in items.values())

    for client in (doctor_client, nurse_client):
        assert (await client.get(POLICY_PATH)).status_code == 403
        assert (
            await _set_policy(client, "nurse", "appointment:write", False)
        ).status_code == 403

    # Only the curated allowlist is configurable: no privilege escalation via policy.
    forbidden_target = await _set_policy(admin_client, "nurse", "staff:manage", True)
    assert forbidden_target.status_code == 404
    extra_field = await admin_client.put(
        f"{POLICY_PATH}/nurse/appointment:write",
        json={"enabled": False, "role": "clinical_admin"},
        headers=csrf_headers(admin_client),
    )
    assert extra_field.status_code == 400

    disabled = await _set_policy(admin_client, "nurse", "appointment:write", False)
    assert disabled.status_code == 200, disabled.text
    body = disabled.json()
    assert body["role"] == "nurse"
    assert body["permission"] == "appointment:write"
    assert body["default_enabled"] is True
    assert body["enabled"] is False
    assert body["overridden"] is True
    assert await audit_rows(
        action="permission.policy.revoke", resource_id="nurse:appointment:write"
    )

    # Existing nurse session reflects the override on its very next request.
    me = await nurse_client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert "appointment:write" not in me.json()["permissions"]
    assert "followup:write" in me.json()["permissions"]
    assert (await nurse_client.get("/api/v1/appointments/config")).status_code == 200
    denied = await nurse_client.post(
        "/api/v1/appointments",
        json={
            "patient_id": str(clinical_data.patient_id),
            "doctor_id": str(doctor.id),
            "start_at": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
            "duration_minutes": 30,
        },
        headers=csrf_headers(nurse_client),
    )
    assert denied.status_code == 403

    enabled = await _set_policy(admin_client, "nurse", "appointment:write", True)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["enabled"] is True
    assert enabled.json()["overridden"] is False  # reverting to default removes the row
    assert await audit_rows(
        action="permission.policy.grant", resource_id="nurse:appointment:write"
    )
    me = await nurse_client.get("/api/v1/auth/me")
    assert "appointment:write" in me.json()["permissions"]


@pytest.mark.postgres
async def test_policy_toggle_followup_write_without_granting_patient_write(
    clean_permission_policy, auth_client, make_user, clinical_data
) -> None:
    admin = await make_user(roles=("clinical_admin",))
    nurse = await make_user(roles=("nurse",))
    admin_client = await auth_client(admin)
    nurse_client = await auth_client(nurse)
    path = FOLLOWUPS_PATH.format(patient_id=clinical_data.patient_id)
    due = (date.today() + timedelta(days=4)).isoformat()

    disabled = await _set_policy(admin_client, "nurse", "followup:write", False)
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["enabled"] is False
    me = await nurse_client.get("/api/v1/auth/me")
    assert "followup:write" not in me.json()["permissions"]
    assert "patient:write" not in me.json()["permissions"]
    assert "followup:read" in me.json()["permissions"]

    assert (await nurse_client.get(path)).status_code == 200
    denied = await nurse_client.post(
        path,
        json={"reason": "Nurse cannot record while disabled", "due_date": due},
        headers=csrf_headers(nurse_client),
    )
    assert denied.status_code == 403
    assert await audit_rows(
        action="permission.policy.revoke", resource_id="nurse:followup:write"
    )

    enabled = await _set_policy(admin_client, "nurse", "followup:write", True)
    assert enabled.status_code == 200, enabled.text
    created = await nurse_client.post(
        path,
        json={"reason": "Nurse records follow-up", "due_date": due},
        headers=csrf_headers(nurse_client),
    )
    assert created.status_code == 201, created.text
    assert created.json()["created_by"] == str(nurse.id)
    assert await audit_rows(
        action="permission.policy.grant", resource_id="nurse:followup:write"
    )
    # Dedicated follow-up permission still never widens into diagnosis/clinical
    # edits, while patient registration remains its own permission.
    patient_created = await nurse_client.post(
        "/api/v1/patients",
        json={
            "given_name": "Arrival",
            "family_name": f"Nurse {uuid.uuid4().hex[:8]}",
            "sex": "unknown",
        },
        headers=csrf_headers(nurse_client),
    )
    assert patient_created.status_code == 201, patient_created.text
    denied_edit = await nurse_client.patch(
        f"/api/v1/patients/{clinical_data.patient_id}/diagnoses/{uuid.uuid4()}",
        json={"code": "I10"},
        headers=csrf_headers(nurse_client),
    )
    assert denied_edit.status_code == 403


@pytest.mark.postgres
async def test_policy_toggle_patient_create_for_nurses(
    clean_permission_policy, auth_client, make_user
) -> None:
    admin = await make_user(roles=("clinical_admin",))
    doctor = await make_user(roles=("doctor",))
    nurse = await make_user(roles=("nurse",))
    admin_client = await auth_client(admin)
    doctor_client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)

    def payload(prefix: str) -> dict[str, str]:
        return {
            "given_name": prefix,
            "family_name": f"Patient {uuid.uuid4().hex[:8]}",
            "sex": "unknown",
        }

    created = await nurse_client.post(
        "/api/v1/patients", json=payload("Default"), headers=csrf_headers(nurse_client)
    )
    assert created.status_code == 201, created.text
    assert created.json()["mrn"]

    disabled = await _set_policy(admin_client, "nurse", "patient:create", False)
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["permission"] == "patient:create"
    assert disabled.json()["enabled"] is False
    assert await audit_rows(
        action="permission.policy.revoke", resource_id="nurse:patient:create"
    )
    me = await nurse_client.get("/api/v1/auth/me")
    assert "patient:create" not in me.json()["permissions"]
    assert "patient:read" in me.json()["permissions"]
    assert "patient:write" not in me.json()["permissions"]
    denied = await nurse_client.post(
        "/api/v1/patients", json=payload("Blocked"), headers=csrf_headers(nurse_client)
    )
    assert denied.status_code == 403

    # The role-specific override does not remove registration from doctors/admins.
    assert (
        await doctor_client.post(
            "/api/v1/patients", json=payload("Doctor"), headers=csrf_headers(doctor_client)
        )
    ).status_code == 201
    assert (
        await admin_client.post(
            "/api/v1/patients", json=payload("Admin"), headers=csrf_headers(admin_client)
        )
    ).status_code == 201

    enabled = await _set_policy(admin_client, "nurse", "patient:create", True)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["enabled"] is True
    assert await audit_rows(
        action="permission.policy.grant", resource_id="nurse:patient:create"
    )
    restored = await nurse_client.post(
        "/api/v1/patients", json=payload("Restored"), headers=csrf_headers(nurse_client)
    )
    assert restored.status_code == 201, restored.text
