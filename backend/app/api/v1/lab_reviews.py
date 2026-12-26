"""Abnormal lab review inbox endpoints (workflow only, no clinical advice)."""
from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select

from app.api.deps import DbSession, RequestId, reject_unknown_query
from app.audit.logger import write_audit_event
from app.auth.identity import client_ip
from app.authorization.policy import Principal, require_permission
from app.errors import NotFound
from app.models.lab import LabResult
from app.schemas.lab_review import (
    LabReviewAssignRequest,
    LabReviewCountsOut,
    LabReviewDoctorListOut,
    LabReviewDoctorOut,
    LabReviewFollowUpCreate,
    LabReviewItemOut,
    LabReviewPageOut,
)
from app.services import appointments as appointments_service
from app.services import lab_reviews as lab_reviews_service
from app.services.access import check_patient_access

router = APIRouter(prefix="/lab-reviews", tags=["lab-reviews"])


async def _audit(
    db,
    *,
    request: Request,
    request_id: str,
    principal: Principal,
    action: str,
    lab_result_id: uuid.UUID | None,
    outcome: str,
    resource_type: str = "lab_result",
    resource_id: str | None = None,
    commit: bool = True,
) -> None:
    await write_audit_event(
        db,
        actor_user_id=principal.user_uuid,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id or (str(lab_result_id) if lab_result_id is not None else None),
        outcome=outcome,
        request_id=request_id,
        ip=client_ip(request),
    )
    if commit:
        await db.commit()


async def _authorize_lab(
    db,
    request: Request,
    request_id: str,
    principal: Principal,
    lab_result_id: uuid.UUID,
    action: str,
) -> None:
    lab = await db.scalar(
        select(LabResult).where(
            LabResult.id == lab_result_id, LabResult.not_deleted()
        )
    )
    if lab is None or not await check_patient_access(principal, lab.patient_id, db=db):
        await _audit(
            db,
            request=request,
            request_id=request_id,
            principal=principal,
            action=action,
            lab_result_id=lab_result_id,
            outcome="denied",
        )
        raise NotFound()


async def _respond_item(db, lab_result_id: uuid.UUID) -> LabReviewItemOut:
    item = await lab_reviews_service.get_lab_review_item(db, lab_result_id)
    if item is None:  # pragma: no cover - action invariant
        raise NotFound()
    return LabReviewItemOut(**item)


@router.get("", response_model=LabReviewPageOut)
async def list_lab_reviews(
    request: Request,
    db: DbSession,
    request_id: RequestId,
    status: str = Query(default="active"),
    assigned_to: uuid.UUID | None = Query(default=None),
    flag: str | None = Query(default=None),
    test_code: str | None = Query(default=None, max_length=32),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    q: str | None = Query(default=None, max_length=100),
    sort: str = Query(default="newest"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    _unknown: None = Depends(
        reject_unknown_query(
            "status",
            "assigned_to",
            "flag",
            "test_code",
            "from_date",
            "to_date",
            "q",
            "sort",
            "limit",
            "offset",
        )
    ),
    principal: Principal = Depends(require_permission("labreview:read")),
) -> LabReviewPageOut:
    items, total, counts = await lab_reviews_service.list_lab_reviews(
        db,
        status=status,
        assigned_to=assigned_to,
        flag=flag,
        test_code=test_code,
        from_date=from_date,
        to_date=to_date,
        query=q,
        sort=sort,
        limit=limit,
        offset=offset,
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="labreview.read",
        lab_result_id=None,
        outcome="success",
        resource_type="lab_review",
        resource_id=None,
    )
    return LabReviewPageOut(
        items=[LabReviewItemOut(**item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
        counts=LabReviewCountsOut(**counts),
    )


@router.get("/doctors", response_model=LabReviewDoctorListOut)
async def list_lab_review_doctors(
    db: DbSession,
    _principal: Principal = Depends(require_permission("labreview:assign")),
) -> LabReviewDoctorListOut:
    doctors = await appointments_service.list_active_doctors(db)
    return LabReviewDoctorListOut(
        items=[LabReviewDoctorOut(**doctor) for doctor in doctors]
    )


@router.post("/{lab_result_id}/acknowledge", response_model=LabReviewItemOut)
async def acknowledge_lab_review(
    lab_result_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("labreview:triage")),
) -> LabReviewItemOut:
    await _authorize_lab(db, request, request_id, principal, lab_result_id, "labreview.acknowledge")
    await lab_reviews_service.acknowledge_lab(
        db, lab_result_id=lab_result_id, actor_id=principal.user_uuid
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="labreview.acknowledge",
        lab_result_id=lab_result_id,
        outcome="success",
    )
    return await _respond_item(db, lab_result_id)


@router.post("/{lab_result_id}/assign", response_model=LabReviewItemOut)
async def assign_lab_review(
    lab_result_id: uuid.UUID,
    payload: LabReviewAssignRequest,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("labreview:assign")),
) -> LabReviewItemOut:
    await _authorize_lab(db, request, request_id, principal, lab_result_id, "labreview.assign")
    await lab_reviews_service.assign_lab(
        db,
        lab_result_id=lab_result_id,
        doctor_id=payload.doctor_id,
        actor_id=principal.user_uuid,
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="labreview.assign",
        lab_result_id=lab_result_id,
        outcome="success",
    )
    return await _respond_item(db, lab_result_id)


@router.post("/{lab_result_id}/follow-up", response_model=LabReviewItemOut)
async def create_lab_review_follow_up(
    lab_result_id: uuid.UUID,
    payload: LabReviewFollowUpCreate,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("labreview:triage")),
) -> LabReviewItemOut:
    await _authorize_lab(db, request, request_id, principal, lab_result_id, "labreview.followup")
    follow_up = await lab_reviews_service.create_linked_follow_up(
        db,
        lab_result_id=lab_result_id,
        reason=payload.reason,
        due_date=payload.due_date,
        actor_id=principal.user_uuid,
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="labreview.followup",
        lab_result_id=lab_result_id,
        outcome="success",
        commit=False,
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="followup.create",
        lab_result_id=lab_result_id,
        outcome="success",
        resource_type="follow_up",
        resource_id=str(follow_up.id),
    )
    return await _respond_item(db, lab_result_id)


@router.post("/{lab_result_id}/review", response_model=LabReviewItemOut)
async def review_lab_result(
    lab_result_id: uuid.UUID,
    request: Request,
    db: DbSession,
    request_id: RequestId,
    principal: Principal = Depends(require_permission("labreview:signoff")),
) -> LabReviewItemOut:
    await _authorize_lab(db, request, request_id, principal, lab_result_id, "labreview.review")
    await lab_reviews_service.review_lab(
        db, lab_result_id=lab_result_id, actor_id=principal.user_uuid
    )
    await _audit(
        db,
        request=request,
        request_id=request_id,
        principal=principal,
        action="labreview.review",
        lab_result_id=lab_result_id,
        outcome="success",
    )
    return await _respond_item(db, lab_result_id)
