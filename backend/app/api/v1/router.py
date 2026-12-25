"""API v1 router.

Sub-routers registered here:
  - Phase 5 (auth):     auth.router (login, logout, me)
  - Phase 6 (clinical): patients.router (patients, summary, labs,
                        prescriptions, encounters)
  - Phase 5/10 (admin): staff.router, audit.router
  - Phase 8 (LLM):      ai.router (POST /ai/ask) and ai_jobs.router
  - My Day:             dashboard.router (GET /dashboard/my-day)
  - Messages:           messages.router (caller-private inbox)
  - Wave U (analytics): analytics.router (GET /analytics/summary, Admin only)

All routes registered here are under the /api/v1 prefix and must enforce
authorization with app.authorization.policy.require_permission (deny by
default). Non-GET routes are CSRF-protected by app.auth.csrf.
"""
from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import (
    ai,
    ai_jobs,
    analytics,
    appointments,
    audit,
    auth,
    dashboard,
    follow_ups,
    icd10,
    lab_reviews,
    messages,
    patients,
    staff,
    system_logs,
    timeline,
    voice,
)

api_v1 = APIRouter(prefix="/api/v1")

api_v1.include_router(auth.router)
api_v1.include_router(patients.router)
api_v1.include_router(follow_ups.router)
api_v1.include_router(timeline.router)
api_v1.include_router(lab_reviews.router)
api_v1.include_router(icd10.router)
api_v1.include_router(appointments.router)
api_v1.include_router(voice.router)
api_v1.include_router(staff.router)
api_v1.include_router(audit.router)
api_v1.include_router(ai.router)
api_v1.include_router(ai_jobs.router)
api_v1.include_router(dashboard.router)
api_v1.include_router(messages.router)
api_v1.include_router(system_logs.router)
api_v1.include_router(analytics.router)
