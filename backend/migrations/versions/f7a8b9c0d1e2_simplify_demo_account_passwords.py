"""simplify the seeded synthetic demo account passwords

Revision ID: f7a8b9c0d1e2
Revises: e6f7a8b9c0d1
Create Date: 2026-12-29

The three seeded synthetic demo accounts intentionally use easy-to-type
demo-only passwords so reviewers can sign in on mobile and desktop without
copying generated credentials. Only the default seed emails are touched; a
fresh database is handled by scripts/seed_demo_data.py after migrations.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
from argon2 import PasswordHasher
import sqlalchemy as sa


revision: str = "f7a8b9c0d1e2"
down_revision: Union[str, None] = "e6f7a8b9c0d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_DEMO_ACCOUNTS = (
    ("admin@example.com", "admin123"),
    ("doctor@example.com", "doctor123"),
    ("nurse@example.com", "nurse123"),
)


def upgrade() -> None:
    hasher = PasswordHasher()
    for email, password in _DEMO_ACCOUNTS:
        op.get_bind().execute(
            sa.text(
                "UPDATE admin.staff_user "
                "SET password_hash = :password_hash, updated_at = now() "
                "WHERE email = :email AND deleted_at IS NULL"
            ),
            {"password_hash": hasher.hash(password), "email": email},
        )


def downgrade() -> None:
    # Data-only credential reset: the previous hashes were never stored and
    # cannot be restored.
    pass
