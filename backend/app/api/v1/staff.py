"""Staff and role administration endpoints (docs/API.md).

Authorization: `staff:read` / `staff:manage` / `role:assign` via
`require_permission` (401 anonymous, 403 denied). Mutation endpoints are also
CSRF-protected (see app.auth.csrf).

Guards (audited):
- Self role assignment is refused with 403 "Self role assignment is not
  permitted" — role changes never target the acting account, so no grant can
  extend the actor's own access (docs/SECURITY.md threat model).
- Removing the `clinical_admin` role from — or deactivating — the last ACTIVE
  staff user holding `clinical_admin` is refused with 409 `conflict` (at least
  one active Admin must remain; `tech_admin` no longer exists).
- Deactivating an account revokes all of that account's sessions immediately.
- PATCH cannot change roles (the schema rejects unknown fields).

Role changes take effect for existing sessions on their NEXT request:
permissions are recomputed from the database per request (app.auth.identity),
nothing is cached in the cookie (docs/ARCHITECTURE.md (c)).

Password source for POST /staff (flagged in app.schemas.staff.StaffCreate):
optional request field `password`; when omitted the server generates a strong
random password returned ONCE in the 201 body. Plaintext is never logged or
audited — only the argon2id hash is stored.

POST /staff also honours an optional `Idempotency-Key` header (app.api.
idempotency, docs/API.md "Idempotent mutations"): replays return the recorded
response instead of creating a second account, the same key with a different
payload is 409 `conflict`, and the one-time generated password is never stored
in the idempotency record.
"""
from __future__ import annotations

import secrets
import uuid

from fastapi import APIRouter, Depends, Request, Response
from fastapi import status as http_status
from fastapi.responses import JSONResponse

from app.api.deps import DbSession, Pagination, RequestId, reject_unknown_query
from app.api.idempotency import (
    ENDPOINT_STAFF_CREATE,
    IdempotencyContext,
    IdempotencyKey,
)
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.auth.passwords import hash_password
from app.auth.sessions import hash_session_token
from app.authorization.policy import (
    Principal,
    require_permission,
)
from app.errors import Conflict, Forbidden, NotFound
from app.schemas.common import Page
from app.schemas.staff import (
    PermissionPolicyEntryOut,
    PermissionPolicyListOut,
    PermissionPolicyUpdate,
    RoleAssignment,
    RoleKey,
    SessionRevokeOut,
    StaffCreate,
    StaffCreateOut,
    StaffSessionOut,
    StaffUpdate,
    StaffUserOut,
)
from app.services import role_policy as role_policy_service
from app.services import staff as staff_service

router = APIRouter(prefix="/staff", tags=["staff"])

SELF_ASSIGNMENT_MESSAGE = "Self role assignment is not permitted"


async def _audit(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
    action: str,
    resource_type: str,
    resource_id: str | None,
    outcome: str,
) -> None:
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        outcome=outcome,
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()


async def _load_user_or_404(db, user_id: uuid.UUID):
    user = await staff_service.get_staff_user(db, user_id)
    if user is None:
        raise NotFound()
    return user


