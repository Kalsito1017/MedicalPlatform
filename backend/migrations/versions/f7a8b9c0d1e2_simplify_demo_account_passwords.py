"""simplify the seeded doctor and nurse demo account passwords

Revision ID: f7a8b9c0d1e2
Revises: e6f7a8b9c0d1
Create Date: 2026-12-29

The shared synthetic Doctor and Nurse demo accounts use easy-to-type
passwords so reviewers can sign in on mobile and desktop without copying
generated credentials. The Admin account is deliberately left untouched here:
its strong password comes from DEMO_ADMIN_PASSWORD and is applied by the
following migration (or created by the seed script for a fresh database).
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
