"""seed two extra doctors, two nurses and 20 synthetic follow-ups

Revision ID: f5a6b7c8d9e0
Revises: d5e6f7a8b9c0
Create Date: 2026-12-25

Production data migration for an already-seeded database. On a fresh database
(migrations run before ``scripts/seed_demo_data.py``) there are no patient rows
yet, so upgrade() skips cleanly and the seed creates all seven staff accounts
and follow-ups idempotently. On an existing seeded database it adds:

- two Doctors and two Nurses (with doctor/nurse role grants), and
- 20 explicit synthetic follow-up / recall records across seeded patients.

Row ids match ``scripts/seed_demo_data.py`` exactly:
``uuid5(DEMO_NAMESPACE, "staff|<email>")`` and
``uuid5(DEMO_NAMESPACE, "follow_up|<patient key>|<spec index>")``. A later
seed run therefore recognizes every row and creates no duplicates.

New staff emails/passwords may be supplied via the same ``DEMO_*_EMAIL`` /
``DEMO_*_PASSWORD`` environment variables the seed uses. If no password is
configured at migration time, the account is created with a NULL password_hash
(login fails closed; no plaintext is printed or logged). Running the seed later
with the env passwords configured backfills only NULL hashes.
"""
from __future__ import annotations

import os
import uuid
from datetime import date, datetime, time, timedelta, timezone
from typing import Sequence, Union
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import sqlalchemy as sa
from alembic import op
from argon2 import PasswordHasher


revision: str = "f5a6b7c8d9e0"
down_revision: Union[str, None] = "d5e6f7a8b9c0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Keep DEMO_NAMESPACE and both spec tuples in sync with scripts/seed_demo_data.py.
DEMO_NAMESPACE = uuid.UUID("2f1b6d1e-0a3c-4c6a-9a4f-8d5b3e7c2a10")

# (key, role_key, display_name, default_email, email_env, password_env)
EXTRA_STAFF_SPECS: tuple[tuple[str, str, str, str, str, str], ...] = (
    ("doctor2", "doctor", "Д-р Петя Костадинова", "doctor2@example.com", "DEMO_DOCTOR2_EMAIL", "DEMO_DOCTOR2_PASSWORD"),
    ("doctor3", "doctor", "Д-р Владимир Радев", "doctor3@example.com", "DEMO_DOCTOR3_EMAIL", "DEMO_DOCTOR3_PASSWORD"),
    ("nurse2", "nurse", "Галина Терзиева", "nurse2@example.com", "DEMO_NURSE2_EMAIL", "DEMO_NURSE2_PASSWORD"),
    ("nurse3", "nurse", "Румяна Асенова", "nurse3@example.com", "DEMO_NURSE3_EMAIL", "DEMO_NURSE3_PASSWORD"),
)

# Frozen copy of scripts/seed_demo_data.py FOLLOW_UP_SPECS.
# (patient_index, reason, due_offset_days, status, creator_key)
FOLLOW_UP_SPECS: tuple[tuple[int, str, int, str, str], ...] = (
    (0, "Контрол на артериалното налягане", -7, "due", "doctor"),
    (1, "Контрол на кръвната захар и HbA1c", 5, "booked", "doctor"),
    (3, "Повторно изследване на калий", -2, "due", "nurse"),
    (4, "Проследяване на астма – контрол на симптомите", 14, "due", "doctor"),
    (5, "Проверка на витамин D и калций", 21, "due", "nurse"),
    (6, "Проверка на хемоглобин и феритин", -14, "completed", "doctor"),
    (7, "Контрол на кръвната захар", 3, "booked", "doctor2"),
    (9, "Преглед на щитовидната жлеза и TSH", -4, "due", "nurse2"),
    (10, "Контрол на липидния профил", 10, "due", "doctor"),
    (11, "Оценка на бъбречната функция и креатинин", -10, "completed", "doctor"),
    (12, "Комплексен контрол на диабет и налягане", 30, "due", "doctor3"),
    (13, "Контрол на чернодробните ензими", -21, "due", "doctor"),
    (14, "Контрол на кръвното налягане в кабинет", 7, "booked", "nurse"),
    (15, "Планов профилактичен преглед", 45, "due", "doctor3"),
    (16, "Контрол на инхалаторната терапия", -5, "due", "nurse3"),
    (17, "Проверка на бъбречна функция и кръвна картина", -5, "completed", "doctor2"),
    (18, "Контрол на кръвната захар и липидния профил", 12, "booked", "doctor"),
    (19, "Контрол на дозата инсулин и чернодробни ензими", -6, "cancelled", "nurse"),
    (20, "Повторно изследване на калий и креатинин", 18, "cancelled", "nurse3"),
    (22, "Контрол на TSH и дозировка на левотироксин", 6, "cancelled", "nurse2"),
)