@router.get("", response_model=Page[StaffUserOut])
async def list_staff(
    db: DbSession,
    pagination: Pagination,
    _unknown: None = Depends(reject_unknown_query("limit", "offset")),
    _principal: Principal = Depends(require_permission("staff:read")),
) -> Page[StaffUserOut]:
    """Paginated staff accounts. Never returns password hashes or tokens."""
    users, total = await staff_service.list_staff_users(
        db, limit=pagination.limit, offset=pagination.offset
    )
    roles_by_user = await staff_service.get_roles_for_users(db, [user.id for user in users])
    return Page[StaffUserOut](
        items=[staff_service.to_staff_user_out(user, roles_by_user.get(user.id, [])) for user in users],
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


@router.post("", response_model=StaffCreateOut, status_code=http_status.HTTP_201_CREATED)
async def create_staff(
    payload: StaffCreate,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    idem_key: IdempotencyKey,
    principal: Principal = Depends(require_permission("staff:manage")),
) -> StaffCreateOut | JSONResponse:
    """Create one staff account (201).

    Idempotency (docs/API.md "Idempotent mutations"): when the request carries
    an `Idempotency-Key`, a REPLAY of the same key + payload within the
    retention window returns the recorded response with
    `Idempotency-Replayed: true` and creates NO second account (and writes no
    second audit event); the same key with a different payload is 409
    `conflict`. The one-time generated password is never stored in the
    idempotency record - replays return `generated_password: null`.
    """
    idem = IdempotencyContext.build(
        key=idem_key,
        user_id=principal.user_uuid,
        endpoint=ENDPOINT_STAFF_CREATE,
        payload=payload.model_dump(mode="json"),
    )
    if idem is not None:
        replay = await idem.lookup(db)
        if replay is not None:
            return replay.response()

    generated_password: str | None = None
    plaintext_password = payload.password
    if plaintext_password is None:
        generated_password = secrets.token_urlsafe(12)
        plaintext_password = generated_password

    user = await staff_service.create_staff_user(
        db,
        email=payload.email,
        display_name=payload.display_name,
        password_hash=hash_password(plaintext_password),
        is_active=payload.is_active,
    )
    body = StaffCreateOut(
        user=staff_service.to_staff_user_out(user, []),
        generated_password=generated_password,
    )
    if idem is not None:
        stored = body.model_dump(mode="json")
        # Secrets never land in the record: a one-time password is shown once.
        stored["generated_password"] = None
        replay = await idem.record(db, status_code=201, body=stored)
        if replay is not None:
            return replay.response()
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="staff.create",
        resource_type="staff_user",
        resource_id=str(user.id),
        outcome="success",
    )
    return body


@router.get("/sessions", response_model=Page[StaffSessionOut])
async def list_staff_sessions(
    request: Request,
    db: DbSession,
    pagination: Pagination,
    _unknown: None = Depends(reject_unknown_query("limit", "offset")),
    principal: Principal = Depends(require_permission("staff:read")),
) -> Page[StaffSessionOut]:
    """List active sessions across staff accounts (metadata only, no tokens)."""
    rows, total = await staff_service.list_active_sessions(
        db, limit=pagination.limit, offset=pagination.offset
    )
    settings = request.app.state.settings
    raw_token = request.cookies.get(settings.session_cookie_name)
    current_hash = hash_session_token(raw_token) if raw_token else None
    return Page[StaffSessionOut](
        items=[
            StaffSessionOut(
                id=session.id,
                user_id=user.id,
                user_email=user.email,
                user_display_name=user.display_name,
                is_current=bool(current_hash and session.token_hash == current_hash),
                created_at=session.created_at,
                last_seen_at=session.last_seen_at,
                expires_at=session.expires_at,
                ip=session.ip,
                user_agent=session.user_agent,
            )
            for session, user in rows
        ],
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


@router.post("/sessions/{session_id}/revoke", status_code=http_status.HTTP_204_NO_CONTENT)
async def revoke_staff_session(
    session_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("staff:manage")),
) -> Response:
    if not await staff_service.revoke_session_by_id(db, session_id):
        raise NotFound()
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="session.revoke",
        resource_type="user_session",
        resource_id=str(session_id),
        outcome="success",
    )
    return Response(status_code=http_status.HTTP_204_NO_CONTENT)


@router.get("/permission-policy", response_model=PermissionPolicyListOut)
async def get_permission_policy(
    db: DbSession,
    _principal: Principal = Depends(require_permission("staff:read")),
) -> PermissionPolicyListOut:
    """Configurable Nurse role-permission overrides with defaults and effective values."""
    items = await role_policy_service.list_permission_policy(db)
    return PermissionPolicyListOut(items=[PermissionPolicyEntryOut(**item) for item in items])


@router.put(
    "/permission-policy/{role_key}/{permission_key}",
    response_model=PermissionPolicyEntryOut,
)
async def update_permission_policy(
    role_key: str,
    permission_key: str,
    payload: PermissionPolicyUpdate,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("staff:manage")),
) -> PermissionPolicyEntryOut:
    """Enable or disable one curated delegated permission (Admin only, audited).

    Only the explicit allowlist in app.services.role_policy is accepted; any
    other role/permission pair is 404 so this screen can never grant staff,
    audit or clinical-record write access.
    """
    item = await role_policy_service.set_permission_policy(
        db,
        role_key=role_key,
        permission_key=permission_key,
        enabled=payload.enabled,
        updated_by=principal.user_uuid,
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="permission.policy.grant" if payload.enabled else "permission.policy.revoke",
        resource_type="permission_policy",
        resource_id=f"{role_key}:{permission_key}",
        outcome="success",
    )
    return PermissionPolicyEntryOut(**item)


