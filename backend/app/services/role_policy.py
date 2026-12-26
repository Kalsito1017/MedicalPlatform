"""Clinic-configurable role permission overrides (admin panel policy).

The default matrix lives in :mod:`app.authorization.policy`. This module lets
an Admin toggle a small, explicit allowlist of delegated Nurse permissions
stored in ``admin.permission_policy``. Only those curated entries can be
overridden, so the policy screen can never be used to grant staff/audit
administration or clinical-record writes.

Effective permissions are resolved per request by the auth/session layer (and
by background AI jobs), so a toggle takes effect for existing sessions on
their next request. Every change is audited by the API layer.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.authorization.policy import ROLE_PERMISSIONS, permissions_for_roles
from app.errors import NotFound
from app.models.admin import PermissionPolicy


@dataclass(frozen=True)
class ConfigurablePermission:
    role: str
    permission: str
    description: str

    @property
    def default_enabled(self) -> bool:
        return self.permission in ROLE_PERMISSIONS.get(self.role, frozenset())

    @property
    def key(self) -> tuple[str, str]:
        return (self.role, self.permission)


CONFIGURABLE_PERMISSIONS: tuple[ConfigurablePermission, ...] = (
    ConfigurablePermission(
        role="nurse",
        permission="patient:create",
        description=(
            "Register new synthetic patient records when a patient arrives for the "
            "first time. Diagnosis/clinical edits remain restricted to Doctors and "
            "Admins."
        ),
    ),
    ConfigurablePermission(
        role="nurse",
        permission="appointment:write",
        description=(
            "Create, reschedule and cancel appointments for any doctor, including "
            "voice scheduling. Availability management and history export stay "
            "restricted to Doctors and Admins."
        ),
    ),
    ConfigurablePermission(
        role="nurse",
        permission="followup:write",
        description=(
            "Create follow-up requirements for patients and update their status "
            "(due, booked, completed, cancelled). Diagnosis/clinical edits remain "
            "restricted to Doctors and Admins."
        ),
    ),
    ConfigurablePermission(
        role="nurse",
        permission="labreview:triage",
        description=(
            "Acknowledge abnormal lab results and create linked follow-ups. "
            "Assigning a doctor and final clinical review sign-off remain "
            "restricted to Admins and Doctors respectively."
        ),
    ),
)

_BY_KEY: dict[tuple[str, str], ConfigurablePermission] = {
    spec.key: spec for spec in CONFIGURABLE_PERMISSIONS
}


def get_configurable_permission(role: str, permission: str) -> ConfigurablePermission | None:
    return _BY_KEY.get((role, permission))


async def effective_permissions_for_roles(
    db: AsyncSession, roles: tuple[str, ...] | list[str] | set[str]
) -> frozenset[str]:
    """Default role permissions plus any allowed policy overrides.

    Only roles that have configurable permissions trigger the extra lookup
    (currently Nurse), keeping the hot path unchanged for Doctor/Admin.
    """
    normalized = tuple(sorted({str(role) for role in roles if role}))
    permissions = set(permissions_for_roles(normalized))
    relevant_roles = sorted(
        {spec.role for spec in CONFIGURABLE_PERMISSIONS if spec.role in normalized}
    )
    if not relevant_roles:
        return frozenset(permissions)
    rows = await db.execute(
        select(
            PermissionPolicy.role_key,
            PermissionPolicy.permission_key,
            PermissionPolicy.enabled,
        ).where(PermissionPolicy.role_key.in_(relevant_roles))
    )
    allowed = {spec.key for spec in CONFIGURABLE_PERMISSIONS if spec.role in normalized}
    for role_key, permission_key, enabled in rows.all():
        if (role_key, permission_key) not in allowed:
            continue
        if enabled:
            permissions.add(permission_key)
        else:
            permissions.discard(permission_key)
    return frozenset(permissions)


def _entry_payload(
    spec: ConfigurablePermission, row: PermissionPolicy | None
) -> dict[str, object]:
    override_enabled = bool(row.enabled) if row is not None else None
    return {
        "role": spec.role,
        "permission": spec.permission,
        "description": spec.description,
        "default_enabled": spec.default_enabled,
        "enabled": override_enabled if override_enabled is not None else spec.default_enabled,
        "overridden": row is not None,
    }


async def list_permission_policy(db: AsyncSession) -> list[dict[str, object]]:
    rows = (
        await db.execute(
            select(PermissionPolicy).where(
                PermissionPolicy.role_key.in_(
                    sorted({spec.role for spec in CONFIGURABLE_PERMISSIONS})
                )
            )
        )
    ).scalars().all()
    by_key = {(row.role_key, row.permission_key): row for row in rows}
    return [
        _entry_payload(spec, by_key.get(spec.key)) for spec in CONFIGURABLE_PERMISSIONS
    ]


async def set_permission_policy(
    db: AsyncSession,
    *,
    role_key: str,
    permission_key: str,
    enabled: bool,
    updated_by: uuid.UUID | None,
) -> dict[str, object]:
    spec = get_configurable_permission(role_key, permission_key)
    if spec is None:
        raise NotFound()
    row = await db.get(
        PermissionPolicy,
        {"role_key": role_key, "permission_key": permission_key},
    )
    if enabled == spec.default_enabled:
        # Store only deviations from the default: reverting a toggle removes
        # the override so future default changes apply to this clinic.
        if row is not None:
            await db.delete(row)
            await db.flush()
        return _entry_payload(spec, None)
    if row is None:
        row = PermissionPolicy(
            role_key=role_key,
            permission_key=permission_key,
            enabled=enabled,
            updated_by=updated_by,
        )
        db.add(row)
    else:
        row.enabled = enabled
        row.updated_by = updated_by
    await db.flush()
    return _entry_payload(spec, row)
