"""Private multi-turn AI thread tests (additive to legacy exchange history)."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from conftest import ScriptedLLMProvider, audit_rows, csrf_headers, run_alembic, text_result

THREADS_PATH = "/api/v1/ai/threads"
ASK_PATH = "/api/v1/ai/ask"


def use_provider(monkeypatch, provider: ScriptedLLMProvider) -> None:
    from app.api.v1 import ai as ai_api

    monkeypatch.setattr(ai_api, "build_provider", lambda settings: provider)


async def create_thread(client, *, title="Synthetic thread", patient_id=None):
    body = {"title": title}
    if patient_id is not None:
        body["patient_id"] = str(patient_id)
    response = await client.post(
        THREADS_PATH, json=body, headers=csrf_headers(client)
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.postgres
async def test_thread_create_list_pin_search_and_ownership(
    auth_client, make_user
) -> None:
    owner = await make_user(roles=("doctor",))
    stranger = await make_user(roles=("nurse",))
    client = await auth_client(owner)
    other = await auth_client(stranger)

    created = await create_thread(client, title="Metformin review")
    thread_id = created["id"]
    assert created["pinned"] is False
    assert created["message_count"] == 0

    listed = (await client.get(THREADS_PATH)).json()
    assert listed["total"] == 1
    assert listed["items"][0]["title"] == "Metformin review"

    pinned = await client.patch(
        f"{THREADS_PATH}/{thread_id}",
        json={"pinned": True},
        headers=csrf_headers(client),
    )
    assert pinned.status_code == 200, pinned.text
    assert pinned.json()["pinned"] is True
    assert (await client.get(f"{THREADS_PATH}?pinned=true")).json()["total"] == 1
    assert (await client.get(f"{THREADS_PATH}?pinned=false")).json()["total"] == 0

    # Foreign users cannot read, mutate, message, or delete the thread.
    assert (await other.get(f"{THREADS_PATH}/{thread_id}")).status_code == 404
    assert (await other.get(f"{THREADS_PATH}/{thread_id}/messages")).status_code == 404
    for method, url, body in (
        ("patch", f"{THREADS_PATH}/{thread_id}", {"pinned": False}),
        ("delete", f"{THREADS_PATH}/{thread_id}", None),
    ):
        response = await getattr(other, method)(
            url, json=body, headers=csrf_headers(other)
        ) if body is not None else await getattr(other, method)(
            url, headers=csrf_headers(other)
        )
        assert response.status_code == 404, (method, response.text)

    # Search covers the title and persisted message content.
    assert (await client.get(f"{THREADS_PATH}?q=metformin")).json()["total"] == 1
    assert (await client.get(f"{THREADS_PATH}?q=no-such-term")).json()["total"] == 0


@pytest.mark.postgres
async def test_thread_reads_are_audited_metadata_only(
    auth_client, make_user, monkeypatch
) -> None:
    owner = await make_user(roles=("doctor",))
    client = await auth_client(owner)
    created = await create_thread(client, title="Sensitive thread title")
    thread_id = created["id"]
    scripted = ScriptedLLMProvider(text_result("Confidential thread answer."))
    use_provider(monkeypatch, scripted)
    asked = await client.post(
        ASK_PATH,
        json={"thread_id": thread_id, "question": "Sensitive thread question?"},
        headers=csrf_headers(client),
    )
    assert asked.status_code == 200, asked.text

    listed = await client.get(THREADS_PATH)
    detail = await client.get(f"{THREADS_PATH}/{thread_id}")
    messages = await client.get(f"{THREADS_PATH}/{thread_id}/messages")
    assert listed.status_code == 200, listed.text
    assert detail.status_code == 200, detail.text
    assert messages.status_code == 200, messages.text

    for response, resource_type, resource_id in (
        (listed, "ai_history", None),
        (detail, "ai_thread", thread_id),
        (messages, "ai_thread", thread_id),
    ):
        rows = await audit_rows(
            action="ai.history.read",
            request_id=response.headers["x-request-id"],
        )
        assert len(rows) == 1
        row = rows[0]
        assert row.actor_user_id == owner.id
        assert row.outcome == "success"
        assert row.resource_type == resource_type
        assert row.resource_id == resource_id
        blob = " ".join(
            str(value)
            for value in (
                row.action,
                row.resource_type,
                row.resource_id,
                row.outcome,
                row.request_id,
            )
        )
        assert "Sensitive thread title" not in blob
        assert "Sensitive thread question" not in blob
        assert "Confidential thread answer" not in blob


@pytest.mark.postgres
async def test_ask_appends_messages_and_uses_bounded_thread_history(
    auth_client, make_user, monkeypatch
) -> None:
    owner = await make_user(roles=("doctor",))
    client = await auth_client(owner)
    thread = await create_thread(client, title="Conversation")
    thread_id = thread["id"]
    scripted = ScriptedLLMProvider(
        text_result("First answer."),
        text_result("Second answer."),
    )
    use_provider(monkeypatch, scripted)

    first = await client.post(
        ASK_PATH,
        json={"thread_id": thread_id, "question": "First question?"},
        headers=csrf_headers(client),
    )
    assert first.status_code == 200, first.text
    assert first.headers.get("X-AI-Thread-Id") == thread_id

    second = await client.post(
        ASK_PATH,
        json={"thread_id": thread_id, "question": "Second question?", "source": "voice"},
        headers=csrf_headers(client),
    )
    assert second.status_code == 200, second.text
    assert second.headers.get("X-AI-Thread-Id") == thread_id

    # The second provider call sees the first user/assistant turn before the
    # wrapped current question, and never a different thread's content.
    second_messages = scripted.calls[-1]["messages"]
    assert any(
        item["role"] == "user" and item["content"] == "First question?"
        for item in second_messages
    )
    assert any(
        item["role"] == "assistant" and item["content"] == "First answer."
        for item in second_messages
    )
    assert all("Second question?" not in item["content"] for item in second_messages[:-1])

    messages = (await client.get(f"{THREADS_PATH}/{thread_id}/messages")).json()
    assert [item["role"] for item in messages["items"]] == [
        "user",
        "assistant",
        "user",
        "assistant",
    ]
    assert messages["items"][0]["content"] == "First question?"
    assert messages["items"][1]["content"] == "First answer."
    assert messages["items"][2]["content"] == "Second question?"
    assert messages["items"][3]["content"] == "Second answer."
    assert [item["source"] for item in messages["items"]] == [
        "typed",
        "typed",
        "voice",
        "voice",
    ]

    # The legacy exchange history remains available for compatibility.
    legacy = (await client.get("/api/v1/ai/conversations")).json()
    assert legacy["total"] == 2
    assert [item["question"] for item in legacy["items"]] == [
        "Second question?",
        "First question?",
    ]


@pytest.mark.postgres
async def test_ask_without_thread_id_keeps_only_legacy_history(
    auth_client, make_user, monkeypatch
) -> None:
    owner = await make_user(roles=("doctor",))
    client = await auth_client(owner)
    use_provider(monkeypatch, ScriptedLLMProvider(text_result("Plain answer.")))

    response = await client.post(
        ASK_PATH,
        json={"question": "Plain API question?"},
        headers=csrf_headers(client),
    )
    assert response.status_code == 200, response.text
    assert "X-AI-Thread-Id" not in response.headers

    # Plain API/patient-tab asks stay on the legacy exchange store; they must
    # not create hidden threads that the AI workspace never displays.
    assert (await client.get(THREADS_PATH)).json()["total"] == 0
    legacy = (await client.get("/api/v1/ai/conversations")).json()
    assert legacy["total"] == 1
    assert legacy["items"][0]["question"] == "Plain API question?"


@pytest.mark.postgres
async def test_thread_patient_context_cannot_change(
    auth_client, make_user, clinical_data, monkeypatch
) -> None:
    owner = await make_user(roles=("doctor",))
    client = await auth_client(owner)
    thread = await create_thread(
        client, title="Patient conversation", patient_id=clinical_data.patient_id
    )
    use_provider(monkeypatch, ScriptedLLMProvider(text_result("Answer.")))

    wrong = await client.post(
        ASK_PATH,
        json={"thread_id": thread["id"], "question": "Continue."},
        headers=csrf_headers(client),
    )
    assert wrong.status_code == 400
    assert wrong.json()["error"]["code"] == "validation_error"

    right = await client.post(
        ASK_PATH,
        json={
            "thread_id": thread["id"],
            "patient_id": str(clinical_data.patient_id),
            "question": "Continue.",
        },
        headers=csrf_headers(client),
    )
    assert right.status_code == 200, right.text


@pytest.mark.postgres
async def test_delete_one_thread_and_clear_all(
    auth_client, make_user
) -> None:
    owner = await make_user(roles=("doctor",))
    client = await auth_client(owner)
    keep = await create_thread(client, title="Keep me")
    remove = await create_thread(client, title="Remove me")

    deleted = await client.delete(
        f"{THREADS_PATH}/{remove['id']}", headers=csrf_headers(client)
    )
    assert deleted.status_code == 204
    remaining = (await client.get(THREADS_PATH)).json()
    assert remaining["total"] == 1
    assert remaining["items"][0]["id"] == keep["id"]

    cleared = await client.delete(THREADS_PATH, headers=csrf_headers(client))
    assert cleared.status_code == 204
    assert (await client.get(THREADS_PATH)).json()["total"] == 0


@pytest.mark.postgres
async def test_thread_endpoints_require_csrf_and_patient_read(
    make_client, auth_client, make_user
) -> None:
    anonymous = await make_client()
    assert (await anonymous.get(THREADS_PATH)).status_code == 401

    no_roles = await auth_client(await make_user(roles=()))
    assert (await no_roles.get(THREADS_PATH)).status_code == 403


@pytest.mark.postgres
async def test_thread_search_rejects_unknown_query(auth_client, make_user) -> None:
    client = await auth_client(await make_user(roles=("doctor",)))
    response = await client.get(f"{THREADS_PATH}?unknown=1")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "validation_error"


@pytest.mark.postgres
async def test_migration_backfills_legacy_exchange_as_thread(
    db_engine, make_user, migrated_test_db
) -> None:
    """A pre-thread exchange keeps its question/answer/provenance as a thread."""
    from app.models.ai import AiConversation, AiMessage, AiThread

    account = await make_user(roles=("doctor",))
    legacy_id = uuid.uuid4()

    downgrade = run_alembic("downgrade", "a1b2c3d4e5f6")
    assert downgrade.returncode == 0, downgrade.stderr
    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        session.add(
            AiConversation(
                id=legacy_id,
                user_id=account.id,
                patient_id=None,
                question="Legacy question about metformin?",
                answer="Legacy answer.",
                used_tools='["find_patients_by_medication"]',
                citations='[{"type":"patient","id":"p-legacy"}]',
                model="legacy-model",
            )
        )
        await session.commit()

    upgrade = run_alembic("upgrade", "head")
    assert upgrade.returncode == 0, upgrade.stderr
    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        thread = await session.scalar(select(AiThread).where(AiThread.id == legacy_id))
        messages = (
            await session.execute(
                select(AiMessage)
                .where(AiMessage.thread_id == legacy_id)
                .order_by(AiMessage.created_at.asc())
            )
        ).scalars().all()
    assert thread is not None
    assert thread.title == "Metformin", 'legacy auto title must be shortened by the migration'
    assert [message.role for message in messages] == ["user", "assistant"]
    assert messages[0].content == "Legacy question about metformin?"
    assert messages[1].content == "Legacy answer."
    assert messages[1].used_tools == '["find_patients_by_medication"]'


def test_title_generation_is_concise_and_deterministic() -> None:
    from app.services.ai_threads import TITLE_FALLBACK, TITLE_MAX_WORDS, title_for_question

    examples = {
        "Which patients have abnormal potassium results?": "Abnormal Potassium Results",
        "Summarize the history of this patient": "Patient History Summary",
        "Which patients visited me recently?": "Recent Patient Visits",
        "Show me patients with high glucose levels": "High Glucose Patients",
        "Find prescriptions issued last month": "Recent Prescriptions",
        "What changed in this patient's laboratory results?": "Laboratory Changes Review",
        "Which patients are on metformin?": "Patients on Metformin",
        "What is the latest potassium for patient X?": "Latest Potassium Result",
        "Metformin?": "Metformin",
        "Какви са последните резултати за калий?": "Последен резултат за калий",
        "Кои пациенти имат резултати за калий извън нормата?": "Калий извън нормата",
        "Обобщи историята на този пациент": "История на пациента",
        "Кои пациенти са преминали през мен наскоро?": "Скорошни посещения",
        "Покажи пациентите с високи нива на глюкоза": "Пациенти с висока глюкоза",
        "Намери рецепти, издадени миналия месец": "Скорошни рецепти",
        "Какво се промени в лабораторните резултати на този пациент?": "Промени в лабораторните резултати",
        "Кои пациенти приемат метформин?": "Пациенти на метформин",
    }
    for question, expected in examples.items():
        title = title_for_question(question)
        assert title == expected, (question, title)
        assert 1 <= len(title.split()) <= TITLE_MAX_WORDS, (question, title)
        assert title != TITLE_FALLBACK, question
        assert title_for_question(question) == title, 'title generation must be deterministic'
    assert title_for_question('') == TITLE_FALLBACK
    assert title_for_question('   ') == TITLE_FALLBACK


@pytest.mark.postgres
async def test_title_hint_and_manual_rename_preserve_a_concise_title(
    auth_client, make_user, monkeypatch
) -> None:
    owner = await make_user(roles=("doctor",))
    client = await auth_client(owner)
    created = (
        await client.post(
            THREADS_PATH,
            json={"title_hint": "Which patients have abnormal potassium results?"},
            headers=csrf_headers(client),
        )
    ).json()
    assert created["title"] == "Abnormal Potassium Results"
    thread_id = created["id"]

    manual = await client.patch(
        f"{THREADS_PATH}/{thread_id}",
        json={"title": "My custom renal review"},
        headers=csrf_headers(client),
    )
    assert manual.status_code == 200, manual.text
    assert manual.json()["title"] == "My custom renal review"

    scripted = ScriptedLLMProvider(text_result("One patient."))
    use_provider(monkeypatch, scripted)
    asked = await client.post(
        ASK_PATH,
        json={
            "thread_id": thread_id,
            "question": "Which patients have abnormal potassium results?",
        },
        headers=csrf_headers(client),
    )
    assert asked.status_code == 200, asked.text

    refreshed = (await client.get(f"{THREADS_PATH}/{thread_id}")).json()
    assert refreshed["title"] == "My custom renal review", 'manual title must survive the first question'
    messages = (await client.get(f"{THREADS_PATH}/{thread_id}/messages")).json()
    assert messages["items"][0]["content"] == "Which patients have abnormal potassium results?", 'original question must remain unchanged'

    legacy = (
        await client.post(THREADS_PATH, json={}, headers=csrf_headers(client))
    ).json()
    assert legacy["title"] == "New conversation"
    use_provider(
        monkeypatch,
        ScriptedLLMProvider(text_result("One patient.")),
    )
    asked_legacy = await client.post(
        ASK_PATH,
        json={"thread_id": legacy["id"], "question": "Which patients are on metformin?"},
        headers=csrf_headers(client),
    )
    assert asked_legacy.status_code == 200, asked_legacy.text
    generated = (await client.get(f"{THREADS_PATH}/{legacy['id']}")).json()
    assert generated["title"] == "Patients on Metformin", 'fallback thread must receive a concise first-message title'
