"""add lab review inbox, follow-up lab links and waiting-room statuses

Revision ID: d5e6f7a8b9c0
Revises: b2c3d4e5f6a7
Create Date: 2026-12-24
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d5e6f7a8b9c0"
down_revision: Union[str, None] = "b2c3d4e5f6a7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Lab review workflow state.
    op.create_table(
        "lab_review",
        sa.Column("lab_result_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.Text(), server_default="open", nullable=False),
        sa.Column("assigned_to", sa.Uuid(), nullable=True),
        sa.Column("acknowledged_by", sa.Uuid(), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("follow_up_id", sa.Uuid(), nullable=True),
        sa.Column("reviewed_by", sa.Uuid(), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint(
            "status IN ('open', 'acknowledged', 'followed_up', 'reviewed')",
            name="ck_lab_review_status",
        ),
        sa.ForeignKeyConstraint(
            ["assigned_to"], ["admin.staff_user.id"],
            name=op.f("fk_lab_review_assigned_to_staff_user"), ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["acknowledged_by"], ["admin.staff_user.id"],
            name=op.f("fk_lab_review_acknowledged_by_staff_user"), ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["follow_up_id"], ["patients.follow_up.id"],
            name=op.f("fk_lab_review_follow_up_id_follow_up"), ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["reviewed_by"], ["admin.staff_user.id"],
            name=op.f("fk_lab_review_reviewed_by_staff_user"), ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["admin.staff_user.id"],
            name=op.f("fk_lab_review_created_by_staff_user"), ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["lab_result_id"], ["laboratory.lab_result.id"],
            name=op.f("fk_lab_review_lab_result_id_lab_result"), ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("lab_result_id", name=op.f("pk_lab_review")),
        schema="patients",
    )
    op.create_index(
        "ix_lab_review_status_updated", "lab_review", ["status", "updated_at"],
        unique=False, schema="patients",
    )
    op.create_index(
        "ix_lab_review_assigned_to", "lab_review", ["assigned_to"],
        unique=False, schema="patients",
    )

    # 2. Reverse link from follow-up to the abnormal lab that generated it.
    op.add_column(
        "follow_up",
        sa.Column("lab_result_id", sa.Uuid(), nullable=True),
        schema="patients",
    )
    op.create_foreign_key(
        op.f("fk_follow_up_lab_result_id_lab_result"),
        "follow_up",
        "lab_result",
        ["lab_result_id"],
        ["id"],
        source_schema="patients",
        referent_schema="laboratory",
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_follow_up_lab_result_id", "follow_up", ["lab_result_id"],
        unique=False, schema="patients",
    )

    # 3. Waiting room / check-in statuses and transition timestamps.
    op.drop_constraint("ck_appointment_status", "appointment", schema="scheduling", type_="check")
    op.create_check_constraint(
        "ck_appointment_status",
        "appointment",
        "status IN ('scheduled', 'confirmed', 'arrived', 'in_room', "
        "'completed', 'cancelled', 'no_show')",
        schema="scheduling",
    )
    op.drop_constraint("ck_appointment_event_old_status", "appointment_event", schema="scheduling", type_="check")
    op.drop_constraint("ck_appointment_event_new_status", "appointment_event", schema="scheduling", type_="check")
    op.create_check_constraint(
        "ck_appointment_event_old_status",
        "appointment_event",
        "old_status IS NULL OR old_status IN ('scheduled', 'confirmed', 'arrived', "
        "'in_room', 'completed', 'cancelled', 'no_show')",
        schema="scheduling",
    )
    op.create_check_constraint(
        "ck_appointment_event_new_status",
        "appointment_event",
        "new_status IS NULL OR new_status IN ('scheduled', 'confirmed', 'arrived', "
        "'in_room', 'completed', 'cancelled', 'no_show')",
        schema="scheduling",
    )
    op.add_column(
        "appointment", sa.Column("arrived_at", sa.DateTime(timezone=True), nullable=True),
        schema="scheduling",
    )
    op.add_column(
        "appointment", sa.Column("roomed_at", sa.DateTime(timezone=True), nullable=True),
        schema="scheduling",
    )

    # 4. Permission catalogue.
    for key, desc in (
        ("labreview:read", "View the abnormal lab review inbox."),
        ("labreview:triage", "Acknowledge, assign and create linked follow-ups for abnormal lab results."),
        ("labreview:signoff", "Give final clinical review sign-off on abnormal lab results."),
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


def downgrade() -> None:
    op.execute(
        sa.text(
            "DELETE FROM admin.permission WHERE key IN "
            "('labreview:read', 'labreview:triage', 'labreview:signoff')"
        )
    )
    op.drop_column("appointment", "roomed_at", schema="scheduling")
    op.drop_column("appointment", "arrived_at", schema="scheduling")
    op.drop_constraint("ck_appointment_event_new_status", "appointment_event", schema="scheduling", type_="check")
    op.drop_constraint("ck_appointment_event_old_status", "appointment_event", schema="scheduling", type_="check")
    # Normalize waiting-room values before restoring the narrower legacy checks.
    op.execute(
        sa.text(
            "UPDATE scheduling.appointment SET status = 'confirmed' "
            "WHERE status IN ('arrived', 'in_room')"
        )
    )
    op.execute(
        sa.text(
            "UPDATE scheduling.appointment_event SET old_status = 'confirmed' "
            "WHERE old_status IN ('arrived', 'in_room')"
        )
    )
    op.execute(
        sa.text(
            "UPDATE scheduling.appointment_event SET new_status = 'confirmed' "
            "WHERE new_status IN ('arrived', 'in_room')"
        )
    )
    op.create_check_constraint(
        "ck_appointment_event_old_status",
        "appointment_event",
        "old_status IS NULL OR old_status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')",
        schema="scheduling",
    )
    op.create_check_constraint(
        "ck_appointment_event_new_status",
        "appointment_event",
        "new_status IS NULL OR new_status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')",
        schema="scheduling",
    )
    op.drop_constraint("ck_appointment_status", "appointment", schema="scheduling", type_="check")
    op.create_check_constraint(
        "ck_appointment_status",
        "appointment",
        "status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')",
        schema="scheduling",
    )
    op.drop_index("ix_follow_up_lab_result_id", table_name="follow_up", schema="patients")
    op.drop_constraint(
        op.f("fk_follow_up_lab_result_id_lab_result"), "follow_up",
        schema="patients", type_="foreignkey",
    )
    op.drop_column("follow_up", "lab_result_id", schema="patients")
    op.drop_index("ix_lab_review_assigned_to", table_name="lab_review", schema="patients")
    op.drop_index("ix_lab_review_status_updated", table_name="lab_review", schema="patients")
    op.drop_table("lab_review", schema="patients")
