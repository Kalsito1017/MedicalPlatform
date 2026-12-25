"""add clinic role-permission policy and follow-up permissions

Revision ID: b2c3d4e5f6a7
Revises: a1c2e3f4b5d6
Create Date: 2026-12-24

Adds the Admin-configurable `admin.permission_policy` override table and the
dedicated `followup:read` / `followup:write` permission catalog rows. Defaults
remain in app.authorization.policy; rows in permission_policy are explicit
clinic overrides for the curated delegated Nurse permissions.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b2c3d4e5f6a7"
down_revision: Union[str, None] = "a1c2e3f4b5d6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "permission_policy",
        sa.Column("role_key", sa.String(length=50), nullable=False),
        sa.Column("permission_key", sa.String(length=50), nullable=False),
        sa.Column(
            "enabled",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "role_key IN ('doctor', 'nurse', 'clinical_admin')",
            name="ck_permission_policy_role_valid",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by"],
            ["admin.staff_user.id"],
            name=op.f("fk_permission_policy_updated_by_staff_user"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint(
            "role_key",
            "permission_key",
            name=op.f("pk_permission_policy"),
        ),
        schema="admin",
    )
    op.execute(
        sa.text(
            """
            INSERT INTO admin.permission (id, key, description, created_at, updated_at)
            SELECT gen_random_uuid(), 'followup:read',
                   'View explicitly recorded clinician follow-up requirements.',
                   now(), now()
            WHERE NOT EXISTS (
                SELECT 1 FROM admin.permission WHERE key = 'followup:read'
            )
            """
        )
    )
    op.execute(
        sa.text(
            """
            INSERT INTO admin.permission (id, key, description, created_at, updated_at)
            SELECT gen_random_uuid(), 'followup:write',
                   'Create follow-up requirements and update their status.',
                   now(), now()
            WHERE NOT EXISTS (
                SELECT 1 FROM admin.permission WHERE key = 'followup:write'
            )
            """
        )
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "DELETE FROM admin.permission WHERE key IN ('followup:read', 'followup:write')"
        )
    )
    op.drop_table("permission_policy", schema="admin")
