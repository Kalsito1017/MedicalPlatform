"""add patient follow-up / recall records

Revision ID: a1c2e3f4b5d6
Revises: f0a1b2c3d4e5
Create Date: 2026-12-24

Explicit clinician-recorded follow-up requirements for the recall board and
My Day dashboard. No inferred follow-ups and no changes to existing tables.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a1c2e3f4b5d6"
down_revision: Union[str, None] = "f0a1b2c3d4e5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "follow_up",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("patient_id", sa.Uuid(), nullable=False),
        sa.Column("encounter_id", sa.Uuid(), nullable=True),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=False),
        sa.Column("status", sa.Text(), server_default="due", nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('due', 'booked', 'completed', 'cancelled')",
            name="ck_follow_up_status",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["admin.staff_user.id"],
            name=op.f("fk_follow_up_created_by_staff_user"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["completed_by"],
            ["admin.staff_user.id"],
            name=op.f("fk_follow_up_completed_by_staff_user"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["encounter_id"],
            ["patients.encounter.id"],
            name=op.f("fk_follow_up_encounter_id_encounter"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["patient_id"],
            ["patients.patient.id"],
            name=op.f("fk_follow_up_patient_id_patient"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_follow_up")),
        schema="patients",
    )
    op.create_index(
        "ix_follow_up_patient_due",
        "follow_up",
        ["patient_id", "due_date"],
        unique=False,
        schema="patients",
    )
    op.create_index(
        "ix_follow_up_status_due",
        "follow_up",
        ["status", "due_date"],
        unique=False,
        schema="patients",
    )


def downgrade() -> None:
    op.drop_index("ix_follow_up_status_due", table_name="follow_up", schema="patients")
    op.drop_index("ix_follow_up_patient_due", table_name="follow_up", schema="patients")
    op.drop_table("follow_up", schema="patients")
