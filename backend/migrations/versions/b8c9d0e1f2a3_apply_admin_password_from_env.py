"""apply the configured synthetic Admin demo password from the environment

Revision ID: b8c9d0e1f2a3
Revises: f7a8b9c0d1e2
Create Date: 2026-12-29

The Admin demo account intentionally uses a strong password supplied through
DEMO_ADMIN_PASSWORD (and optional DEMO_ADMIN_EMAIL), never a committed literal.
This data-only migration hashes that configured value into the existing Admin
row so a deploy/restart applies the `.env` change without exposing the value.
Missing or placeholder values are ignored, leaving the existing hash intact.
"""
from __future__ import annotations

import os
from typing import Sequence, Union

from alembic import op
from argon2 import PasswordHasher
import sqlalchemy as sa


revision: str = "b8c9d0e1f2a3"
down_revision: Union[str, None] = "f7a8b9c0d1e2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_PLACEHOLDERS = frozenset(
    {"", "admin123", "replace-me", "replace-me-at-seed-time", "change-me", "changeme"}
)


def _configured_admin_credentials() -> tuple[str, str] | None:
    raw_password = os.environ.get("DEMO_ADMIN_PASSWORD") or ""
    password = raw_password.strip()
    lowered = password.lower()
    if (
        not lowered
        or lowered in _PLACEHOLDERS
        or lowered.startswith(("replace-me", "change-me"))
    ):
        return None
    email = (os.environ.get("DEMO_ADMIN_EMAIL") or "admin@example.com").strip().lower()
    return email, password


def upgrade() -> None:
    credentials = _configured_admin_credentials()
    if credentials is None:
        return
    email, password = credentials
    op.get_bind().execute(
        sa.text(
            "UPDATE admin.staff_user "
            "SET password_hash = :password_hash, updated_at = now() "
            "WHERE email = :email AND deleted_at IS NULL"
        ),
        {"password_hash": PasswordHasher().hash(password), "email": email},
    )


def downgrade() -> None:
    # Data-only credential sync: the previous hash is intentionally not stored.
    pass
