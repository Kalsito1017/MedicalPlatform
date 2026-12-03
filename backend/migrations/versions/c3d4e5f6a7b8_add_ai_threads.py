"""add private multi-turn AI threads and messages

Revision ID: c3d4e5f6a7b8
Revises: a1b2c3d4e5f6
Create Date: 2026-12-03

Additive to the legacy per-exchange `admin.ai_conversation` history. Every
legacy exchange is backfilled as its own historical thread with a user and an
assistant message; no legacy rows are deleted. General threads have
`patient_id = NULL`; patient-scoped threads retain the explicit patient id and
are reauthorized by the API.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c3d4e5f6a7b8"
down_revision: Union[str, None] = "a1b2c3d4e5f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_thread",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("patient_id", sa.Uuid(), nullable=True),
        sa.Column("title", sa.Text(), nullable=False, server_default=sa.text("'New conversation'")),
        sa.Column("pinned", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["admin.staff_user.id"],
            name=op.f("fk_ai_thread_user_id_staff_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_thread")),
        schema="admin",
    )
    op.create_index(
        "ix_ai_thread_user_updated",
        "ai_thread",
        ["user_id", "updated_at", "id"],
        unique=False,
        schema="admin",
    )
    op.create_index(
        "ix_ai_thread_user_pinned_updated",
        "ai_thread",
        ["user_id", "pinned", "updated_at"],
        unique=False,
        schema="admin",
    )

    op.create_table(
        "ai_message",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("thread_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False, server_default=sa.text("'typed'")),
        sa.Column("used_tools", sa.Text(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column("citations", sa.Text(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("role IN ('user', 'assistant')", name="ck_ai_message_role"),
        sa.CheckConstraint("source IN ('typed', 'voice')", name="ck_ai_message_source"),
        sa.ForeignKeyConstraint(
            ["thread_id"],
            ["admin.ai_thread.id"],
            name=op.f("fk_ai_message_thread_id_ai_thread"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_message")),
        schema="admin",
    )
    op.create_index(
        "ix_ai_message_thread_created",
        "ai_message",
        ["thread_id", "created_at", "id"],
        unique=False,
        schema="admin",
    )

    # Preserve every legacy exchange as one historical thread. Reusing the
    # conversation id as the thread id keeps deletion/ownership mapping simple.
    op.execute(
        sa.text(
            """
            INSERT INTO admin.ai_thread
                (id, user_id, patient_id, title, pinned, created_at, updated_at)
            SELECT
                ac.id,
                ac.user_id,
                ac.patient_id,
                COALESCE(
                    NULLIF(btrim(left(regexp_replace(ac.question, '\\s+', ' ', 'g'), 80)), ''),
                    'New conversation'
                ),
                false,
                ac.created_at,
                ac.created_at
            FROM admin.ai_conversation AS ac
            ON CONFLICT (id) DO NOTHING;
            """
        )
    )
    op.execute(
        sa.text(
            """
            INSERT INTO admin.ai_message
                (id, thread_id, role, content, source, used_tools, citations, model, created_at)
            SELECT
                gen_random_uuid(), ac.id, 'user', ac.question, 'typed', '[]', '[]', NULL, ac.created_at
            FROM admin.ai_conversation AS ac
            UNION ALL
            SELECT
                gen_random_uuid(), ac.id, 'assistant', ac.answer, 'typed',
                ac.used_tools, ac.citations, ac.model,
                ac.created_at + interval '1 millisecond'
            FROM admin.ai_conversation AS ac;
            """
        )
    )


def downgrade() -> None:
    op.drop_index("ix_ai_message_thread_created", table_name="ai_message", schema="admin")
    op.drop_table("ai_message", schema="admin")
    op.drop_index("ix_ai_thread_user_pinned_updated", table_name="ai_thread", schema="admin")
    op.drop_index("ix_ai_thread_user_updated", table_name="ai_thread", schema="admin")
    op.drop_table("ai_thread", schema="admin")
