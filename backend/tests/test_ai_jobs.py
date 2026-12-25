"""API and lifecycle tests for durable background AI jobs.

Execution is in-process, so tests submit through the real route, wait for the
app's manager to drain, and then inspect the persisted job/thread/history rows.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from conftest import STUB_ANSWER, csrf_headers

JOBS_PATH = "/api/v1/ai/jobs"
THREADS_PATH = "/api/v1/ai/threads"


async def submit(client, body):
    return await client.post(JOBS_PATH, json=body, headers=csrf_headers(client))


async def wait_for_jobs(app) -> None:
    await app.state.ai_jobs.wait_for_idle(timeout=15.0)


@pytest.mark.postgres
async def test_job_is_accepted_then_saved_and_acknowledged(
    app, auth_client, make_user, clinical_data
) -> None:
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    response = await submit(
        client,
        {
            "patient_id": str(clinical_data.patient_id),
            "question": "What is the latest haemoglobin?",
        },
    )
    assert response.status_code == 202, response.text
    payload = response.json()
    assert payload["status"] in {"queued", "running"}
    assert payload["kind"] == "patient"
    assert payload["patient_id"] == str(clinical_data.patient_id)
    job_id = payload["id"]

    await wait_for_jobs(app)

    detail = await client.get(f"{JOBS_PATH}/{job_id}")
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["status"] == "completed"
    assert body["answer"] == STUB_ANSWER
    assert body["answer_available"] is True

    listed = await client.get(JOBS_PATH)
    assert listed.status_code == 200
    assert any(item["id"] == job_id for item in listed.json()["items"])

    ack = await client.post(f"{JOBS_PATH}/{job_id}/ack", headers=csrf_headers(client))
    assert ack.status_code == 204
    listed = await client.get(JOBS_PATH)
    assert all(item["id"] != job_id for item in listed.json()["items"])


@pytest.mark.postgres
async def test_cancel_running_job_stops_worker_and_preserves_no_answer(
    app, auth_client, make_user, monkeypatch
) -> None:
    from app.services import ai_jobs

    started = asyncio.Event()

    async def slow(*args, **kwargs):
        started.set()
        await asyncio.sleep(30)
        raise AssertionError("cancelled worker must not complete")

    monkeypatch.setattr(ai_jobs, "run_assistant", slow)
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    response = await submit(client, {"question": "Stop this long request"})
    assert response.status_code == 202, response.text
    payload = response.json()
    job_id = payload["id"]
    thread_id = payload["thread_id"]
    await asyncio.wait_for(started.wait(), timeout=5.0)

    cancelled = await client.post(
        f"{JOBS_PATH}/{job_id}/cancel", headers=csrf_headers(client)
    )
    assert cancelled.status_code == 200, cancelled.text
    body = cancelled.json()
    assert body["status"] == "failed"
    assert body["error"]["code"] == "cancelled"
    assert body["answer_available"] is False

    await wait_for_jobs(app)
    detail = await client.get(f"{JOBS_PATH}/{job_id}")
    assert detail.status_code == 200
    assert detail.json()["status"] == "failed"
    assert detail.json()["error"]["code"] == "cancelled"
    assert detail.json()["answer_available"] is False
    messages = await client.get(f"{THREADS_PATH}/{thread_id}/messages")
    assert messages.status_code == 200
    assert messages.json()["items"] == []


@pytest.mark.postgres
async def test_cancelling_completed_job_keeps_completed_result(
    app, auth_client, make_user
) -> None:
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    response = await submit(client, {"question": "Complete normally"})
    assert response.status_code == 202, response.text
    job_id = response.json()["id"]
    await wait_for_jobs(app)

    cancel = await client.post(
        f"{JOBS_PATH}/{job_id}/cancel", headers=csrf_headers(client)
    )
    assert cancel.status_code == 200, cancel.text
    body = cancel.json()
    assert body["status"] == "completed"
    assert body["answer_available"] is True
    detail = await client.get(f"{JOBS_PATH}/{job_id}")
    assert detail.json()["status"] == "completed"
    assert detail.json()["answer"] == STUB_ANSWER


@pytest.mark.postgres
async def test_general_job_creates_thread_and_persists_both_turns(
    app, auth_client, make_user
) -> None:
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    response = await submit(client, {"question": "Which patients are on metformin?"})
    assert response.status_code == 202, response.text
    payload = response.json()
    assert payload["thread_id"]
    assert response.headers.get("x-ai-thread-id") == payload["thread_id"]
    assert payload["kind"] == "assistant"

    await wait_for_jobs(app)

    messages = await client.get(
        f"{THREADS_PATH}/{payload['thread_id']}/messages"
    )
    assert messages.status_code == 200
    items = messages.json()["items"]
    assert [item["role"] for item in items] == ["user", "assistant"]
    assert items[0]["content"] == "Which patients are on metformin?"
    assert items[1]["content"] == STUB_ANSWER


@pytest.mark.postgres
async def test_provider_failure_marks_job_failed_not_completed(
    app, auth_client, make_user, monkeypatch
) -> None:
    from app.llm.provider import LLMUnavailable
    from app.services import ai_jobs

    async def fail(*args, **kwargs):
        raise LLMUnavailable("The AI provider is unavailable.")

    monkeypatch.setattr(ai_jobs, "run_assistant", fail)
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    response = await submit(client, {"question": "Will this fail?"})
    assert response.status_code == 202
    job_id = response.json()["id"]
    await wait_for_jobs(app)

    detail = await client.get(f"{JOBS_PATH}/{job_id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["status"] == "failed"
    assert body["answer_available"] is False
    assert body["error"]["code"] == "dependency_unavailable"
    assert "provider" in body["error"]["message"].lower()


@pytest.mark.postgres
async def test_job_is_owner_scoped_and_foreign_ack_is_concealed(
    app, auth_client, make_user
) -> None:
    first = await make_user(roles=("doctor",))
    second = await make_user(roles=("doctor",))
    first_client = await auth_client(first)
    second_client = await auth_client(second)
    response = await submit(first_client, {"question": "Private question"})
    assert response.status_code == 202
    job_id = response.json()["id"]
    await wait_for_jobs(app)

    foreign = await second_client.get(f"{JOBS_PATH}/{job_id}")
    assert foreign.status_code == 404
    foreign_ack = await second_client.post(
        f"{JOBS_PATH}/{job_id}/ack", headers=csrf_headers(second_client)
    )
    assert foreign_ack.status_code == 404
    foreign_cancel = await second_client.post(
        f"{JOBS_PATH}/{job_id}/cancel", headers=csrf_headers(second_client)
    )
    assert foreign_cancel.status_code == 404
    listed = await second_client.get(JOBS_PATH)
    assert all(item["id"] != job_id for item in listed.json()["items"])


@pytest.mark.postgres
async def test_startup_recovery_marks_interrupted_jobs_failed(app, db_engine, make_user) -> None:
    from app.models.ai import AiJob
    from app.models.admin import StaffUser

    account = await make_user(roles=("doctor",))
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        user = await db.get(StaffUser, account.id)
        assert user is not None
        now = datetime.now(timezone.utc)
        queued = AiJob(
            user_id=user.id,
            question="queued",
            source="typed",
            status="queued",
            created_at=now,
            updated_at=now,
        )
        running = AiJob(
            user_id=user.id,
            question="running",
            source="typed",
            status="running",
            created_at=now,
            updated_at=now,
        )
        db.add_all([queued, running])
        await db.commit()
        queued_id, running_id = queued.id, running.id

    count = await app.state.ai_jobs.recover_interrupted()
    assert count >= 2
    async with AsyncSession(db_engine, expire_on_commit=False) as db:
        for job_id in (queued_id, running_id):
            row = await db.get(AiJob, job_id)
            assert row.status == "failed"
            assert row.error_code == "interrupted"


@pytest.mark.postgres
async def test_null_provider_rejects_submission_without_creating_a_job(
    auth_client, make_user, monkeypatch
) -> None:
    from app.api.v1 import ai_jobs as ai_jobs_api
    from app.llm.provider import NullProvider

    monkeypatch.setattr(ai_jobs_api, "build_provider", lambda settings: NullProvider())
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    response = await submit(client, {"question": "No provider"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "dependency_unavailable"
    listed = await client.get(JOBS_PATH)
    assert listed.json()["items"] == []


@pytest.mark.postgres
async def test_multiple_jobs_are_tracked_independently(
    app, auth_client, make_user
) -> None:
    account = await make_user(roles=("doctor",))
    client = await auth_client(account)
    first = await submit(client, {"question": "First independent question"})
    second = await submit(client, {"question": "Second independent question"})
    assert first.status_code == 202
    assert second.status_code == 202
    first_id = first.json()["id"]
    second_id = second.json()["id"]
    assert first_id != second_id
    await wait_for_jobs(app)

    listed = await client.get(JOBS_PATH)
    ids = {item["id"] for item in listed.json()["items"]}
    assert {first_id, second_id}.issubset(ids)
    for job_id in (first_id, second_id):
        detail = await client.get(f"{JOBS_PATH}/{job_id}")
        assert detail.status_code == 200
        assert detail.json()["status"] == "completed"
