"""add durable background AI jobs

Revision ID: b7c8d9e0f1a2
Revises: c3d4e5f6a7b8
Create Date: 2026-12-09

The job row is the durable status/notification envelope. The final answer is
still written to the existing thread or legacy exchange history before the job
is marked completed. Execution is intentionally in-process; startup recovery
marks interrupted queued/running rows failed.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b7c8d9e0f1a2"
down_revision: Union[str, None] = "c3d4e5f6a7b8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_job",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("thread_id", sa.Uuid(), nullable=True),
        sa.Column("patient_id", sa.Uuid(), nullable=True),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("source", sa.String(length=16), server_default=sa.text("'typed'"), nullable=False),
        sa.Column("status", sa.String(length=16), server_default=sa.text("'queued'"), nullable=False),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column("used_tools", sa.Text(), server_default=sa.text("'[]'"), nullable=False),
        sa.Column("citations", sa.Text(), server_default=sa.text("'[]'"), nullable=False),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("error_code", sa.String(length=64), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("request_id", sa.String(length=64), nullable=True),
        sa.Column("ip", sa.String(length=64), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'completed', 'failed')",
            name="ck_ai_job_status",
        ),
        sa.CheckConstraint(
            "source IN ('typed', 'voice')",
            name="ck_ai_job_source",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["admin.staff_user.id"],
            name=op.f("fk_ai_job_user_id_staff_user"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["thread_id"],
            ["admin.ai_thread.id"],
            name=op.f("fk_ai_job_thread_id_ai_thread"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["admin.ai_conversation.id"],
            name=op.f("fk_ai_job_conversation_id_ai_conversation"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_job")),
        schema="admin",
    )
    op.create_index(
        "ix_ai_job_user_created", "ai_job", ["user_id", "created_at", "id"], schema="admin"
    )
    op.create_index(
        "ix_ai_job_user_status_ack",
        "ai_job",
        ["user_id", "status", "acknowledged_at"],
        schema="admin",
    )
    op.create_index("ix_ai_job_thread", "ai_job", ["thread_id"], schema="admin")


def downgrade() -> None:
    op.drop_index("ix_ai_job_thread", table_name="ai_job", schema="admin")
    op.drop_index("ix_ai_job_user_status_ack", table_name="ai_job", schema="admin")
    op.drop_index("ix_ai_job_user_created", table_name="ai_job", schema="admin")
    op.drop_table("ai_job", schema="admin")
