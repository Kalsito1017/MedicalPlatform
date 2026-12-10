"""shorten legacy auto-generated AI thread titles

Revision ID: d8e9f0a1b2c3
Revises: b7c8d9e0f1a2
Create Date: 2026-12-10

The original thread creator stored the first question truncated to 80 chars.
This data-only migration replaces only titles that still exactly match that
old auto-generated value with the deterministic concise title. A manually
renamed title does not match the old value and is preserved.
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d8e9f0a1b2c3"
down_revision: Union[str, None] = "b7c8d9e0f1a2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    from app.services.ai_threads import title_for_question

    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            r"""
            SELECT t.id, t.title, m.content
            FROM admin.ai_thread AS t
            JOIN LATERAL (
                SELECT content
                FROM admin.ai_message
                WHERE thread_id = t.id AND role = 'user'
                ORDER BY created_at ASC, id ASC
                LIMIT 1
            ) AS m ON true
            """
        )
    ).mappings().all()
    for row in rows:
        first_question = str(row["content"] or "")
        old_auto_title = " ".join(first_question.split())[:80].rstrip() or "New conversation"
        if str(row["title"] or "") != old_auto_title:
            continue
        concise = title_for_question(first_question)
        if concise and concise != row["title"]:
            bind.execute(
                sa.text("UPDATE admin.ai_thread SET title = :title WHERE id = :id"),
                {"title": concise, "id": row["id"]},
            )


def downgrade() -> None:
    # The old truncated titles are not recoverable after a deliberate
    # presentation change; leaving concise titles is the safe downgrade.
    pass
