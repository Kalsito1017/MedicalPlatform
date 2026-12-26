"""Role/permission policy — source of truth for the docs/API.md permission matrix.

Three roles only (owner decision, 2026-10-26: `tech_admin` was removed from the
system entirely). `analytics:read` is declared now for the analytics page that a
later wave builds.

| Permission        | doctor | nurse | clinical_admin (Admin) |
|-------------------|--------|-------|------------------------|
| patient:read      | yes    | yes   | yes                    |
| patient:create    | yes    | yes*  | yes                    |
| patient:write     | yes    | no    | yes                    |
| patient:delete    | no     | no    | yes                    |
| message:read      | yes    | yes   | yes                    |
| message:write     | yes    | yes   | yes                    |
| logs:read         | no     | no    | yes                    |
| lab:read          | yes    | yes   | yes                    |
| prescription:read | yes    | yes   | yes                    |
| staff:read        | no     | no    | yes                    |
| staff:manage      | no     | no    | yes                    |
| role:assign       | no     | no    | yes                    |
| audit:read        | no     | no    | yes                    |
| analytics:read    | no     | no    | yes                    |
| appointment:read  | yes    | yes   | yes                    |
| appointment:write | yes    | yes*  | yes                    |
| appointment:manage_availability | yes | no | yes             |
| appointment:export | yes   | no    | yes                    |
| followup:read     | yes    | yes   | yes                    |
| followup:write    | yes    | yes*  | yes                    |
| labreview:read    | yes    | yes   | yes                    |
| labreview:triage  | yes    | yes*  | yes                    |
| labreview:assign  | no     | no    | yes                    |
| labreview:signoff | yes    | no    | yes                    |

* The Nurse defaults can be disabled per clinic in the Admin panel via the
curated overrides in app.services.role_policy (stored in
`admin.permission_policy`); see docs/API.md "Role permission policy". The
default matrix above is still the source of truth for role defaults.

Deny by default: unknown roles have no permissions, unknown permissions are
never granted, and the absence of an authenticated principal is a denial.

`require_permission(...)` is the shared FastAPI dependency. `principal_resolver`
(below) is wired at application startup (app.main) to the verified server-side
session lookup in app.auth.identity; before wiring — or when no valid session
cookie is presented — requests are denied (401) — never allowed by default.
"""
from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass, field
from enum import Enum
from typing import Literal

from fastapi import Request

from app.errors import Forbidden, Unauthenticated

PermissionLiteral = Literal[
    "patient:read",
    "patient:create",
    "patient:write",
    "patient:delete",
    "message:read",
    "message:write",
    "logs:read",
    "lab:read",
    "prescription:read",
    "staff:read",
    "staff:manage",
    "role:assign",
    "audit:read",
    "analytics:read",
    "appointment:read",
    "appointment:write",
    "appointment:manage_availability",
    "appointment:export",
    "followup:read",
    "followup:write",
    "labreview:read",
    "labreview:triage",
    "labreview:assign",
    "labreview:signoff",
]

RoleLiteral = Literal["doctor", "nurse", "clinical_admin"]


class Permission(str, Enum):
    PATIENT_READ = "patient:read"
    PATIENT_CREATE = "patient:create"
    PATIENT_WRITE = "patient:write"
    PATIENT_DELETE = "patient:delete"
    MESSAGE_READ = "message:read"
    MESSAGE_WRITE = "message:write"
    LOGS_READ = "logs:read"
    LAB_READ = "lab:read"
    PRESCRIPTION_READ = "prescription:read"
    STAFF_READ = "staff:read"
    STAFF_MANAGE = "staff:manage"
    ROLE_ASSIGN = "role:assign"
    AUDIT_READ = "audit:read"
    ANALYTICS_READ = "analytics:read"
    APPOINTMENT_READ = "appointment:read"
    APPOINTMENT_WRITE = "appointment:write"
    APPOINTMENT_MANAGE_AVAILABILITY = "appointment:manage_availability"
    APPOINTMENT_EXPORT = "appointment:export"
    FOLLOWUP_READ = "followup:read"
    FOLLOWUP_WRITE = "followup:write"
    LABREVIEW_READ = "labreview:read"
    LABREVIEW_TRIAGE = "labreview:triage"
    LABREVIEW_ASSIGN = "labreview:assign"
    LABREVIEW_SIGNOFF = "labreview:signoff"


class Role(str, Enum):
    DOCTOR = "doctor"
    NURSE = "nurse"
    CLINICAL_ADMIN = "clinical_admin"


ALL_PERMISSIONS: tuple[str, ...] = tuple(permission.value for permission in Permission)
ALL_ROLES: tuple[str, ...] = tuple(role.value for role in Role)