@router.post("/{user_id}/sessions/revoke", response_model=SessionRevokeOut)
async def revoke_staff_user_sessions(
    user_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("staff:manage")),
) -> SessionRevokeOut:
    user = await _load_user_or_404(db, user_id)
    revoked = await staff_service.deactivate_user_sessions(db, user.id)
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="session.revoke_all",
        resource_type="staff_user",
        resource_id=str(user.id),
        outcome="success",
    )
    return SessionRevokeOut(revoked=revoked)


@router.patch("/{user_id}", response_model=StaffUserOut)
async def update_staff(
    user_id: uuid.UUID,
    payload: StaffUpdate,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("staff:manage")),
) -> StaffUserOut:
    user = await _load_user_or_404(db, user_id)
    was_active = user.is_active

    if payload.is_active is False and was_active:
        # Last-admin protection runs BEFORE the update, while the account is
        # still active: deactivating the last active clinical_admin is refused.
        try:
            await staff_service.ensure_not_last_active_admin(db, user)
        except Conflict:
            await _audit(
                db,
                request=request,
                request_id=request_id,
                principal=principal,
                action="staff.deactivate",
                resource_type="staff_user",
                resource_id=str(user.id),
                outcome="denied",
            )
            raise

    await staff_service.update_staff_user(
        db, user, display_name=payload.display_name, is_active=payload.is_active
    )

    if payload.is_active is False and was_active:
        # Deactivation is effective immediately: every session is revoked and
        # the user also stops resolving because inactive users are rejected.
        await staff_service.deactivate_user_sessions(db, user.id)
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="staff.deactivate",
            resource_type="staff_user",
            resource_id=str(user.id),
            outcome="success",
        )
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="session.revoke_all",
            resource_type="staff_user",
            resource_id=str(user.id),
            outcome="success",
        )
    else:
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="staff.update",
            resource_type="staff_user",
            resource_id=str(user.id),
            outcome="success",
        )

    roles = await staff_service.get_user_roles(db, user.id)
    return staff_service.to_staff_user_out(user, roles)


@router.post("/{user_id}/roles", response_model=StaffUserOut)
async def assign_role(
    user_id: uuid.UUID,
    payload: RoleAssignment,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("role:assign")),
) -> StaffUserOut:
    user = await _load_user_or_404(db, user_id)

    if user.id == principal.user_uuid:
        # Self-escalation guard: role changes never target the acting account.
        # Refused unconditionally (docs/SECURITY.md threat model: "targeting
        # self -> 403"), so no grant can ever extend the actor's own access.
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="authz.denied",
            resource_type="user_role",
            resource_id=f"{user.id}:{payload.role}",
            outcome="denied",
        )
        raise Forbidden(SELF_ASSIGNMENT_MESSAGE)

    created = await staff_service.grant_role(
        db, user, payload.role, granted_by=principal.user_uuid
    )
    # Duplicate grants are idempotent: 200 with the unchanged account (no
    # second grant row is created).
    if created:
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="role.grant",
            resource_type="user_role",
            resource_id=f"{user.id}:{payload.role}",
            outcome="success",
        )
    roles = await staff_service.get_user_roles(db, user.id)
    return staff_service.to_staff_user_out(user, roles)


@router.delete("/{user_id}/roles/{role}", status_code=http_status.HTTP_204_NO_CONTENT)
async def remove_role(
    user_id: uuid.UUID,
    role: RoleKey,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("role:assign")),
) -> Response:
    user = await _load_user_or_404(db, user_id)
    try:
        removed = await staff_service.revoke_role(db, user, role, loc="path.role")
    except Conflict:
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="role.revoke",
            resource_type="user_role",
            resource_id=f"{user.id}:{role}",
            outcome="denied",
        )
        raise
    if not removed:
        # The user did not hold the role: nothing to revoke (concealed as 404).
        raise NotFound()
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="role.revoke",
        resource_type="user_role",
        resource_id=f"{user.id}:{role}",
        outcome="success",
    )
    return Response(status_code=http_status.HTTP_204_NO_CONTENT)
