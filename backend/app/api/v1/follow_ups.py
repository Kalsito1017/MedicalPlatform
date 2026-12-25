"""Patient follow-up / recall endpoints (explicit clinician records)."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request
from fastapi import status as http_status

from app.api.deps import DbSession, Pagination, RequestId, reject_unknown_query
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.authorization.policy import Principal, require_permission
from app.errors import NotFound
from app.schemas.common import Page
from app.schemas.follow_up import FollowUpCreate, FollowUpOut, FollowUpUpdate
from app.services import follow_ups as follow_ups_service
from app.services.access import check_patient_access

router = APIRouter(tags=["follow-ups"])


async def _audit(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
    action: str,
    patient_id: uuid.UUID,
    outcome: str,
    resource_type: str = "patient",
    resource_id: str | None = None,
) -> None:
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id or str(patient_id),
        outcome=outcome,
        request_id=request_id,
        ip=client_ip(request),
    )
    await db.commit()


@router.get("/patients/{patient_id}/follow-ups", response_model=Page[FollowUpOut])
async def list_patient_follow_ups(
    patient_id: uuid.UUID,
    request: Request,
    db: DbSession,
    pagination: Pagination,
    request_id: RequestId,
    _unknown: None = Depends(reject_unknown_query("limit", "offset")),
    principal: Principal = Depends(require_permission("followup:read")),
) -> Page[FollowUpOut]:
    allowed = await check_patient_access(principal, patient_id, db=db)
    if not allowed:
        await _audit(
            db, request=request, request_id=request_id, principal=principal,
            action="followup.read", patient_id=patient_id, outcome="denied",
        )
        raise NotFound()
    rows, total = await follow_ups_service.list_follow_ups(
        db, patient_id, limit=pagination.limit, offset=pagination.offset
    )
    today = follow_ups_service.clinic_today()
    items = [
        FollowUpOut(**follow_ups_service.follow_up_payload(row, today))
        for row in rows
    ]
    await _audit(
        db, request=request, request_id=request_id, principal=principal,
        action="followup.read", patient_id=patient_id, outcome="success",
    )
    return Page[FollowUpOut](
        items=items,
        total=total,
        limit=pagination.limit,
        offset=pagination.offset,
    )


@router.post(
    "/patients/{patient_id}/follow-ups",
    response_model=FollowUpOut,
    status_code=http_status.HTTP_201_CREATED,
)
async def create_patient_follow_up(
    patient_id: uuid.UUID,
    payload: FollowUpCreate,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("followup:write")),
) -> FollowUpOut:
    allowed = await check_patient_access(principal, patient_id, db=db)
    if not allowed:
        await _audit(
            db, request=request, request_id=request_id, principal=principal,
            action="followup.create", patient_id=patient_id, outcome="denied",
        )
        raise NotFound()
    row = await follow_ups_service.create_follow_up(
        db,
        patient_id=patient_id,
        reason=payload.reason,
        due_date=payload.due_date,
        encounter_id=payload.encounter_id,
        created_by=principal.user_uuid,
    )
    result = FollowUpOut(
        **follow_ups_service.follow_up_payload(row, follow_ups_service.clinic_today())
    )
    await _audit(
        db, request=request, request_id=request_id, principal=principal,
        action="followup.create", patient_id=patient_id, outcome="success",
        resource_type="follow_up", resource_id=str(row.id),
    )
    return result


@router.patch(
    "/patients/{patient_id}/follow-ups/{follow_up_id}", response_model=FollowUpOut
)
async def update_patient_follow_up(
    patient_id: uuid.UUID,
    follow_up_id: uuid.UUID,
    payload: FollowUpUpdate,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("followup:write")),
) -> FollowUpOut:
    allowed = await check_patient_access(principal, patient_id, db=db)
    if not allowed:
        await _audit(
            db, request=request, request_id=request_id, principal=principal,
            action="followup.update", patient_id=patient_id, outcome="denied",
        )
        raise NotFound()
    try:
        row = await follow_ups_service.update_follow_up(
            db,
            patient_id=patient_id,
            follow_up_id=follow_up_id,
            reason=payload.reason,
            due_date=payload.due_date,
            status=payload.status,
            actor_id=principal.user_uuid,
        )
    except NotFound:
        await _audit(
            db, request=request, request_id=request_id, principal=principal,
            action="followup.update", patient_id=patient_id, outcome="denied",
            resource_type="follow_up", resource_id=str(follow_up_id),
        )
        raise
    result = FollowUpOut(
        **follow_ups_service.follow_up_payload(row, follow_ups_service.clinic_today())
    )
    await _audit(
        db, request=request, request_id=request_id, principal=principal,
        action="followup.update", patient_id=patient_id, outcome="success",
        resource_type="follow_up", resource_id=str(row.id),
    )
    return result
