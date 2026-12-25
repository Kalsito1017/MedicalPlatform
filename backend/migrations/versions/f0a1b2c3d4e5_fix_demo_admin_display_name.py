"""correct the seeded demo admin display name order

Revision ID: f0a1b2c3d4e5
Revises: e9f0a1b2c3d4
Create Date: 2026-12-24

The demo seed originally stored the clinical-admin persona as
"Администратор Системен" (a literal word-for-word rendering of "System
Administrator"). Bulgarian word order is "Системен Администратор". This
data-only migration updates only rows that still carry the exact old seeded
value so a deliberately renamed account is preserved.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f0a1b2c3d4e5"
down_revision: Union[str, None] = "e9f0a1b2c3d4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_OLD_NAME = "Администратор Системен"
_NEW_NAME = "Системен Администратор"
_ADMIN_EMAIL = "admin@example.com"


def upgrade() -> None:
    op.get_bind().execute(
        sa.text(
            "UPDATE admin.staff_user SET display_name = :new_name "
            "WHERE email = :email AND display_name = :old_name"
        ),
        {"new_name": _NEW_NAME, "old_name": _OLD_NAME, "email": _ADMIN_EMAIL},
    )


def downgrade() -> None:
    op.get_bind().execute(
        sa.text(
            "UPDATE admin.staff_user SET display_name = :old_name "
            "WHERE email = :email AND display_name = :new_name"
        ),
        {"new_name": _NEW_NAME, "old_name": _OLD_NAME, "email": _ADMIN_EMAIL},
    )