PRIMARY_STAFF_EMAILS: dict[str, tuple[str, str, str]] = {
    "doctor": ("doctor", "doctor@example.com", "DEMO_DOCTOR_EMAIL"),
    "nurse": ("nurse", "nurse@example.com", "DEMO_NURSE_EMAIL"),
}


def _env(name: str, default: str | None = None) -> str | None:
    value = os.environ.get(name)
    if value is None or not value.strip():
        return default
    return value.strip()


def _demo_id(*parts: str) -> uuid.UUID:
    return uuid.uuid5(DEMO_NAMESPACE, "|".join(parts))


def _has_seeded_patients(bind) -> bool:
    return bool(
        bind.execute(
            sa.text(
                "SELECT EXISTS (SELECT 1 FROM patients.patient WHERE deleted_at IS NULL)"
            )
        ).scalar()
    )


def _clinic_today() -> date:
    timezone_name = _env("CLINIC_TIMEZONE", "Europe/Sofia") or "Europe/Sofia"
    try:
        tz = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        tz = timezone.utc
    return datetime.now(tz).date()


def _extra_staff_emails() -> dict[str, tuple[str, str, str]]:
    """key -> (role_key, email, password_env)."""
    mapping: dict[str, tuple[str, str, str]] = {}
    for key, role_key, _name, default_email, email_env, password_env in EXTRA_STAFF_SPECS:
        email = (_env(email_env, default_email) or default_email).strip().lower()
        mapping[key] = (role_key, email, password_env)
    return mapping


def _insert_extra_staff(bind, hasher: PasswordHasher) -> None:
    for key, role_key, display_name, default_email, email_env, password_env in EXTRA_STAFF_SPECS:
        email = (_env(email_env, default_email) or default_email).strip().lower()
        password = _env(password_env)
        password_hash = hasher.hash(password) if password else None
        bind.execute(
            sa.text(
                """
                INSERT INTO admin.staff_user
                    (id, email, display_name, password_hash, is_active, is_system, created_at, updated_at)
                VALUES
                    (CAST(:id AS uuid), :email, :display_name, :password_hash,
                     true, false, now(), now())
                ON CONFLICT (email) DO NOTHING
                """
            ),
            {
                "id": str(_demo_id("staff", email)),
                "email": email,
                "display_name": display_name,
                "password_hash": password_hash,
            },
        )
        if password_hash is not None:
            # Only backfill a missing hash; never overwrite an existing password.
            bind.execute(
                sa.text(
                    """
                    UPDATE admin.staff_user
                    SET password_hash = :password_hash, updated_at = now()
                    WHERE email = :email
                      AND password_hash IS NULL
                      AND deleted_at IS NULL
                    """
                ),
                {"password_hash": password_hash, "email": email},
            )
        user_id = bind.execute(
            sa.text(
                "SELECT id FROM admin.staff_user "
                "WHERE email = :email AND deleted_at IS NULL LIMIT 1"
            ),
            {"email": email},
        ).scalar()
        if user_id is None:
            continue
        bind.execute(
            sa.text(
                """
                INSERT INTO admin.user_role (user_id, role_id)
                SELECT CAST(:user_id AS uuid), r.id
                FROM admin.role r
                WHERE r.key = :role_key
                ON CONFLICT DO NOTHING
                """
            ),
            {"user_id": str(user_id), "role_key": role_key},
        )


