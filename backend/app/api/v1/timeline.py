"""Unified patient timeline and read-only clinical note endpoints."""
from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import DbSession, RequestId, reject_unknown_query
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.authorization.policy import Principal, principal_has_permission, require_permission
from app.errors import NotFound, ValidationFailed
from app.schemas.timeline import ClinicalNoteOut, TimelineItemOut, TimelinePageOut
from app.services import timeline as timeline_service
from app.services.access import check_patient_access

router = APIRouter(tags=["timeline"])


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


@router.get("/patients/{patient_id}/timeline", response_model=TimelinePageOut)
async def get_patient_timeline(
    patient_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    types: str | None = Query(default=None, max_length=200),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    _unknown: None = Depends(
        reject_unknown_query(
            "types", "from_date", "to_date", "limit", "offset"
        )
    ),
    principal: Principal = Depends(require_permission("patient:read")),
) -> TimelinePageOut:
    if not await check_patient_access(principal, patient_id, db=db):
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="patient.timeline.read",
            patient_id=patient_id,
            outcome="denied",
        )
        raise NotFound()
    requested: tuple[str, ...] | None = None
    if types is not None:
        parts = [part.strip() for part in types.split(",")]
        if not parts or any(not part for part in parts):
            raise ValidationFailed("types must be a comma-separated list of event types.")
        if len(set(parts)) != len(parts):
            raise ValidationFailed("types must not repeat event types.")
        requested = tuple(parts)
    allowed = tuple(
        kind
        for kind in timeline_service.ALL_KINDS
        if principal_has_permission(principal, timeline_service.KIND_PERMISSIONS[kind])
    )
    items, total = await timeline_service.list_timeline(
        db,
        patient_id,
        allowed_kinds=allowed,
        requested_kinds=requested,
        from_date=from_date,
        to_date=to_date,
        limit=limit,
        offset=offset,
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="patient.timeline.read",
        patient_id=patient_id,
        outcome="success",
    )
    return TimelinePageOut(
        items=[TimelineItemOut(**item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
        available_types=list(allowed),
    )


@router.get("/patients/{patient_id}/notes/{note_id}", response_model=ClinicalNoteOut)
async def get_patient_note(
    patient_id: uuid.UUID,
    note_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("patient:read")),
) -> ClinicalNoteOut:
    if not await check_patient_access(principal, patient_id, db=db):
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="clinical_note.read",
            patient_id=patient_id,
            outcome="denied",
            resource_type="clinical_note",
            resource_id=str(note_id),
        )
        raise NotFound()
    found = await timeline_service.get_note(db, patient_id, note_id)
    if found is None:
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action="clinical_note.read",
            patient_id=patient_id,
            outcome="denied",
            resource_type="clinical_note",
            resource_id=str(note_id),
        )
        raise NotFound()
    note, author = found
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="clinical_note.read",
        patient_id=patient_id,
        outcome="success",
        resource_type="clinical_note",
        resource_id=str(note.id),
    )
    return ClinicalNoteOut(
        id=note.id,
        patient_id=note.patient_id,
        encounter_id=note.encounter_id,
        note_type=note.note_type,
        symptoms=note.symptoms,
        assessment=note.assessment,
        proposed_plan=note.proposed_plan,
        body=note.body,
        author_display_name=author,
        created_at=note.created_at,
        updated_at=note.updated_at,
    )
