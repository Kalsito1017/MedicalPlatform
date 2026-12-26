"""add patient:create and labreview:assign permissions

Revision ID: e6f7a8b9c0d1
Revises: d5e6f7a8b9c0
Create Date: 2026-12-26
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e6f7a8b9c0d1"
down_revision: Union[str, None] = "d5e6f7a8b9c0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    for key, desc in (
        ("patient:create", "Register new synthetic patient records."),
        ("labreview:assign", "Assign abnormal lab results to a doctor (Admin only)."),
    ):
        op.execute(
            sa.text(
                """
                INSERT INTO admin.permission (id, key, description, created_at, updated_at)
                SELECT gen_random_uuid(), :key, :description, now(), now()
                WHERE NOT EXISTS (SELECT 1 FROM admin.permission WHERE key = :key)
                """
            ).bindparams(key=key, description=desc)
        )
    op.execute(
        sa.text(
            "UPDATE admin.permission SET description = :description, updated_at = now() "
            "WHERE key = :key"
        ).bindparams(
            key="patient:write",
            description="Edit patient clinical data and diagnosis codes.",
        )
    )
    op.execute(
        sa.text(
            "UPDATE admin.permission SET description = :description, updated_at = now() "
            "WHERE key = :key"
        ).bindparams(
            key="labreview:triage",
            description="Acknowledge abnormal lab results and create linked follow-ups.",
        )
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "DELETE FROM admin.permission_policy "
            "WHERE permission_key IN ('patient:create', 'labreview:assign')"
        )
    )
    op.execute(
        sa.text(
            "DELETE FROM admin.permission WHERE key IN ('patient:create', 'labreview:assign')"
        )
    )
    op.execute(
        sa.text(
            "UPDATE admin.permission SET description = :description, updated_at = now() "
            "WHERE key = :key"
        ).bindparams(
            key="patient:write",
            description="Create synthetic patient records.",
        )
    )
    op.execute(
        sa.text(
            "UPDATE admin.permission SET description = :description, updated_at = now() "
            "WHERE key = :key"
        ).bindparams(
            key="labreview:triage",
            description="Acknowledge, assign and create linked follow-ups for abnormal lab results.",
        )
    )