def _resolve_creator_ids(bind) -> dict[str, str | None]:
    """Resolve each creator key to a staff_user id after the staff inserts."""
    accounts: dict[str, tuple[str, str, str]] = dict(PRIMARY_STAFF_EMAILS)
    for key, role_key, _name, default_email, email_env, password_env in EXTRA_STAFF_SPECS:
        email = (_env(email_env, default_email) or default_email).strip().lower()
        accounts[key] = (role_key, email, password_env)
    resolved: dict[str, str | None] = {}
    for key, (role_key, email, _password_env) in accounts.items():
        user_id = bind.execute(
            sa.text(
                "SELECT id FROM admin.staff_user "
                "WHERE email = :email AND deleted_at IS NULL LIMIT 1"
            ),
            {"email": email},
        ).scalar()
        if user_id is None:
            # Production may have custom primary demo emails; fall back to role.
            user_id = bind.execute(
                sa.text(
                    """
                    SELECT u.id
                    FROM admin.staff_user u
                    JOIN admin.user_role ur ON ur.user_id = u.id
                    JOIN admin.role r ON r.id = ur.role_id
                    WHERE r.key = :role_key
                      AND u.deleted_at IS NULL
                      AND u.is_active
                    ORDER BY u.created_at, u.id
                    LIMIT 1
                    """
                ),
                {"role_key": role_key},
            ).scalar()
        resolved[key] = str(user_id) if user_id is not None else None
    return resolved


def _insert_follow_ups(bind, run_day: date) -> None:
    creator_ids = _resolve_creator_ids(bind)
    for index, (patient_index, reason, due_offset_days, status, creator_key) in enumerate(
        FOLLOW_UP_SPECS
    ):
        mrn = f"MRN-{patient_index + 1:04d}"
        patient_id = bind.execute(
            sa.text(
                "SELECT id FROM patients.patient "
                "WHERE mrn = :mrn AND deleted_at IS NULL LIMIT 1"
            ),
            {"mrn": mrn},
        ).scalar()
        if patient_id is None:
            continue
        pkey = f"{patient_index + 1:04d}"
        follow_up_id = _demo_id("follow_up", pkey, str(index))
        due_day = run_day + timedelta(days=due_offset_days)
        created_day = min(run_day, due_day) - timedelta(days=3 + (index % 10))
        created_at = datetime.combine(
            created_day, time(8 + (index % 8), (index * 7) % 60, tzinfo=timezone.utc)
        )
        completed_at = None
        completed_by = None
        if status == "completed":
            completed_at = datetime.combine(due_day, time(11, 30, tzinfo=timezone.utc))
            completed_by = creator_ids.get(creator_key)
        bind.execute(
            sa.text(
                """
                INSERT INTO patients.follow_up
                    (id, patient_id, reason, due_date, status, created_by,
                     completed_at, completed_by, created_at, updated_at)
                VALUES
                    (CAST(:id AS uuid), CAST(:patient_id AS uuid), :reason, :due_date, :status,
                     CAST(:created_by AS uuid), :completed_at, CAST(:completed_by AS uuid),
                     :created_at, :updated_at)
                ON CONFLICT (id) DO NOTHING
                """
            ),
            {
                "id": str(follow_up_id),
                "patient_id": str(patient_id),
                "reason": reason,
                "due_date": due_day,
                "status": status,
                "created_by": creator_ids.get(creator_key),
                "completed_at": completed_at,
                "completed_by": completed_by,
                "created_at": created_at,
                "updated_at": completed_at or created_at,
            },
        )


def upgrade() -> None:
    bind = op.get_bind()
    if not _has_seeded_patients(bind):
        return
    _insert_extra_staff(bind, PasswordHasher())
    _insert_follow_ups(bind, _clinic_today())


def downgrade() -> None:
    bind = op.get_bind()
    for index, (patient_index, _reason, _due, _status, _creator_key) in enumerate(FOLLOW_UP_SPECS):
        pkey = f"{patient_index + 1:04d}"
        follow_up_id = str(_demo_id("follow_up", pkey, str(index)))
        bind.execute(
            sa.text("DELETE FROM patients.follow_up WHERE id = CAST(:id AS uuid)"),
            {"id": follow_up_id},
        )
    for _key, _role_key, _name, default_email, email_env, _password_env in EXTRA_STAFF_SPECS:
        email = (_env(email_env, default_email) or default_email).strip().lower()
        staff_id = str(_demo_id("staff", email))
        bind.execute(
            sa.text("DELETE FROM admin.user_role WHERE user_id = CAST(:id AS uuid)"),
            {"id": staff_id},
        )
        bind.execute(
            sa.text(
                "DELETE FROM admin.staff_user "
                "WHERE id = CAST(:id AS uuid) AND email = :email"
            ),
            {"id": staff_id, "email": email},
        )
