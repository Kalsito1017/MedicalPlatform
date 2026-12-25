"""Admin active-session management tests (listing and revocation)."""
from __future__ import annotations

import uuid

import pytest

from conftest import audit_rows, csrf_headers


@pytest.mark.postgres
async def test_admin_lists_active_sessions_without_secret_material(
    auth_client, make_user
) -> None:
    admin = await make_user(roles=("clinical_admin",), display_name="Session Admin")
    doctor = await make_user(roles=("doctor",), display_name="Session Doctor")
    admin_client = await auth_client(admin)
    doctor_client = await auth_client(doctor)
    assert (await doctor_client.get("/api/v1/patients")).status_code == 200

    listed = await admin_client.get("/api/v1/staff/sessions?limit=100")
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert set(body) == {"items", "total", "limit", "offset"}
    items = body["items"]
    assert body["total"] >= 2

    by_user = {}
    for item in items:
        by_user.setdefault(item["user_id"], []).append(item)
        assert set(item) == {
            "id",
            "user_id",
            "user_email",
            "user_display_name",
            "is_current",
            "created_at",
            "last_seen_at",
            "expires_at",
            "ip",
            "user_agent",
        }
        assert not any(marker in key for key in item for marker in ("token", "hash", "secret"))
        assert item["user_id"] != str(doctor.id) or item["is_current"] is False
    assert any(session["is_current"] is True for session in by_user[str(admin.id)])
    assert all(session["is_current"] is False for session in by_user[str(doctor.id)])


@pytest.mark.postgres
async def test_non_admin_cannot_list_or_revoke_sessions(auth_client, make_user) -> None:
    doctor = await make_user(roles=("doctor",))
    nurse = await make_user(roles=("nurse",))
    client = await auth_client(doctor)
    nurse_client = await auth_client(nurse)

    assert (await client.get("/api/v1/staff/sessions")).status_code == 403
    assert (await nurse_client.get("/api/v1/staff/sessions")).status_code == 403
    denied = await client.post(
        f"/api/v1/staff/sessions/{uuid.uuid4()}/revoke", headers=csrf_headers(client)
    )
    assert denied.status_code == 403
    denied_all = await client.post(
        f"/api/v1/staff/{doctor.id}/sessions/revoke", headers=csrf_headers(client)
    )
    assert denied_all.status_code == 403


@pytest.mark.postgres
async def test_admin_revokes_one_session_and_all_user_sessions(
    auth_client, make_user
) -> None:
    admin = await make_user(roles=("clinical_admin",))
    target = await make_user(roles=("doctor",))
    admin_client = await auth_client(admin)
    target_client = await auth_client(target)

    listed = await admin_client.get("/api/v1/staff/sessions?limit=100")
    assert listed.status_code == 200
    target_sessions = [
        item for item in listed.json()["items"] if item["user_id"] == str(target.id)
    ]
    assert target_sessions, "target session must be listed"
    session_id = target_sessions[0]["id"]

    revoked = await admin_client.post(
        f"/api/v1/staff/sessions/{session_id}/revoke",
        headers=csrf_headers(admin_client),
    )
    assert revoked.status_code == 204
    assert (await target_client.get("/api/v1/patients")).status_code == 401
    assert await audit_rows(action="session.revoke", resource_id=session_id)

    # A fresh session can be revoked all at once for the same account.
    fresh_client = await auth_client(target)
    assert (await fresh_client.get("/api/v1/patients")).status_code == 200
    all_revoked = await admin_client.post(
        f"/api/v1/staff/{target.id}/sessions/revoke",
        headers=csrf_headers(admin_client),
    )
    assert all_revoked.status_code == 200, all_revoked.text
    assert all_revoked.json()["revoked"] >= 1
    assert (await fresh_client.get("/api/v1/patients")).status_code == 401
    second = await admin_client.post(
        f"/api/v1/staff/{target.id}/sessions/revoke",
        headers=csrf_headers(admin_client),
    )
    assert second.status_code == 200
    assert second.json()["revoked"] == 0
    assert await audit_rows(action="session.revoke_all", resource_id=str(target.id))

    missing = await admin_client.post(
        f"/api/v1/staff/{uuid.uuid4()}/sessions/revoke",
        headers=csrf_headers(admin_client),
    )
    assert missing.status_code == 404
    missing_session = await admin_client.post(
        f"/api/v1/staff/sessions/{uuid.uuid4()}/revoke",
        headers=csrf_headers(admin_client),
    )
    assert missing_session.status_code == 404