# Exact matrix from docs/API.md. Keys are role keys; values are permission sets.
ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    Role.DOCTOR.value: frozenset(
        {
            Permission.PATIENT_READ.value,
            Permission.PATIENT_CREATE.value,
            Permission.PATIENT_WRITE.value,
            Permission.MESSAGE_READ.value,
            Permission.MESSAGE_WRITE.value,
            Permission.LAB_READ.value,
            Permission.PRESCRIPTION_READ.value,
            Permission.APPOINTMENT_READ.value,
            Permission.APPOINTMENT_WRITE.value,
            Permission.APPOINTMENT_MANAGE_AVAILABILITY.value,
            Permission.APPOINTMENT_EXPORT.value,
            Permission.FOLLOWUP_READ.value,
            Permission.FOLLOWUP_WRITE.value,
            Permission.LABREVIEW_READ.value,
            Permission.LABREVIEW_TRIAGE.value,
            Permission.LABREVIEW_SIGNOFF.value,
        }
    ),
    Role.NURSE.value: frozenset(
        {
            Permission.PATIENT_READ.value,
            # Nurse patient registration is Admin-configurable (default on);
            # clinical-record edits (patient:write) remain Doctor/Admin only.
            Permission.PATIENT_CREATE.value,
            # Internal staff messaging is available to every staff role; this
            # grants no administrative or clinical write access.
            Permission.MESSAGE_READ.value,
            Permission.MESSAGE_WRITE.value,
            Permission.LAB_READ.value,
            Permission.PRESCRIPTION_READ.value,
            Permission.APPOINTMENT_READ.value,
            # Nurse scheduling/follow-up writes are policy-configurable (default on).
            Permission.APPOINTMENT_WRITE.value,
            Permission.FOLLOWUP_READ.value,
            Permission.FOLLOWUP_WRITE.value,
            Permission.LABREVIEW_READ.value,
            # Nurse lab triage is Admin-configurable (default on); final
            # clinical sign-off stays Doctor/Admin only.
            Permission.LABREVIEW_TRIAGE.value,
        }
    ),
    Role.CLINICAL_ADMIN.value: frozenset(ALL_PERMISSIONS),
}


@dataclass(frozen=True)
class Principal:
    """Verified acting identity. Built server-side only, never from request input."""

    user_id: str | None
    roles: tuple[str, ...] = field(default_factory=tuple)
    is_active: bool = True
    email: str | None = None
    permissions: frozenset[str] = field(default_factory=frozenset)

    def __post_init__(self) -> None:
        # Roles imply the default matrix when a caller does not pass an
        # explicitly resolved effective permission set.
        if not self.permissions and self.roles:
            object.__setattr__(self, "permissions", permissions_for_roles(self.roles))

    @property
    def user_uuid(self) -> uuid.UUID | None:
        """The user id as UUID (None for non-UUID placeholders used in unit tests)."""
        try:
            return uuid.UUID(str(self.user_id)) if self.user_id is not None else None
        except ValueError:
            return None


# Extension point for the auth layer: app.main sets this to app.auth.identity's
# resolver, which reads the session cookie and loads the verified session+user.
# None => nobody is ever authenticated (deny by default).
principal_resolver: Callable[[Request], Awaitable[Principal | None]] | None = None


def permissions_for_roles(roles: Iterable[str]) -> frozenset[str]:
    """Effective permissions for a set of role keys. Unknown roles contribute nothing."""
    permissions: set[str] = set()
    for role in roles:
        permissions |= ROLE_PERMISSIONS.get(role, frozenset())
    return frozenset(permissions)


def has_permission(roles: Iterable[str], permission: PermissionLiteral | Permission | str) -> bool:
    """Deny by default: only an explicit policy grant allows the action."""
    permission_key = permission.value if isinstance(permission, Permission) else str(permission)
    if permission_key not in ALL_PERMISSIONS:
        return False
    return permission_key in permissions_for_roles(roles)


def principal_has_permission(principal: Principal | None, permission: PermissionLiteral | Permission | str) -> bool:
    """Check a resolved principal's effective permission set (policy-aware)."""
    if principal is None:
        return False
    key = permission.value if isinstance(permission, Permission) else str(permission)
    if key not in ALL_PERMISSIONS:
        return False
    if principal.permissions:
        return key in principal.permissions
    return has_permission(principal.roles, key)


def require_permission(permission: PermissionLiteral | Permission) -> Callable[[Request], Awaitable[Principal]]:
    """FastAPI dependency factory enforcing a single permission.

    Raises 401 (unauthenticated) when no verified principal exists and 403
    (forbidden) when the principal's roles do not grant the permission. The
    resolved Principal is returned so handlers can use it for auditing.

    Identity resolution order:
      1. request.state.principal, if a middleware/dependency already set it;
      2. the module-level principal_resolver hook (wired by app.main).

    Every 403 denial writes an `authz.denied` audit event on its own committed
    transaction before raising, so denials are audited even though the request
    fails (docs/SECURITY.md audit inventory).
    """

    async def _dependency(request: Request) -> Principal:
        principal: Principal | None = getattr(request.state, "principal", None)
        if principal is None and principal_resolver is not None:
            principal = await principal_resolver(request)
        if principal is None or not principal.is_active:
            raise Unauthenticated()
        if not principal_has_permission(principal, permission):
            permission_key = permission.value if isinstance(permission, Permission) else str(permission)
            from app.audit.logger import record_audit_event

            await record_audit_event(
                actor_user_id=principal.user_uuid,
                action="authz.denied",
                resource_type="permission",
                resource_id=permission_key,
                outcome="denied",
                request_id=getattr(request.state, "request_id", "") or None,
            )
            raise Forbidden()
        return principal

    return _dependency


def role_keys() -> Sequence[str]:
    """All known role keys (used by seeding and validation)."""
    return ALL_ROLES
