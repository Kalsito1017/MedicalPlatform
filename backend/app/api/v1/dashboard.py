"""My Day operational dashboard endpoint."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from app.api.deps import DbSession, reject_unknown_query
from app.auth.identity import require_principal
from app.authorization.policy import Principal
from app.schemas.dashboard import MyDayOut
from app.services.dashboard import build_my_day

router = APIRouter(tags=["dashboard"])


@router.get("/dashboard/my-day", response_model=MyDayOut)
async def my_day(
    request: Request,
    db: DbSession,
    _unknown: None = Depends(reject_unknown_query()),
    principal: Principal = Depends(require_principal),
) -> MyDayOut:
    """One bounded, permission-scoped daily overview for the signed-in user."""
    return await build_my_day(
        db,
        principal=principal,
        timezone_name=request.app.state.settings.clinic_timezone,
    )
