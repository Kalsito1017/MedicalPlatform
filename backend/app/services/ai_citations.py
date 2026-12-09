"""Authorized display metadata for AI citation references.

The AI answer payload carries provenance as compact ``{type, id}`` references.
Those IDs are ideal for links and internal joins but poor reading for a doctor.
This service resolves a bounded list of references into minimal, authorized
display metadata:

* patient -> display name + MRN
* encounter -> visit type + patient/date
* clinical note -> note type + patient/date
* lab result -> test name + value/unit + patient/date
* prescription -> medication + patient/status

Only the fields above are exposed. Clinical note bodies, symptoms, assessments,
prompts and answers are never part of the metadata. Every patient represented by
a citation is re-checked through the single ``check_patient_access`` policy
seam, so a malformed or foreign reference degrades to the generic type label
instead of leaking a record.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.authorization.policy import Principal
from app.config import get_settings
from app.models.lab import LabResult
from app.models.medication import Prescription
from app.models.patient import ClinicalNote, Encounter, Patient
from app.services.access import check_patient_access

MAX_CITATION_METADATA = 200
LABEL_MAX = 160
DETAIL_MAX = 240


def _clip(value: Any, limit: int) -> str:
    text = " ".join(str(value or "").split())
    return text[:limit].rstrip()


def _decimal_text(value: Decimal | None) -> str:
    if value is None:
        return ""
    text = format(value.normalize(), "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def _date_text(value: date | datetime | None) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        try:
            zone = ZoneInfo(get_settings().clinic_timezone)
            return value.astimezone(zone).date().isoformat()
        except (KeyError, ValueError, TypeError):
            return value.date().isoformat()
    return value.isoformat()


def _patient_detail(patient: Patient) -> str:
    return " · ".join(part for part in (patient.display_name, patient.mrn) if part)


def _uuid(value: Any) -> uuid.UUID | None:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except (TypeError, ValueError, AttributeError):
        return None


def _metadata_for_row(type_name: str, row: Any, patient: Patient) -> dict[str, str] | None:
    if type_name == "patient":
        return {
            "label": _clip(patient.display_name, LABEL_MAX),
            "detail": _clip(patient.mrn, DETAIL_MAX),
        }
    if type_name == "encounter":
        return {
            "label": _clip(str(getattr(row, "encounter_type", "") or "").title(), LABEL_MAX),
            "detail": _clip(
                " · ".join(part for part in (
                    _patient_detail(patient),
                    _date_text(getattr(row, "occurred_at", None)),
                ) if part),
                DETAIL_MAX,
            ),
        }
    if type_name == "clinical_note":
        note_type = str(getattr(row, "note_type", "") or "").replace("_", " ").title()
        return {
            "label": _clip(note_type or "Clinical note", LABEL_MAX),
            "detail": _clip(
                " · ".join(part for part in (
                    _patient_detail(patient),
                    _date_text(getattr(row, "created_at", None)),
                ) if part),
                DETAIL_MAX,
            ),
        }
    if type_name == "lab_result":
        value = _decimal_text(getattr(row, "value_num", None))
        if not value:
            value = _clip(getattr(row, "value_text", None), LABEL_MAX)
        unit = _clip(getattr(row, "unit", None), 40)
        value_text = " ".join(part for part in (value, unit) if part)
        return {
            "label": _clip(getattr(row, "test_name", "") or "Laboratory result", LABEL_MAX),
            "detail": _clip(
                " · ".join(part for part in (
                    value_text,
                    _patient_detail(patient),
                    _date_text(getattr(row, "collected_at", None)),
                ) if part),
                DETAIL_MAX,
            ),
        }
    if type_name == "prescription":
        return {
            "label": _clip(getattr(row, "medication_name", "") or "Prescription", LABEL_MAX),
            "detail": _clip(
                " · ".join(part for part in (
                    _patient_detail(patient),
                    str(getattr(row, "status", "") or ""),
                    _date_text(getattr(row, "start_date", None)),
                ) if part),
                DETAIL_MAX,
            ),
        }
    return None


async def enrich_citations(
    db: AsyncSession,
    citations: list[dict[str, Any]],
    principal: Principal,
) -> list[dict[str, Any]]:
    """Return copies of ``citations`` with optional, authorized label/detail.

    Metadata is presentation-only: any lookup failure degrades to the original
    compact references rather than failing the answer.
    """
    try:
        return await _enrich_citations(db, citations, principal)
    except Exception:  # noqa: BLE001 - metadata must never break an answer
        return [dict(citation) for citation in citations]


async def _enrich_citations(
    db: AsyncSession,
    citations: list[dict[str, Any]],
    principal: Principal,
) -> list[dict[str, Any]]:
    if not citations:
        return []

    bounded = citations[:MAX_CITATION_METADATA]
    ids_by_type: dict[str, set[uuid.UUID]] = {
        "patient": set(),
        "encounter": set(),
        "clinical_note": set(),
        "lab_result": set(),
        "prescription": set(),
    }
    for citation in bounded:
        type_name = str(citation.get("type") or "")
        record_id = _uuid(citation.get("id"))
        if type_name in ids_by_type and record_id is not None:
            ids_by_type[type_name].add(record_id)

    metadata: dict[str, dict[str, str]] = {}
    accessible: dict[uuid.UUID, bool] = {}

    async def is_accessible(patient_id: uuid.UUID) -> bool:
        if patient_id not in accessible:
            accessible[patient_id] = await check_patient_access(principal, patient_id, db=db)
        return accessible[patient_id]

    patient_ids = ids_by_type["patient"]
    if patient_ids:
        rows = (
            await db.execute(
                select(Patient).where(Patient.id.in_(patient_ids), Patient.not_deleted())
            )
        ).scalars().all()
        for patient in rows:
            if await is_accessible(patient.id):
                payload = _metadata_for_row("patient", patient, patient)
                if payload:
                    metadata[f"patient|{patient.id}"] = payload

    joined_models = {
        "encounter": Encounter,
        "clinical_note": ClinicalNote,
        "lab_result": LabResult,
        "prescription": Prescription,
    }
    for type_name, model in joined_models.items():
        record_ids = ids_by_type[type_name]
        if not record_ids:
            continue
        rows = (
            await db.execute(
                select(model, Patient)
                .join(Patient, model.patient_id == Patient.id)
                .where(
                    model.id.in_(record_ids),
                    model.not_deleted(),
                    Patient.not_deleted(),
                )
            )
        ).all()
        for row, patient in rows:
            if not await is_accessible(patient.id):
                continue
            payload = _metadata_for_row(type_name, row, patient)
            if payload:
                metadata[f"{type_name}|{row.id}"] = payload

    enriched: list[dict[str, Any]] = []
    for citation in citations:
        entry = dict(citation)
        type_name = str(entry.get("type") or "")
        record_id = _uuid(entry.get("id"))
        found = metadata.get(f"{type_name}|{record_id}") if record_id else None
        if found:
            if found.get("label"):
                entry["label"] = found["label"]
            if found.get("detail"):
                entry["detail"] = found["detail"]
        enriched.append(entry)
    return enriched
