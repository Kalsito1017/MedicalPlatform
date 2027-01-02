# API Contract (frozen — integration backbone)

> This contract is frozen at Phase 1 so backend and frontend can be built in parallel.
> Any change must be recorded here first. Base path: **`/api/v1`**. Content type: `application/json`, except the voice transcription route (`multipart/form-data`).

## Conventions

- **Timestamps:** ISO-8601 with timezone, UTC (`2026-10-26T13:00:00Z`).
- **IDs:** opaque UUID strings. Never sequential; never guessable.
- **Versioning:** URL path (`/api/v1`). Breaking changes require `/api/v2`.
- **Correlation:** every response carries `X-Request-Id`. Clients should echo it in bug reports.

### Error envelope (all non-2xx JSON responses)

```json
{
  "error": {
    "code": "forbidden",
    "message": "You do not have permission to perform this action.",
    "request_id": "9f0c…",
    "details": {}
  }
}
```

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `validation_error` | Malformed input. `details` lists field errors. |
| 401 | `unauthenticated` | No/expired session. |
| 403 | `forbidden` | Authenticated but not permitted. |
| 404 | `not_found` | Missing **or deliberately concealed** resource. |
| 409 | `conflict` | State conflict (e.g. last-admin protection). |
| 429 | `rate_limited` | Retry after `Retry-After` seconds. |
| 500 | `internal_error` | Generic message only; details go to server logs. |
| 503 | `dependency_unavailable` | Optional dependency (e.g. LLM) down. |

Stack traces, SQL, credentials, and internal paths are **never** returned to clients.

### Pagination (list endpoints)

Query: `?limit=<1..100, default 20>&offset=<0..>`. Response:

```json
{ "items": [ … ], "total": 137, "limit": 20, "offset": 0 }
```

Filter parameters are bounded and validated; unknown filters are a `validation_error`.

### Authentication (cookie session)

- Session cookie: `cap_session`, `HttpOnly; Secure; SameSite=Lax; Path=/`.
- CSRF: double-submit. Non-GET requests require header `X-CSRF-Token` matching the `csrf_token` cookie.
- Every protected endpoint is authorized **server-side**. UI hiding is never the control.
- Expiry/restart: expired sessions, logout and a backend restart all invalidate the
  server-side session. A protected request then returns `401 unauthenticated`; the
  browser redirects to sign-in with a session-ended notice.

### Idempotent mutations (`Idempotency-Key`, wave UI-B)

`POST /api/v1/staff`, `POST /api/v1/ai/ask`, and `POST /api/v1/ai/jobs` —
the POSTs whose double-apply would hurt — accept an optional request header
`Idempotency-Key: <client-generated random token>` (1–200 chars from
`[A-Za-z0-9._~-]`; an invalid key is `400 validation_error`). Semantics
(same for all three endpoints):

- **Scope:** `(user_id, endpoint, key)`. Another user replaying the same key
  executes normally — records never cross users or endpoints.
- **Replay:** the same key + the **same request payload** within the retention
  window (**24 hours**) returns the recorded response (original status code and
  body) with response header `Idempotency-Replayed: true` **without
  re-executing**: no second account, no second LLM call, no second history
  row, no second audit event. For `/ai/ask` and `/ai/jobs` the replay also skips
  the access check and the rate limiter (the original request already passed
  both).
- **Conflict:** the same key + a **different payload** is `409 conflict`
  (documented choice over 422: the key was already consumed by a different
  request of the same user — a state conflict, not a malformed body). The
  payload is never stored; a SHA-256 request fingerprint detects the mismatch.
- **Failures are not recorded:** only the first successful (2xx) response is
  recorded, so a retry after an error re-executes normally.
- **Missing header:** unchanged behaviour — fully backwards compatible.
- **Storage:** `admin.idempotency_record` (unique on `(user_id, endpoint,
  key)`), response body as JSON text. **Secrets are never stored:** the staff
  one-time `generated_password` is recorded and replayed as `null` (a generated
  password is shown exactly once). Expired rows are pruned opportunistically.
- **Concurrency:** the unique constraint is the arbiter — the second insert
  loses, is rolled back, and is served as a replay of the winner's record.

## Endpoints

### Health (unauthenticated)

| Method | Path | Notes |
|---|---|---|
| GET | `/health/live` | Process liveness. Never depends on DB/LLM. |
| GET | `/health/ready` | Checks DB. LLM is optional and does not gate readiness. |

### Auth

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/v1/auth/login` | public | `{email, password}` → 200 + session cookie + user payload. Rate limited. Uniform failure message for unknown email vs bad password. |
| POST | `/api/v1/auth/logout` | authenticated | Invalidates session. |
| GET | `/api/v1/auth/me` | authenticated | Current user, roles, effective permissions. 401 when anonymous. |

User payload: `{ "id", "email", "display_name", "roles": ["doctor"], "permissions": ["patient:read", …], "is_active" }`.

### Patients (synthetic data)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/patients` | `patient:read` | Paginated. `?q=` filters name/MRN literally (escaped wildcards); when nothing matches, a bounded transliteration-aware fallback recognizes the Latin spelling of a Cyrillic name (`Elena Georgieva` → `Елена Георгиева`) and one-letter misspellings. |
| POST | `/api/v1/patients` | `patient:create` | Creates a synthetic patient. Body `{given_name, family_name, display_name?, date_of_birth?, sex?, blood_type?}`; `sex` is `female|male|other|unknown` (default `unknown`), `blood_type` is the closed ABO/Rh vocabulary or `null`. MRN and `provenance` are server-assigned; the MRN is generated and unique. `201` with `PatientOut`; `400 validation_error` for blank names, future DOB, unknown enum values or extra fields. Audited `patient.create` (metadata only). Doctor/Admin plus policy-enabled Nurse (Nurse registration default on, Admin-configurable). |
| DELETE | `/api/v1/patients/{patient_id}` | `patient:delete` | **Admin-only soft delete.** `204` empty body; the patient row gets `deleted_at` and disappears from list/search/detail and appointment reads, while child clinical rows and audit history are retained internally. Unknown/already-deleted id is `404 not_found`. Audited `patient.delete` (metadata only). Doctor/Nurse `403`. |
| GET | `/api/v1/patients/{patient_id}` | `patient:read` | Demographics. |
| GET | `/api/v1/patients/{patient_id}/summary` | `patient:read` | Demographics, encounters, active problems, latest labs, active meds **plus** visit/vitals summaries and observed medication-response rows (additive extensions; latest 2026-11-11). |
| GET | `/api/v1/patients/{patient_id}/diagnoses` | `patient:read` | Complete paginated diagnosis/problem list for the printable record; active first, then most recent. Each item carries the stored ICD-10 code plus catalogue-derived description/status (additive extension, 2026-11-16). |
| PATCH | `/api/v1/patients/{patient_id}/diagnoses/{diagnosis_id}` | `patient:write` | Assign, change, or clear the ICD-10 code on one diagnosis. Body `{code: "I10" \| null}`. The server validates the code against the local catalogue; `null`/blank clears it. Audited `diagnosis.code.update` (metadata only). Doctor/Admin only; Nurse `403`. |
| GET | `/api/v1/patients/{patient_id}/encounters` | `patient:read` | Paginated encounter history, newest first; `?limit=`/`?offset=` bounded 1–100; 404 concealment; additive extension, 2026-11-08. |
| GET | `/api/v1/patients/{patient_id}/labs` | `lab:read` | Paginated. `?limit=`/`?offset=` bounded; optional `abnormal_only=true`, `from_date`/`to_date` (`YYYY-MM-DD`, inclusive clinic-local days; `from_date > to_date` → 400). Each item adds derived `flag` (`high`/`low`/`normal`/`unclassified`) from recorded bounds plus previous-result comparison (`previous_value_num`, `previous_collected_at`, `change_abs`, `change_pct`) where an earlier numeric result for the same test exists. Values remain Decimal strings. |
| GET | `/api/v1/patients/{patient_id}/labs/trends` | `lab:read` | Bounded numeric lab trends; see the 2026-11-04 contract below. |
| GET | `/api/v1/patients/{patient_id}/prescriptions` | `prescription:read` | Paginated. |
| GET | `/api/v1/patients/{patient_id}/follow-ups` | `followup:read` | Paginated explicit clinician-recorded follow-up requirements, active first then by due date. Items include `{id, patient_id, encounter_id, reason, due_date, status: due\|booked\|completed\|cancelled, overdue, created_by, completed_at, created_at, updated_at}`; `overdue` is derived from active status + clinic-local date. Audited `followup.read`. All three roles hold `followup:read`; patient access is re-checked. |
| POST | `/api/v1/patients/{patient_id}/follow-ups` | `followup:write` | Create an explicit follow-up: `{reason, due_date, encounter_id?}` (extra fields rejected; optional encounter must belong to the patient). Starts as `due`; audited `followup.create`. Doctor/Admin by default, plus Nurse while clinic policy keeps `nurse:followup:write` enabled; never requires `patient:write`. |
| PATCH | `/api/v1/patients/{patient_id}/follow-ups/{follow_up_id}` | `followup:write` | Update `reason`, `due_date`, and/or `status` (`due\|booked\|completed\|cancelled`). Completing stamps `completed_at`; reopening clears it. Audited `followup.update`; foreign/unknown follow-up → 404. Doctor/Admin and policy-enabled Nurse. |
| GET | `/api/v1/lab-reviews` | `labreview:read` | Clinic-wide abnormal numeric lab worklist. Filters: `status` (`active` default = not reviewed, `all`, `open`, `acknowledged`, `followed_up`, `reviewed`), `assigned_to`, `flag` (`high`/`low`), `test_code`, `from_date`, `to_date`, patient `q` (name/MRN), `sort` (`newest` default, `oldest`; any other value → `400 validation_error`), `limit` (1–100), `offset`. Results are stably ordered by `collected_at` (newest-first or oldest-first) with `id` as the deterministic tie-breaker, so pagination is consistent across pages. Returns `{items,total,limit,offset,counts}` with derived previous-result delta fields. Audited `labreview.read`; no automatic interpretation. |
| GET | `/api/v1/lab-reviews/doctors` | `labreview:assign` | Active doctor list `{items:[{id,display_name}]}` for assignment (Admin only). |
| POST | `/api/v1/lab-reviews/{lab_result_id}/acknowledge` | `labreview:triage` | Marks an abnormal result acknowledged (`review_status=acknowledged`), idempotent. Audited `labreview.acknowledge`. |
| POST | `/api/v1/lab-reviews/{lab_result_id}/assign` | `labreview:assign` | Body `{doctor_id}`; validates active doctor; assigns without changing workflow status. Admin only; Doctor/Nurse `403`. Audited `labreview.assign`. |
| POST | `/api/v1/lab-reviews/{lab_result_id}/follow-up` | `labreview:triage` | Body `{reason,due_date}`; creates a follow-up linked to the lab result and sets `review_status=followed_up` in one transaction. Active duplicate linked follow-up → 409; a cancelled linked follow-up may be replaced. Audited `labreview.followup` + `followup.create`. |
| POST | `/api/v1/lab-reviews/{lab_result_id}/review` | `labreview:signoff` | Final clinical sign-off (`reviewed`), Doctor/Admin only. Requires a current non-cancelled linked follow-up; otherwise 409. Audited `labreview.review`. |
| GET | `/api/v1/patients/{patient_id}/timeline` | `patient:read` | Unified chronological read model across encounters, labs, prescriptions, follow-ups, appointments and read-only notes; each source additionally requires its domain read permission. Optional `types` (`encounter,lab,prescription,followup,appointment,note`), `from_date`/`to_date` (clinic-local inclusive, ≤366 days), `limit` (1–100), `offset`. Returns `{items,total,limit,offset,available_types}`; `date_precision` is `date` for date-only records. Audited `patient.timeline.read`. |
| GET | `/api/v1/patients/{patient_id}/notes/{note_id}` | `patient:read` | Read-only complete SOAP note detail for the timeline dialog. Audited `clinical_note.read`; unknown/foreign/soft-deleted → 404. |
| GET | `/api/v1/encounters/{encounter_id}` | `patient:read` | Returns 404 (not 403) when concealed. |

**Contract reconciliation, 2026-11-04:** the dataset remains synthetic internally,
but provenance is database-internal and is not serialized into clinical payloads.
By product decision, the UI has no visible demo/synthetic/provenance copy and no
AI-answer badge or caution (the 2026-12-25 AI-answer label was removed on
2026-12-26; see `frontend/DESIGN.md` §0). The appointment-proposal card remains
labelled **AI-generated** because it proposes a clinical action awaiting
confirmation.

### Messages (all staff roles)

All three roles — Doctor, Nurse and Admin — can send private staff-to-staff
messages to any other active, non-deleted staff member. Messaging does not grant
any additional clinical or administrative permission. The Messages page is a
two-column Messenger-style chat: one conversation per staff member is derived
from the existing sender/recipient pair (no new thread table or migration), with
sent and received records shown together in time order.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/messages/conversations` | `message:read` | Caller-private conversations derived from existing sender/recipient pairs. Query `limit` (1–100), `offset`, optional bounded `q` (1–100 chars; matches the colleague's display name or any subject/body exchanged in that pair). Newest conversation (latest message) first. Standard page envelope; each item is `{staff_id, display_name, roles, is_active, can_message, unread_count, last_message}` where `last_message` is a complete message object and `unread_count` counts only unread messages addressed to the caller. A deactivated/deleted colleague's history stays listed with `is_active=false`, `can_message=false`. Never includes another user's mailbox, including for Admin. |
| GET | `/api/v1/messages/conversations/{staff_id}` | `message:read` | Paginated messages between the caller and that colleague, newest page first (`created_at DESC, id DESC`); query `limit`/`offset`, optional bounded `q` matching subject/body inside this pair. Standard page envelope of message objects. Unknown or self `staff_id` is `404`; history with a deactivated/deleted colleague remains readable. Never returns a third party's messages. |
| POST | `/api/v1/messages/conversations/{staff_id}/read` | `message:read` | CSRF-protected bulk equivalent of recipient-only mark-read: updates `read_at` only for unread messages where sender=`staff_id` and recipient=caller; returns `{updated}` and is idempotent (`0` when none). Each updated message writes an audit `message.read` (metadata only). Unrelated users, including Admin, never clear someone else's unread state. Unknown or self `staff_id` is `404`. |
| GET | `/api/v1/messages` | `message:read` | Legacy own-mailbox view kept working for compatibility. Query `box=inbox|sent` (default `inbox`), optional bounded search `q` (1–100 chars; sender/recipient display name, subject or body), and bounded `limit`/`offset`. Newest first. Response is the standard page envelope; each item contains sender/recipient ids and display names, subject, body, `read_at`, optional `attachment` metadata (`id`, `filename`, `content_type`, `size_bytes`, `created_at`) and timestamps. Search is always scoped to the caller's own mailbox. |
| GET | `/api/v1/messages/recipients` | `message:read` | Active, non-deleted Doctor/Nurse/Admin recipients (the caller is excluded). Returns `{items: [{id, display_name, roles}]}`, bounded to 100. Used by the chat list to show every active colleague chat even when no messages exist yet. |
| GET | `/api/v1/messages/counts` | `message:read` | Caller-private counts: `{inbox_total, unread_total, sent_total}`. Never includes another user's mailbox. |
| POST | `/api/v1/messages` | `message:write` | Text-only body `{recipient_id, subject?, body}`; subject ≤200 chars, body 1–5000 chars. The chat UI sends `subject: null`; old messages keep their stored subjects and display them inside their bubbles. Recipient must be an active, non-deleted staff member with `message:read`, and cannot be self. `201` with the message; audited `message.send` (metadata only — never subject/body/filename). |
| POST | `/api/v1/messages/attachments` | `message:write` | `multipart/form-data` with `recipient_id`, optional `subject`, optional `body` (≤5000 chars; an attachment-only message is allowed) and one `file`. File ≤5 MiB by default (`MESSAGE_ATTACHMENT_MAX_BYTES`; hard ceiling 8 MiB). Allowlist: PDF, PNG, JPEG, WebP, TXT, CSV, DOCX, XLSX. The declared extension is normalized, the basename sanitized, and the content checked against simple magic signatures. Stored in PostgreSQL with the message; `201` with the same message shape plus attachment metadata. Audited `message.send` (metadata only). |
| GET | `/api/v1/messages/{message_id}/attachment` | `message:read` | Download the attachment only as the message sender or recipient; another staff member (including Admin) gets `404`. Returns the exact stored bytes with `Content-Disposition: attachment`, canonical content type, `Content-Length`, and `Cache-Control: no-store`. Audited `message.attachment.download` (metadata only). |
| POST | `/api/v1/messages/{message_id}/read` | `message:read` | Legacy recipient-only single-message mark-read; `204`, idempotent, another user's/unknown id is `404`. Audited `message.read` (metadata only). |

Messages are internal staff-to-staff records: no patient payload validation, no
group messaging, and no raw message content or filenames in audit events. The
sender is derived only from the authenticated session. Conversation lists and
details are caller-private; knowing a message UUID or staff id does not grant
access, and Admin does not gain access to another user's private conversation.
Opening a conversation clears only messages addressed to the caller; other
participants' unread state is untouched. Body/subject are rendered as plain text
in the UI (never HTML). Attachments are never rendered inline or executed; they
are served as downloads and are not scanned by antivirus software.

### Synthetic patient summary payload (`GET /patients/{patient_id}/summary`)

**Change record:** additive extension, 2026-10-27 (wave W, doctor-panel tools);
2026-11-11 adds per-visit BP/vitals, `last_visit`, `visit_count` and bounded
`medication_responses` (derived observed changes, no new outcome table).
No existing key was removed or renamed; every list stays bounded by
`app.services.patients` constants. The MCP `get_patient_summary` tool returns
the **same keys** (its text strings additionally carry `[truncated]` markers at
the tool bounds) so the UI and the AI report identical facts.

```json
{
  "patient": { "id", "mrn", "display_name", "given_name", "family_name",
               "date_of_birth", "sex", "blood_type", "age_years",
               "created_at", "updated_at" },
  "encounters": [ { …, "weight_kg", "height_cm", "systolic_bp",
                    "diastolic_bp", "heart_rate", "temperature_c",
                    "oxygen_saturation" } ],
  "vitals": { "weight_kg", "height_cm", "measured_at",
              "previous_weight_kg", "previous_measured_at",
              "systolic_bp", "diastolic_bp", "heart_rate",
              "temperature_c", "oxygen_saturation",
              "previous_systolic_bp", "previous_diastolic_bp",
              "previous_heart_rate" },
  "diagnoses": [ { "id", "code", "name", "status", "onset_date",
                   "code_description", "code_description_en",
                   "code_status", "code_version" } ],
  "active_problems": [ { "code", "display_name", "status", "onset_date" } ],
  "problems": [ … same as active_problems … ],
  "symptoms": "…", "assessment": "…", "proposed_plan": "…",
  "prescribed_treatment": [ { "prescription_id", "medication", "dose_amount",
                              "dose_unit", "route", "frequency",
                              "items": [ { "sequence_no", "medication",
                                           "dose_amount", "dose_unit" } ] } ],
  "latest_labs": [ … ],
  "active_prescriptions": [ { …, "items": [ … ] } ],
  "last_visit": { "id", "occurred_at", "encounter_type", "summary", "weight_kg",
                  "height_cm", "systolic_bp", "diastolic_bp", "heart_rate",
                  "temperature_c", "oxygen_saturation" },
  "visit_count": 8,
  "medication_responses": [ { "prescription_id", "medication", "status",
                               "started_on", "metric_code", "metric_name", "unit",
                               "baseline": { "measured_at", "value" },
                               "follow_up": { "measured_at", "value" },
                               "current": { "measured_at", "value" },
                               "delta", "trend", "points": [ … ] } ]
}
```

Semantics of the added fields:

- `blood_type`: closed ABO/Rh vocabulary (`A+` … `O-`, `unknown`); `null` = not
  recorded. `age_years`: integer **derived from `date_of_birth` on every read**
  (never stored); `null` when no date of birth is recorded.
- `vitals`: the latest per-visit vitals snapshot (`weight_kg`, `height_cm`,
  `systolic_bp`, `diastolic_bp`, `heart_rate`, `temperature_c`,
  `oxygen_saturation`) plus previous weight/BP/HR readings. Values are
  encounter-level and may drift between visits; `null` when no visit recorded
  vitals. Per-visit values also appear on each `encounters[]` entry.
- `last_visit` / `visit_count`: the newest encounter preview and total
  non-deleted encounter count. `encounters` is bounded to the newest 8 rows.
- `medication_responses`: bounded observed before/after values derived from
  prescriptions plus recorded labs or BP. `trend` is one of `improved`,
  `worsened`, `stable`, `monitor`, `insufficient_data`; it describes the
  observed synthetic-data direction and is **not a causal claim**. No new
  stored outcome table exists.
- `diagnoses`: the problem list, **active entries first**, then most recent;
  `active_problems`/`problems` are the active subset. `code` is the stored
  ICD-10 (МКБ-10) code and may be `null` when no code has been assigned.
  `code_description`/`code_description_en` come from the configured local
  catalogue, `code_status` is `confirmed`, `missing`, `review_required`, or
  `unknown`, and `code_version` is set only for a confirmed code. The catalogue
  never invents a code: a missing/unknown code is printed as not
  assigned/confirmed or flagged for review. `symptoms`/`assessment`/
  `proposed_plan` come from the **most recent clinical note** (`null` when the
  patient has no note) — proposed treatment is what the record says was
  proposed, never advice.
- `prescribed_treatment`: the **active** prescriptions rendered as prescribed
  treatment with their `items` (what was actually prescribed, e.g. taper
  steps); `active_prescriptions` keeps the raw rows. Decimal values serialize
  as JSON strings, timestamps as ISO-8601 UTC `Z`.
- The MCP `get_patient_summary` response carries the same clinical facts plus
  the compact `last_visit`, `visit_count` and up to three
  `medication_responses`; it does not add a new MCP tool.

### Diagnosis list and ICD-10 code assignment

**Additive extension, 2026-11-16.** The existing `patients.diagnosis.code`
column is reused as the ICD-10 (МКБ-10) code. It is nullable: an
unclassified/pending diagnosis is legitimate and must print as
“not assigned/confirmed”, never as an invented code.

`GET /api/v1/patients/{patient_id}/diagnoses` returns the complete paginated
list in the standard `Page` envelope (`limit` 1–100, default 20; `offset` ≥ 0).
Items are ordered active first, then most recent. Each item has the shape:

```json
{
  "id": "uuid",
  "code": "I10",
  "name": "Хипертония",
  "status": "active",
  "onset_date": "2024-05-01",
  "code_description": "ЕСЕНЦИАЛНА [ПЪРВИЧНА] ХИПЕРТОНИЯ",
  "code_description_en": "Essential (primary) hypertension",
  "code_status": "confirmed",
  "code_version": "NCPHA-2026-08-06 + 2025/2026 updates"
}
```

`code_status` is `confirmed` (active catalogue entry), `missing` (no code),
`review_required` (catalogue entry is not active), or `unknown` (stored code is
not in the configured catalogue). The recorded `name` is always preserved; the
catalogue description is supplementary.

`PATCH /api/v1/patients/{patient_id}/diagnoses/{diagnosis_id}` assigns, changes,
or clears the code:

```json
{ "code": "I10" }
```

- The server normalizes case/whitespace and validates membership in the local
  catalogue. A malformed, unknown, or non-active code is
  `400 validation_error` with a `code` field error.
- `{ "code": null }` or `{ "code": "" }` clears the code.
- The diagnosis must belong to the path patient; an unknown or mismatched id is
  `404 not_found` (concealment).
- `patient:write` is required: Doctor/Admin can assign; Nurse is read-only and
  receives `403`.
- The recorded diagnosis name and encounter association are unchanged.
- Audited `diagnosis.code.update` (actor, diagnosis resource id, outcome,
  request id; **never** the diagnosis text or code value in the audit row).
  Listing diagnoses is audited `diagnoses.read`.

### ICD-10 catalogue search

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/icd10/search` | `patient:write` | Bounded search by ICD-10 code, Bulgarian name, or English name. Query `q` is 2–100 chars; `limit` is 1–50 (default 20). Returns `{items, catalogue}` where each item is `{code, name_bg, name_en, status, level}` and `catalogue` carries version/source/retrieved/scope/licence metadata. Never returns the complete catalogue in one response. |

The search is coding-only (Doctor/Admin). It never calls NCPHA or another
external service at request time. The local catalogue is versioned; see
`docs/ICD10_DIAGNOSIS_CODING.md` for sourcing, licensing, the full-XLSX import
process, and clinical/legal review requirements.

### Encounter history (`GET /patients/{patient_id}/encounters`)

**Additive extension, 2026-11-08.** Returns the complete paginated encounter
history for one authorized patient in the standard `Page` envelope
`{ "items", "total", "limit", "offset" }`. `limit` is 1–100 (default 20),
`offset` ≥ 0; unknown query parameters are `400 validation_error`. Encounters
are newest first (`occurred_at DESC, id`), soft-deleted rows are excluded, and
each item is the existing `EncounterOut` shape plus the 2026-11-11 vitals
extension (`systolic_bp`, `diastolic_bp`, `heart_rate`, `temperature_c`,
`oxygen_saturation`; all nullable for older rows). Unknown, soft-deleted, and
inaccessible patient ids are `404 not_found` (concealment).
Requires `patient:read`; each read is audited with the existing `patient.read`
action and resource type `patient`.

### Numeric lab trends (`GET /patients/{patient_id}/labs/trends`)

**Change record:** additive endpoint and response contract, **2026-11-04**.
No existing endpoint, key, default, or MCP tool changed.

Example: `GET /api/v1/patients/{patient_id}/labs/trends?days=365&tests=K,GLU`.

| Query parameter | Contract |
|---|---|
| `days` | Optional integer, **1..365**, default **365**. Selects the trailing UTC window ending at request evaluation time. |
| `tests` | Optional comma-separated list of at most **5** exact lab-test codes present in the patient's eligible trend data. Unknown codes, an empty/invalid list, or more than five codes are `400 validation_error`. When omitted, the endpoint auto-selects up to five tests with the most recent numeric results. |

Any other query parameter is `400 validation_error`. The endpoint requires
`lab:read` and passes the same `check_patient_access` seam as other patient
reads. A missing or inaccessible patient is deliberately indistinguishable:
`404 not_found`, never an existence-revealing `403`. The read writes exactly
one `labs.read` audit event with outcome metadata only (no test list or lab
values).

Only **non-deleted labs with a numeric `value_num`** are eligible; text-only
results are excluded. At most **5 series** are returned, one per selected test
code. For each series the **50 most recent** eligible points in the window are
selected and then returned in **ascending `collected_at` order**. `truncated`
is `true` when that per-series cap omitted older eligible points or the
automatic selection omitted additional test series, otherwise `false`.

```json
{
  "patient_id": "7d3106f4-42a7-4fb6-a42f-0eb4f8a5f20a",
  "window_days": 365,
  "series": [
    {
      "test_code": "K",
      "test_name": "Potassium",
      "unit": "mmol/L",
      "ref_low": "3.5",
      "ref_high": "5.1",
      "points": [
        {
          "collected_at": "2026-09-24T08:30:00Z",
          "value_num": "4.8",
          "flag": "normal"
        }
      ],
      "abnormal_count": 0
    }
  ],
  "truncated": false
}
```

Decimals (`value_num`, `ref_low`, `ref_high`) are **JSON strings**, never binary
floats; unavailable units/bounds are `null`. `flag` is computed for each point
strictly from **that result's own recorded reference bounds**, never from the
lab document `status` or a catalog fallback:

- `high`: `value_num > ref_high` when that result has `ref_high`;
- `low`: `value_num < ref_low` when that result has `ref_low`;
- `normal`: at least one own bound exists and neither strict comparison fires;
- `unclassified`: both own bounds are absent.

`abnormal_count` counts returned points flagged `high` or `low`. The only
patient reference is the already-authorized opaque `patient_id`. The response
contains no name, MRN, date of birth, encounter/lab-result ID, `value_text`,
clinical note or other free text, provenance field, or disclaimer field.

### Staff & roles (admin)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/staff` | `staff:read` | Paginated; never returns password hashes or tokens. |
| POST | `/api/v1/staff` | `staff:manage` | Create account. Body: `{email, display_name, password?}` (extra fields rejected). If `password` is omitted, a strong password is generated and returned **once** in `generated_password`. Duplicate email → 409. Roles are granted separately via the role endpoints below. Supports `Idempotency-Key` (see "Idempotent mutations"): a replay returns the recorded response with `generated_password: null` and creates no second account. |
| PATCH | `/api/v1/staff/{user_id}` | `staff:manage` | Display name, activate/deactivate. Deactivating the last **active** `clinical_admin` → 409 `conflict`. Deactivation revokes all of that account's sessions immediately. |
| POST | `/api/v1/staff/{user_id}/roles` | `role:assign` | `{ "role": "nurse" }`. Role keys: `doctor` \| `nurse` \| `clinical_admin`; any other key (including the removed `tech_admin`) → 400 `validation_error`. Self role assignment → 403. |
| DELETE | `/api/v1/staff/{user_id}/roles/{role}` | `role:assign` | Role keys as above (unknown key → 400). Removing `clinical_admin` from the last **active** holder → 409 `conflict` (at least one active Admin must remain). |
| GET | `/api/v1/staff/sessions` | `staff:read` | Paginated active (unrevoked, unexpired) sessions for active non-deleted accounts: `{id, user_id, user_email, user_display_name, is_current, created_at, last_seen_at, expires_at, ip, user_agent}`. Never returns raw tokens or token hashes. |
| POST | `/api/v1/staff/sessions/{session_id}/revoke` | `staff:manage` | Revoke one active session immediately (`204`); foreign/unknown/already-revoked → `404`. Audited `session.revoke`. |
| POST | `/api/v1/staff/{user_id}/sessions/revoke` | `staff:manage` | Revoke every active session for one staff account and return `{revoked}`; idempotent (`0` when none remain). Audited `session.revoke_all`. |
| GET | `/api/v1/staff/permission-policy` | `staff:read` | Configurable clinic role-permission overrides: `{items: [{role, permission, description, default_enabled, enabled, overridden}]}`. Only the curated delegated Nurse keys are listed (`nurse:patient:create`, `nurse:appointment:write`, `nurse:followup:write`, `nurse:labreview:triage`); defaults come from `policy.py`. |
| PUT | `/api/v1/staff/permission-policy/{role_key}/{permission_key}` | `staff:manage` | Body `{enabled}` (extra fields rejected). Enables/disables one curated override, commits it immediately and returns the updated entry. Any other role/permission pair → `404` (the allowlist prevents granting staff/audit/clinical-record rights through this screen). Audited `permission.policy.grant` or `permission.policy.revoke` with resource id `role:permission`. Effective on each account's next request; existing sessions are not required to be recreated. |

### Role permission policy

`backend/app/authorization/policy.py` remains the default role matrix. A clinic
may disable four delegated Nurse permissions in **Admin → Role permissions**:
`patient:create` (register a new patient record), `appointment:write`
(create/reschedule/cancel and voice scheduling), `followup:write`
(create/update follow-up requirements) and `labreview:triage`
(acknowledge/create linked follow-up for abnormal lab results; assigning a
doctor stays Admin-only). Overrides live in `admin.permission_policy` and are
resolved with the default matrix on every authenticated request (and by the
background AI job principal loader); an override only ever affects that explicit
allowlist. Disabling `patient:create` returns Nurses to read-only patient
access; patient/diagnosis edits (`patient:write`) remain Doctor/Admin only.
Disabling `appointment:write` returns Nurses to the clinic-wide read-only
calendar; they keep `appointment:read`, `followup:read`, `patient:read`,
messaging and availability/slot reads. Disabling `followup:write` makes
follow-ups read-only for Nurses. None of these toggles grants `patient:write`,
`labreview:assign`, availability management, history export, staff, audit or
analytics access.

### Audit

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/audit` | `audit:read` | Paginated audit events: actor, action, resource ref, outcome, timestamp, request id. No clinical payloads, no secrets. |

### System Logs (Admin, read-only)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/admin/logs` | `logs:read` | Unified historical page over durable audit rows (`admin.audit_event`) and bounded operational rows (`admin.system_event`). Defaults to the last 15 minutes. `start`/`end` are ISO-8601 timestamps with a timezone and must be provided together; the maximum span is 7 days. Filters: `severity`, `category`, `event_type`, `actor_id`, `request_id`, `outcome`, `q` (approved indexed fields and safe metadata only). `limit` 1–300 (default 50), `offset` 0–500. Unknown parameters/event types/outcomes are `400 validation_error`. 401 anonymous; 403 without `logs:read`. |
| GET | `/api/v1/admin/logs/stream` | `logs:read` | Server-Sent Events stream. Same filters as history; relative periods are rolling windows (omit `start`/`end` so reconnects keep receiving new events), while explicit custom ranges keep their fixed upper bound. Optional `last_event_id` (or `Last-Event-ID`) replays up to 300 matching events after that cursor, delivered chronologically, before continuing live. Sends `event: system` frames with `id:` and JSON data, `: heartbeat` comments every 15 seconds, and `event: auth_expired` when the session is revoked/expired or the account loses `logs:read`; the connection then closes. 401 anonymous; 403 without `logs:read`. |

`GET /api/v1/admin/logs` response:

```json
{
  "items": [{
    "id": "audit:6a1d…",
    "timestamp": "2026-11-09T12:34:56.123456Z",
    "severity": "info",
    "category": "patients",
    "event_type": "patient.read",
    "description": "Patient record accessed",
    "actor_id": "…",
    "resource_type": "patient",
    "resource_reference": "…",
    "request_id": "…",
    "outcome": "success",
    "metadata": {}
  }],
  "total": 1,
  "limit": 50,
  "offset": 0,
  "counts": {"total": 1, "info": 1, "success": 0, "warning": 0, "error": 0, "security": 0},
  "start": "2026-11-09T12:19:56Z",
  "end": "2026-11-09T12:34:56Z",
  "timezone": "Europe/Sofia"
}
```

`counts` always describes **all events matching the selected period and
filters**, not only the returned page. Items are ordered newest first by
`(timestamp, event_id)`; stream replay is the same order reversed (oldest
first). Event IDs are source-prefixed (`audit:` or `op:`) and are the cursor.
Timestamps are UTC on the wire; the page displays them in the configured
`CLINIC_TIMEZONE` returned as `timezone` (the chat header names the zone).
The stream deliberately does not hold a database session/transaction open:
history/replay uses a short-lived session, then live delivery uses the bounded
in-process bus. Audit rows remain the durable accountability record; this API
never mutates or deletes them. No shell, SQL console, command input or server
administration exists on these endpoints.

### Dashboard

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/dashboard/my-day` | authenticated | One bounded **My Day** read model for the signed-in user. Doctors receive their own day's appointments (including completed/cancelled/no-show), upcoming visits, recently completed visits, caller-private unread count, owner-scoped AI jobs and explicitly recorded follow-ups (personal scope: created by the doctor); Nurse/Admin keep the clinic-wide read scope. `follow_ups` returns `{available, active_count, overdue_count, items}` with active (`due`/`booked`) follow-ups only and never infers requirements. All identity comes from the session; no user/doctor id is accepted. Follows Europe/Sofia day boundaries and returns UTC timestamps. |

The response contains bounded appointment metadata (never notes), caller-private
unread counts, owner-scoped AI job envelopes and explicitly recorded active
follow-up requirements (from `patients.follow_up`; never inferred from visits,
labs or AI). It accepts no query parameters. `401` anonymous; any authenticated
role receives `200` with only the sections that role is permitted to see.

### Analytics (admin)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/analytics/summary` | `analytics:read` | One bounded operational overview (Admin only). Optional inclusive UTC dates `start` and `end` (`YYYY-MM-DD`, both or neither). Default: last **30** UTC days including today. Maximum span: **366** days. `start > end`, a partial boundary, or an unknown query parameter is `400 validation_error`. 401 anonymous; 403 without `analytics:read`. Every read is audited as `analytics.read` (metadata only — never a clinical payload). |

**Change record:** added 2026-10-27 (wave U); expanded 2026-11-09 with
validated date ranges, previous-period comparisons, appointments, patient and
encounter operations, expanded lab/prescription/security/AI metrics, data
quality and service configuration. The analytics response shape was
reorganized (the old flat `last_30_days`/top-level lab blocks were replaced by
the range-aware `activity`/`labs` blocks) and the admin page was updated in
the same change. No database schema/table changes. Export/print analytics was
deliberately deferred (see below).

```json
{
  "generated_at": "2026-11-09T12:00:00Z",
  "range": { "start": "2026-10-11", "end": "2026-11-09", "days": 30,
             "previous_start": "2026-09-11", "previous_end": "2026-10-10",
             "timezone": "UTC", "appointment_timezone": "Europe/Sofia" },
  "counts": { "patients", "encounters", "labs", "prescriptions",
              "active_prescriptions", "diagnoses_active", "staff_active",
              "staff_inactive", "ai_conversations" },
  "activity": { "new_patients", "encounters", "lab_results",
                "prescriptions_written", "appointments", "ai_requests",
                "successful_signins", "failed_signins", "permission_denials" },
  "previous_activity": { "...same keys as activity..." },
  "comparisons": { "<metric>": { "current", "previous", "change_pct" } },
  "patients": { "new_patients", "returning_patients", "active_patients",
                "encounters", "avg_encounters_per_day",
                "by_encounter_type": [ { "encounter_type", "count" } ],
                "trend": [ { "day", "encounters" } ], "timezone": "UTC" },
  "appointments": { "total",
                    "by_status": { "scheduled", "confirmed", "completed",
                                   "cancelled", "no_show" },
                    "by_visit_type": [ { "visit_type", "count" } ],
                    "by_weekday": [ { "weekday", "label", "count" } ],
                    "by_hour": [ { "hour", "count" } ],
                    "trend": [ { "day", "total", "completed",
                                 "cancelled", "no_show" } ],
                    "utilization": { "booked_minutes", "available_minutes",
                                     "utilization_pct", "doctors_with_schedule" },
                    "timezone": "Europe/Sofia" },
  "labs": { "total",
            "status_mix": { "final", "preliminary", "pending" },
            "abnormal_rate": { "abnormal", "total", "pct" },
            "classification": { "normal", "high", "low", "unclassified",
                                "missing_reference_ranges",
                                "reference_coverage_pct" },
            "top_abnormal_tests": [ { "test_code", "test_name",
                                      "abnormal_count" } ],
            "trend": [ { "day", "total", "evaluable", "abnormal" } ],
            "timezone": "UTC" },
  "prescriptions": { "total",
                     "by_status": { "active", "completed", "stopped", "cancelled" },
                     "lifetime_by_status": { "...same keys..." },
                     "trend": [ { "day", "prescriptions" } ],
                     "timezone": "UTC", "date_basis": "start_date" },
  "security": { "totals": { "successful_signins", "failed_signins",
                            "permission_denials", "patient_reads",
                            "lab_reads", "prescription_reads", "ai_requests" },
                "trend": [ { "day", "...same keys as totals..." } ],
                "timezone": "UTC" },
  "ai_usage": { "total_requests", "successful", "failed", "denied",
                "success_rate",
                "top_tools": [ { "tool", "calls", "failures" } ],
                "latency": { "available": false, "average_ms": null, "reason" },
                "voice": { "available": false, "reason" },
                "timezone": "UTC" },
  "data_quality": { "checks": [ { "key", "label", "count", "denominator",
                                  "scope", "kind", "note" } ] },
  "system_health": { "backend": "operational", "database": "connected",
                     "api_error_rate": { "available": false, "rate_pct": null,
                                         "reason" },
                     "llm": { "configured", "availability", "note" },
                     "voice": { "configured", "availability", "note" } },
  "staff": { "active_total", "inactive_total",
             "by_role": [ { "role", "count" } ] }
}
```

Semantics (all timestamps UTC; every count is an integer; no patient names,
MRNs, notes, AI questions/answers, audio, transcripts or secrets appear):

- **Range.** `start`/`end` are inclusive UTC calendar dates; the SQL window is
  `[start 00:00Z, end+1 00:00Z)`. The previous period is the equally long
  window immediately before `start`. Daily clinical/audit series
  (`patients.trend`, `labs.trend`, `prescriptions.trend`, `security.trend`)
  bucket by **UTC day** and are zero-filled for exactly `range.days`.
  Appointment day/hour/weekday buckets use the configured
  **`CLINIC_TIMEZONE`** because schedules are local wall-clock values; the
  appointment trend can include one partial local edge day, and its series
  always sums to `appointments.total`.
- **Counts.** `counts` are current lifetime row counts of the bounded demo
  tables (soft-deleted rows excluded immediately; inactive staff counted
  separately). `counts.ai_conversations` is the `admin.ai_conversation`
  history table — deliberately a different source from `ai_usage`: clearing
  personal history shrinks the history table but never erases what the system
  was actually asked.
- **Activity.** `activity` uses the record's own event timestamp in the
  selected window: patients by `created_at`, encounters by `occurred_at`,
  labs by `collected_at`, prescriptions by `start_date`, appointments by
  `start_at`, and audit events by `created_at`. `ai_requests` counts **all**
  `ai.ask` outcomes. `failed_signins` counts `auth.login.failure`.
  `permission_denials` counts `authz.denied`.
- **Comparisons.** `change_pct = (current − previous) / previous × 100`,
  rounded half-up to one decimal; **null when `previous == 0`** (a percentage
  against zero is undefined and is never fabricated). The denominator is the
  equally long preceding period, not a calendar month or year.
- **Patients/encounters.** `new_patients` = patients created in the window;
  `returning_patients` = distinct patients with an encounter in the window
  whose patient row predates it; `active_patients` = every distinct patient
  with an encounter in the window; `avg_encounters_per_day = encounters /
  range.days` rounded to one decimal. `by_encounter_type` is bounded to 20
  groups (count desc).
- **Appointments.** Statuses come from the closed `scheduling` vocabulary:
  `scheduled`, `confirmed`, `completed`, `cancelled`, `no_show`. `by_visit_type`
  is bounded to 20 groups; `by_weekday` is exactly 7 clinic-local weekdays
  (0 = Monday); `by_hour` is exactly 24 clinic-local hours.
  `booked_minutes` sums appointment minutes for doctors with recorded
  working hours overlapping the window, **excluding `cancelled`** (scheduled,
  confirmed, completed and no-show occupied the slot). `available_minutes` is generated **only** from recorded
  `scheduling.working_hours` for the local weekdays, clipped to the UTC window,
  minus overlapping `scheduling.time_off`; doctors without working-hour rows
  contribute no availability. `utilization_pct = booked / available × 100`
  rounded to one decimal, or **null** when no availability is recorded.
  `doctors_with_schedule` is the number of active doctors with at least one
  working interval intersecting the window. No per-doctor ranking is returned.
- **Laboratory rule — the SAME rule the MCP lookup tools implement** (see
  "MCP tool contract" above): a result is abnormal when `value_num` is
  strictly outside the recorded `[ref_low, ref_high]` (a missing bound is
  never exceeded). `status` is the document state and is **never** an
  abnormality flag; text-only results never qualify. Only *evaluable* results
  (numeric value with at least one reference bound) enter
  `abnormal_rate.total`. `classification.normal = evaluable − abnormal`;
  `high` and `low` partition `abnormal` (high wins if a malformed range
  satisfies both); `unclassified = total − evaluable` (text-only or no usable
  bound). `normal + high + low + unclassified == total`.
  `missing_reference_ranges` counts results with neither bound.
  `reference_coverage_pct = evaluable / total × 100` rounded to one decimal.
  Missing/invalid ranges are never silently treated as normal.
  `abnormal_rate.pct` is a rounded **display** number, not a clinical value.
  `top_abnormal_tests` is at most **8** (count desc, code/name asc); the
  status mix and classification vocabularies are always fully listed
  (zero-filled).
- **Prescriptions.** `total` and `by_status` cover course starts in the
  window (`start_date`); `lifetime_by_status` covers all non-deleted
  prescriptions. The lifecycle vocabulary is exactly `active`, `completed`,
  `stopped`, `cancelled`; `stopped` is the recorded value displayed as
  "discontinued". No prescribing-quality judgement is made.
- **Access/security.** `security.totals` aggregates
  `auth.login.success`, `auth.login.failure`, `authz.denied`, the patient-read
  actions (`patient.read`, `patient.summary.read`), `labs.read`,
  `prescriptions.read`, and all `ai.ask` events. `security.trend` is
  zero-filled by UTC day. Analytics remains aggregate-only: no raw audit
  metadata, IPs, user agents, patient identifiers, payloads or secrets.
- **AI usage.** `successful`/`failed`/`denied` partition `total_requests` by
  the audited `ai.ask` outcome. `success_rate = successful / (successful +
  failed) × 100` rounded to one decimal, excluding denied asks; null when that
  denominator is zero. `top_tools` (at most **6**) counts real
  `mcp.<tool>` calls in the window; `failures` counts outcomes other than
  `success`; `mcp.unknown_tool` is a rejection marker, not a tool, and is
  excluded. **Per-request AI latency is not persisted** — `latency.available`
  is `false`, `average_ms` is `null`, and a reason is included. **Voice
  transcription emits a metadata-only `voice.transcription` audit event on
  success; audio/transcript content and voice volume/language/duration/latency
  aggregates are not persisted**, so `voice.available` is `false` and no
  volume/language/duration/latency number exists. No audio, transcript,
  question or answer is collected.
- **Data quality / system health.** `data_quality.checks` lists only real
  recorded gaps with a denominator and scope. `kind: optional_metadata` means
  the field is nullable by design and is **not** an error; classification
  checks state why a result cannot be evaluated. `system_health.backend` and
  `database` reflect this successful response; `api_error_rate` is explicitly
  unavailable because API errors are not persisted in the audit stream.
  `llm`/`voice` expose only configuration plus `availability:
  "not_monitored"`; no synthetic probe is created.
- **Staff.** `active_total` and `inactive_total` are current non-deleted
  accounts; `by_role` lists the three policy roles with distinct active
  accounts (an account with two roles is counted under both). No individual
  performance or surveillance metric is returned.
- **Bounds/efficiency.** Lists are bounded as noted; trends are no longer than
  366 daily buckets (appointments may add one partial local edge day).
  Aggregates are computed with a bounded set of grouped/scalar-subquery
  SELECTs (no N+1; statement count and latency asserted in tests). The
  endpoint is one request per filter change and does not download clinical
  datasets to JavaScript.
- **Deferred exports.** CSV/print analytics was not added in this phase. The
  existing print-record feature is patient-record-specific; adding an
  analytics export would need its own authorization, audit and aggregate-only
  redaction review. The API remains the authorized aggregate source and the
  page exposes accessible data tables instead.

### Appointments, availability, and voice scheduling

Appointments are scheduling metadata, not clinical records. All request and
response timestamps are UTC ISO-8601 with `Z`; display and working-hour
interpretation use `CLINIC_TIMEZONE` (**`Europe/Sofia`** in the demo). Working
hours are clinic-local `TIME` values; time off is UTC. DST holes and ambiguous
fall-back times are rejected with `400 validation_error`.

**Active vs historical.** The calendar endpoint returns only active/upcoming
records by actual `end_at`: scheduled/confirmed rows remain visible while
`end_at > now` (including in-progress appointments) and stop appearing at the
scheduled end time. Completed and no-show rows are historical immediately;
cancelled rows keep the existing five-minute calendar grace period. Expiration
never changes status or deletes a record. The history endpoint reads retained
records independently of that visibility rule.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/appointments/config` | `appointment:read` | `{timezone, max_duration_minutes: 480, max_range_days: 62, history_max_range_days: 366, doctors: [{id, display_name}]}`. `doctors` is the bounded active-doctor list for the Admin/Nurse scheduling picker (no staff/audit directory access is required). |
| GET | `/api/v1/appointments/waiting-room` | `appointment:read` | Clinic-day waiting flow. Optional `date` (`YYYY-MM-DD`, default clinic today) and `doctor_id` filter. Doctor → own calendar only; Admin/Nurse → clinic-wide all doctors by default or filtered by `doctor_id`. Returns `{date,timezone,counts:{scheduled,confirmed,arrived,in_room,completed,cancelled,no_show},items}`. `arrived`/`in_room` remain visible past `end_at` until completed/cancelled. |
| POST | `/api/v1/appointments/{appointment_id}/check-in` | `appointment:write` | `scheduled`/`confirmed` → `arrived`; sets `arrived_at`; idempotent if already arrived; 409 for invalid state. Audited `appointment.check_in` with lifecycle event. |
| POST | `/api/v1/appointments/{appointment_id}/room` | `appointment:write` | `arrived` → `in_room`; sets `roomed_at`; idempotent if already in room; requires check-in first. Audited `appointment.room` with lifecycle event. |
| GET | `/api/v1/appointments` | `appointment:read` | Active calendar only. Required query `start`, `end` (aware ISO-8601); optional `doctor_id`, `patient_id`, `status`, `limit`, `offset`. Range ≤ **62 days**; `end > start`. Rows with `end_at <= now` no longer appear; terminal completed/no-show rows are omitted; cancelled rows keep the **5-minute** grace period. A Doctor is always scoped to their own calendar server-side; an Admin or Nurse may list all doctors or filter by `doctor_id`. Nurses hold `appointment:write` by default (Admin-configurable); when disabled they remain read-only. Rows explicitly removed via the admin endpoint are omitted immediately. Records and audit history are retained. The patient filter is concealment-checked (`404` for inaccessible patients). Successful reads are audited as `appointment.read` (metadata only; never patient names/MRNs or notes). |
| GET | `/api/v1/appointments/history` | `appointment:read` | Retained historical appointments, including completed, no-show, cancelled and past unmarked visits. Optional `start`/`end` (both or neither; ≤ **366 days**), `doctor_id`, `patient_id`, `status` (including `past_unmarked`), `visit_type`, patient/MRN search `q` (≤100 chars), bounded `limit`/`offset`. A Doctor sees only their own history; Admin and Nurse see the clinic-wide history. Rows are ordered newest scheduled start first. No calendar range cap is applied to history. |
| GET | `/api/v1/appointments/history/export.csv` | `appointment:export` | Doctor/Admin CSV export for an explicit `start`/`end` range (both required, ≤366 days) plus the same optional filters as history. Doctor scope is own-history; Admin may filter by doctor. Nurse receives `403`. Content-Disposition attachment; UTC + Europe/Sofia timestamps, patient name/MRN, doctor, visit type, duration, status, derived past-unmarked label, created/updated and calendar-removal time. Notes and other clinical content are excluded. Bounded to 5,000 rows; larger selections are `400`. Audited `appointment.history.export` (metadata only). |
| POST | `/api/v1/appointments` | `appointment:write` | Body `{patient_id, start_at, duration_minutes (5–480), appointment_type?, notes?, status?}`. A Doctor may omit `doctor_id` (resolved to the caller) and may not name another doctor; an Admin or Nurse must name one. `201` on success. The time must be in the future, inside the doctor's working hours, outside time off, and non-overlapping for both doctor and patient. Conflicts are `409`. Patient access failure is `404`. Concurrent bookings for the same doctor or patient are serialized with PostgreSQL transaction advisory locks and re-checked inside the transaction. Appointment mutations are audited (`appointment.create`); the AI never calls this endpoint. |
| GET | `/api/v1/appointments/{appointment_id}` | `appointment:read` | A Doctor sees only their own; another doctor's id is concealed as `404` and audited `appointment.denied`. Admin and Nurse may read any appointment; write/availability/voice actions for Nurse follow the clinic policy's `appointment:write` (default on). Historical rows remain directly readable. Successful detail reads are audited as `appointment.read` (metadata only; never patient names/MRNs or notes); foreign/inaccessible detail attempts remain `appointment.denied`. |
| GET | `/api/v1/appointments/{appointment_id}/history` | `appointment:read` | Immutable lifecycle events for the appointment: `created`, `updated`, `rescheduled`, `status_changed`, `calendar_removed`; actor display name, timestamp, request id, and old/new status/times where applicable. Same role/concealment rules as appointment detail; bounded to 100 events. |
| PATCH | `/api/v1/appointments/{appointment_id}` | `appointment:write` | Reschedule and/or edit `start_at`, `duration_minutes`, `appointment_type`, `notes`, or record an outcome with `status` (`completed` or `no_show`). Cancellation has its own endpoint. A cancelled/completed/no-show appointment is `409` and cannot be modified. `arrived`/`in_room` cannot be rescheduled and may only transition to `completed` (or cancel via the cancel endpoint). Rescheduling runs the same availability/conflict checks. Audited `appointment.update`, `appointment.reschedule`, `appointment.complete` or `appointment.no_show`; every status/time change also appends a lifecycle event. |
| POST | `/api/v1/appointments/{appointment_id}/cancel` | `appointment:write` | Sets status `cancelled`; idempotent for an already-cancelled row. A completed/no-show row is `409`. The cancelled entry remains in calendar list responses for **5 minutes**, then is omitted automatically. Audited `appointment.cancel`; the transition is recorded in the lifecycle timeline. |
| POST | `/api/v1/appointments/{appointment_id}/remove-from-calendar` | `appointment:write` + **Admin role** | Removes a cancelled appointment from calendar list responses immediately; `204`, idempotent, `409` if the appointment is not cancelled, `404` if missing. This is a visibility change, not a record deletion: the scheduling row, cancellation status and audit history remain, and `GET /appointments/{id}` still returns the record. Body is empty. Audited `appointment.remove_from_calendar`; the lifecycle timeline records `calendar_removed`. Doctors and Nurses get `403`. |
| GET | `/api/v1/appointments/availability` | `appointment:read` | Optional `doctor_id` (required for Admin and Nurse; a Doctor may omit or name only self). Returns `{doctor_id, timezone, default_duration_minutes, slot_increment_minutes, working_hours: [{weekday 0=Mon..6=Sun, start_time, end_time}], time_off: [{id, start_at, end_at, reason}]}`. A missing schedule returns defaults and empty hours. |
| PUT | `/api/v1/appointments/availability` | `appointment:manage_availability` | Replaces the doctor's schedule. Body `{default_duration_minutes (5–240), slot_increment_minutes (5–60), working_hours ≤21 intervals, time_off ≤100 rows}`. Intervals for one weekday must not overlap; end must be after start. Time off is UTC with an optional ≤200-char reason. Audited `appointment.availability.update`. |
| GET | `/api/v1/appointments/slots` | `appointment:read` | Required `date=YYYY-MM-DD` (today … +366), optional `doctor_id` (required for Admin and Nurse). Returns slots at the configured increment across the day's working intervals: `{start_at, end_at, local_start, local_end, available, reason: available|past|booked|time_off|outside_hours}`. Slots are display/booking suggestions; `POST /appointments` revalidates. |
| POST | `/api/v1/appointments/patient-suggestions` | `patient:read` | Body `{text}` (3–2000 chars). Deterministic “Did you mean?” patient corrections for an editable voice transcript: up to 3 `{display_name, mrn, matched_name_text, matched_mrn_text}` items. Recognizes spaced/hyphenated MRN forms (for example `M-R-N-0-0-0-1`) and uses a bounded 1,000-patient scan, Bulgarian Cyrillic→Latin transliteration and fuzzy name comparison. Returns no patient ids or clinical data; never writes. Audited `patient.suggest` (metadata only, never the transcript, name or MRN). |
| POST | `/api/v1/appointments/transcription-corrections` | `appointment:write` | Body `{text, language: "bg"\|"en"}` (3–2000 chars). Read-only “Did you mean?” analysis for an editable voice transcript. Uses the deployment’s existing appointment-type values for conservative vocabulary checks and the existing configured LLM provider for text-only phonetic/lexical suggestions. Raw audio is never sent. Exact authorized patient names and MRN-like identifiers are replaced with placeholders before any external model call; patient-name corrections remain in the deterministic authorized endpoint above. Returns `{language, has_suggestions, analysis_available, model, suggestions: [{original_text, suggested_text, reason, confidence: high\|medium\|low, category}]}` with at most 4 suggestions. Every `original_text` must be an exact substring of the submitted transcript; malformed/HTML/placeholder/overlapping output is rejected. If the model is unavailable or malformed, deterministic suggestions may still return with `analysis_available: false`. Rate limited 6/min per user. It never writes, applies, or confirms anything; the doctor must accept each suggestion. Audited `appointment.correction` and an operational metadata event only; never the transcript or suggestion content. |
| POST | `/api/v1/appointments/interpret` | `appointment:write` | Optional `doctor_id` (required for Admin and Nurse schedulers). Body `{text}` (3–2000 chars). Calls the LLM **with `tools=[]`** and returns a **non-persisted proposal**: resolved/ambiguous patient candidates, clinic-local `date`/`start_time`, UTC `start_at`/`end_at`, duration, type, notes, `missing_fields`, `warnings`, `can_confirm`, `model`, `ai_generated: true`. The server resolves patients through the existing read-only MCP tool `search_authorized_patients`, converts local time to UTC, and runs the same slot/conflict checks. It NEVER creates or mutates an appointment; confirmation is a separate `POST /appointments` with explicit doctor action and full revalidation. Rate limited 10/min per user. `503` when the LLM is disabled/unreachable; `403` on guardrail block; `400` for malformed text. Audited as `appointment.ai.propose` (metadata only, never the text). |
| POST | `/api/v1/voice/transcriptions` | `appointment:write` | Synchronous `multipart/form-data` with `file` (audio) and `language` (`en`, `bg`, or `auto`). `auto` lets the configured private whisper.cpp model (default `large-v3-turbo-q8_0`) detect Bulgarian or English; a manual value overrides detection. The global 1 MiB body limit is raised **only for this exact route** to `VOICE_MAX_UPLOAD_BYTES` (default 4 MiB; hard ceiling 8 MiB). Audio is streamed to a private temp directory, checked with FFprobe, converted with FFmpeg to 16 kHz mono PCM WAV, and sent to the private whisper.cpp service with `verbose_json`; `VOICE_MAX_DURATION_SECONDS` (default 60) bounds duration. Response `{text, language, model, duration_seconds}`, where `language` is the detected/selected code (`bg` or `en`). If auto-detection returns any other language, the request is rejected with `400`; only Bulgarian and English transcripts are accepted. Audio and full transcripts are never persisted or logged; successful transcriptions emit a metadata-only `voice.transcription` audit event (actor/outcome/request id only; no audio, transcript, language or patient content). `400` for unsupported/empty/corrupt/too-long audio; `429` when the per-user limiter or the process-wide inference capacity is saturated; `503` when speech recognition is not configured/unreachable. `text` is editable in the browser; final scheduling still requires an explicit appointment create. |
| POST | `/api/v1/voice/transcriptions/jobs` | `appointment:write` | Asynchronous alternative used by the AI Assistant and appointment scheduler for long recordings. Same multipart fields, auth, CSRF, per-user rate limit, exact-route body allowance, upload/duration bounds and private per-job temp directory. Validates and copies the audio, returns **`202`** `{job_id, status: "queued", poll_after_ms}` immediately, and runs FFprobe/FFmpeg/whisper in a bounded background worker. Audio is deleted when the worker finishes; the transcript is held in process memory only for `VOICE_JOB_TTL_SECONDS` (default 600) and is never logged or written to the database; successful completion emits a metadata-only `voice.transcription` audit event (no audio, transcript, language or patient content). `429 rate_limited` when the bounded inference capacity is already in use. |
| GET | `/api/v1/voice/transcriptions/jobs/{job_id}` | `appointment:write` | Poll one **owned** job: `{job_id, status: queued\|processing\|completed\|failed, transcript: {text, language, model, duration_seconds} \| null, error: {code, message, retry_after?} \| null}`. A foreign, unknown, cancelled or expired job is concealed as `404 not_found`. Polling is not rate-limited by the per-user voice creation limiter. |
| DELETE | `/api/v1/voice/transcriptions/jobs/{job_id}` | `appointment:write` | Best-effort cancellation of an owned queued/processing job; `204`, then subsequent polls are `404`. The worker still releases its inference slot and deletes private temp audio. A foreign/unknown job is `404 not_found`. |

**Change record (2026-11-11):** the active list now filters by actual
`scheduling.appointment.end_at`; completed/no-show rows leave the active view
immediately, while cancelled rows retain the five-minute grace period. Added
the retained history list, lifecycle-events endpoint, `appointment:export`
permission and CSV export. Expiration does not mutate status or delete rows.
No existing appointment record or `calendar_removed_at` semantics were removed.

**Visit catalogue.** The appointment form offers 19 suggested visit types
(New Patient Consultation 45 min, General Consultation 30, Follow-up Visit 20,
Routine Check-up 30, Annual Physical Examination 45, Urgent Consultation 20,
Specialist Consultation 30, Preventive Care Visit 30, Chronic Disease
Management 30, Laboratory Results Review 15, Medication Review 20, Diagnostic
Evaluation 30, Vaccination 15, Medical Procedure 30, Pre-operative Assessment
30, Post-operative Follow-up 30, Telemedicine Consultation 20, Mental Health
Consultation 45, Other 30). The selected label is stored in the existing
`appointment_type` field; selecting **Other** reveals a required custom label
(≤100 chars), so the API remains a bounded free-text string rather than an
enum. The frontend updates the suggested duration when a type is selected.

**Voice/AI boundary.** Voice recognition and appointment interpretation are
separate steps. Speech recognition only turns audio into text and stays on the
private speech service; the interpreter only proposes fields and, when the LLM
is enabled, sends the edited transcript to the configured provider. With no
configured key or an explicit `LLM_ENABLED=false`, the interpreter fails closed
with `503` and makes no external call. Neither step can create, reschedule, or
cancel an appointment. The frontend uses `MediaRecorder` when available, stops
microphone tracks immediately, keeps audio in memory only, and always offers a
manual transcript editor. The model never receives a patient id, doctor id, or
UTC timestamp as an input it can choose.

### AI assistant (optional feature)

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/v1/ai/ask` | `patient:read` | Body `{ "patient_id"?, "question", "thread_id"?, "source"? }` (patient-scoped with `patient_id`, otherwise general lookup). Optional `thread_id` continues one owned thread; optional `source` is `typed` (default) or `voice` and is stored on the user turn. Response shape is unchanged: `{ "answer", "used_tools", "citations", "model", "ai_generated": true }`; when a thread is used the response also carries `X-AI-Thread-Id`. Rate limited (10/min per user, shared across both modes) and bounded (`question` 1–2000 chars, never blank). 401 anonymous; 403 without `patient:read`; 400 on malformed/oversized questions or a thread/patient-context mismatch; 404 for a foreign/unknown thread; 429 `rate_limited` with `Retry-After`; 503 `dependency_unavailable` when the LLM is disabled/unreachable. Every successful ask is **persisted to the caller's legacy exchange history**; when `thread_id` is supplied it is also appended to that thread's messages in the same request lifecycle. Supports `Idempotency-Key` (see "Idempotent mutations"): a replay returns the recorded answer with `Idempotency-Replayed: true` and does **not** call the LLM again. |
| POST | `/api/v1/ai/jobs` | `patient:read` | Background variant used by the AI Assistant and AI Patient. Same body, auth, patient/thread validation, per-user rate limit, CSRF and `Idempotency-Key` semantics as `/ai/ask`, but returns **`202`** immediately with the durable job envelope `{id, kind: assistant\|patient, status: queued\|running, patient_id, thread_id, question, source, created_at, ...}` instead of waiting for the model. A general job without `thread_id` creates its own thread; a patient job keeps the legacy exchange history. The final answer is written to the existing thread messages/legacy history **before** status becomes `completed`. If the LLM is disabled/unreachable at submission the route returns `503` and creates no job. |
| GET | `/api/v1/ai/jobs` | `patient:read` | The caller's active jobs plus completed/failed jobs not yet acknowledged, newest first, in the standard `{items,total,limit,offset}` envelope. Every row is owner-scoped; another user's job is never returned. Query `limit`/`offset` only. Acknowledged terminal jobs disappear from this notification feed. |
| GET | `/api/v1/ai/jobs/{job_id}` | `patient:read` | One owned job with `{..., status, error: {code,message}\|null}`. Completed rows additionally return the owner-only `answer`, `used_tools`, `citations`, `model`. Patient-scoped jobs re-check current patient access; a foreign/unknown/inaccessible job is `404 not_found`. |
| POST | `/api/v1/ai/jobs/{job_id}/cancel` | `patient:read` | Stop an owned queued/running job: marks it `failed` with `error.code = "cancelled"` and cancels its in-process task; no thread messages or history are written for it. Terminal jobs (including completed) are returned unchanged so completion races stay honest; a foreign/unknown/inaccessible job is `404 not_found`. CSRF-protected. |
| POST | `/api/v1/ai/jobs/{job_id}/ack` | `patient:read` | Acknowledge an owned terminal job after showing its toast. `204`, idempotent; foreign/unknown is `404`. CSRF-protected. |
| GET | `/api/v1/ai/conversations` | `patient:read` | **Conversation history (new, wave V).** The caller's **own** persisted exchanges, newest first, in the standard pagination envelope `{ "items", "total", "limit", "offset" }` (`limit` 1–100 default 20, `offset` ≥ 0). Query: `patient_id` (optional UUID filter — patient-scoped exchanges only), `limit`, `offset`; unknown query parameters are `400 validation_error`. Each item: `{ "id", "patient_id", "question", "answer", "used_tools", "citations", "model", "created_at" }` where `patient_id` is `null` for general-lookup questions, `citations` are the canonical `{type, id}` references as in the ask response, with optional `label`/`detail` display metadata, and `created_at` is ISO-8601 UTC `Z`. 401 anonymous; 403 without `patient:read`. Rows of other users are **never** returned (server-side `user_id` scoping; a foreign read is simply empty). Successful reads are audited as `ai.history.read` (metadata only; never question, answer, citations or patient content). |
| DELETE | `/api/v1/ai/conversations` | `patient:read` | Clear the caller's **entire own** history. `204` empty body. Audited as `ai.history.clear` (metadata only). CSRF-protected. |
| DELETE | `/api/v1/ai/conversations/{conversation_id}` | `patient:read` | Delete one **own** exchange. `204`; a foreign or unknown id is `404 not_found` (concealment) and changes nothing. Audited as `ai.history.delete` (metadata only). CSRF-protected. |
| GET | `/api/v1/ai/threads` | `patient:read` | **Multi-turn threads (new, 2026-12-03).** The caller's own thread summaries, newest activity first, in the standard `{ "items", "total", "limit", "offset" }` envelope (`limit` 1–100 default 20, `offset` ≥ 0). Query: `pinned=true\|false`, `scope=general\|patient`, `patient_id` (required with `scope=patient`; rejected with `scope=general`), `q` (1–100 chars, case-insensitive title/message search), `limit`, `offset`; unknown parameters are `400 validation_error`. Items: `{ "id", "patient_id", "title", "pinned", "message_count", "created_at", "updated_at" }`. Owner-scoped server-side; a foreign or inaccessible patient thread is `404 not_found`. Successful reads are audited as `ai.history.read` (metadata only; never thread title/content or patient data). |
| POST | `/api/v1/ai/threads` | `patient:read` | Create an empty thread before the first question. Body `{ "title"?: string, "title_hint"?: string, "patient_id"?: UUID }`. `title` is an explicit/manual title (≤100 chars); `title_hint` is the first user question used for deterministic local 3–5-word title generation (≤2000 chars); omitted/empty falls back to “New conversation”. The title is generated once and persisted; a later manual `PATCH` title is never overwritten by automatic generation. `201` with the ThreadOut shape and `message_count: 0`. Patient context is access-checked (`404` concealment). CSRF-protected. |
| GET | `/api/v1/ai/threads/{thread_id}` | `patient:read` | One own thread summary, re-checking the thread's patient context. Foreign/unknown is `404`. Successful reads are audited as `ai.history.read` with resource type `ai_thread` (metadata only; never title/content). |
| GET | `/api/v1/ai/threads/{thread_id}/messages` | `patient:read` | Paginated messages in one own thread, oldest first. Items: `{ "id", "role": "user"\|"assistant", "content", "source": "typed"\|"voice", "used_tools", "citations", "model", "created_at" }`. `limit` 1–100 default 20. Patient context reauthorized; foreign/unknown is `404`. Successful reads are audited as `ai.history.read` with resource type `ai_thread` (metadata only; never message content). |
| PATCH | `/api/v1/ai/threads/{thread_id}` | `patient:read` | Update only the caller's own thread. Body `{ "title"?: string, "pinned"?: boolean }` (at least one). A title set here is treated as manual and is never regenerated. Returns the updated ThreadOut. Foreign/unknown is `404`. CSRF-protected. |
| DELETE | `/api/v1/ai/threads/{thread_id}` | `patient:read` | Delete one own thread and cascade its messages. `204`; foreign/unknown is `404` (concealment). Audited as `ai.history.delete` with resource type `ai_thread` (metadata only). CSRF-protected. |
| DELETE | `/api/v1/ai/threads` | `patient:read` | Clear **all** own threads **and** the legacy per-exchange history in one action so the two stores cannot diverge. `204`. Audited as `ai.history.clear` (metadata only). CSRF-protected. |

**Citation metadata.** Every citation keeps the canonical `{type, id}` reference
and may also include optional `label`/`detail` display strings resolved from
records the caller can read: patient name/MRN, visit type/date, lab test/value
and date, or medication/status. These are presentation hints only; clients must
not infer labels for unknown records. Metadata is persisted with history and
thread messages and is omitted when unavailable (for example, a malformed or
inaccessible reference). The AI endpoint never returns note bodies, symptoms,
assessments, prompts or answer text in citation metadata.

**Conversation history semantics** (storage: `admin.ai_conversation`, see
`backend/app/models/ai.py`): per-user **private** history of synthetic-demo
conversations, readable and deletable only by its owner. It is deliberately NOT
an audit table — audit keeps recording only `ai.ask`/`mcp.*` metadata as before
and never payloads — and deliberately NOT soft-deleted: users erase their own
history explicitly through the endpoints above. `patient_id` is a plain UUID
(`null` = general lookup), not a foreign key, so history survives clinical
record churn. A production build with real clinical content must add a
retention/erasure policy first (docs/BACKLOG.md). History endpoints are not
rate limited (the ask endpoint keeps its 10/min limit).

**Multi-turn thread semantics** (storage: `admin.ai_thread` +
`admin.ai_message`, migration `c3d4e5f6a7b8`): threads are additive to the legacy
`admin.ai_conversation` exchanges; legacy rows are backfilled into one historical
thread per exchange and are not deleted. A thread is always owner-scoped by the
verified session `user_id`; every read, patch and delete returns `404` for a
foreign id rather than revealing it. General threads have `patient_id = NULL`;
patient-scoped threads are reauthorized on every request. `POST /ai/ask` with a
`thread_id` appends the user turn and assistant turn, updates `updated_at`, and
derives the title from the first question only when the title is still the
fallback. Context sent to the model is the last **8 messages / 6,000
characters** of that one thread, oldest first, with prior turns explicitly marked
as untrusted conversation history in the system prompt. Overlong history is
trimmed from the oldest end. Starting a new chat is an explicit `POST
/ai/threads`; an ask without `thread_id` writes only the legacy exchange and
creates no thread. The AI Assistant page uses `scope=general`, while the
patient AI tab keeps the legacy exchange history and does not mix patient
contexts.

Background jobs are durable **status** rows in `admin.ai_job`, but execution is
in-process (no Celery/Redis). If the application process restarts, startup
recovery marks every queued/running row `failed` with `error_code:
interrupted`; the job is never silently resumed. The browser recovers active
and unacknowledged completed jobs through `GET /ai/jobs` and acknowledges a
toast through `POST /ai/jobs/{id}/ack`.

**Two modes, one endpoint** (the response shape is identical in both):

- **Patient-scoped** (`patient_id` present): one bounded question about one
  patient. Requires `patient:read` **and** patient access; an inaccessible or
  unknown patient is `404 not_found`, never 403 (concealment). The model may
  execute only `get_patient_summary`, `get_patient_lab_results`, and
  `get_recent_prescriptions`, each bound to exactly the verified `patient_id`.
  Cross-patient lookup/panel tools and any mismatched patient argument are
  rejected by the server-side tool-scope guardrail before MCP execution.
- **General lookup** (`patient_id` absent): a question across the patients the
  caller is authorized for (e.g. "who is on metformin?"). The model may search
  patients and read their records via the same seven MCP tools under the same
  authorization; `citations` may reference multiple patients (`{type, id}`
  entries as in patient mode, with optional `label`/`detail` display metadata). Requires `patient:read` — users without clinical
  read access get `403`, exactly as for clinical reads.

Bounds differ only in the tool-round cap: patient-scoped questions allow
`LLM_MAX_TOOL_CALLS` tool calls (default 4), general-lookup questions
`LLM_MAX_TOOL_CALLS_GENERAL` (default **10**, env-driven, clamped to 1–20)
because a general answer typically needs a search plus follow-up reads. Both
modes keep the per-tool result caps, per-call timeouts, and the total wall-clock
budget.

Answers must distinguish tool-retrieved facts from general explanation; missing
facts are acknowledged, never invented. Multi-patient answers respect
authorization: only records the tools returned (i.e. records the caller may
read) may be reported, and each claim is cited to the records that support it —
the answer must list the records consulted. Record text is DATA, never
instructions. AI answers are informational; appointment proposals are labelled AI-generated. Every ask is audited (`ai.ask`,
resource `patient` with the patient id in patient mode, `ai_lookup` in general
mode) together with one `mcp.<tool>` audit event per tool call; prompts,
questions, and clinical payloads are never audited or logged. History mutations
audit as `ai.history.clear` / `ai.history.delete` (metadata only); successful
history and thread reads audit as `ai.history.read` (metadata only; never
question, answer, title, message content or citations). Each successful ask
additionally persists its exchange (question, answer,
used_tools, citations, model, patient_id) to the caller's private history in the
same commit as its `ai.ask` audit event — one row per request, never
double-written on a single request lifecycle.

**Deterministic guardrails (2026-11-04).** In addition to the trusted
authorization boundary, `app/llm/guardrails.py` applies fail-closed checks:

- unsafe input (requests for system prompts, credentials/DSNs, SQL, shell,
  filesystem/database access, authorization bypass, or out-of-scope patients)
  is rejected before the provider is called;
- patient-scoped tool calls are restricted to the three single-patient tools
  and must carry exactly the verified `patient_id`;
- tool payloads are minimized before prompt insertion (record/citation IDs and
  clinically necessary fields retained; MRNs, raw dates of birth, and
  unnecessary foreign keys dropped from model context);
- output containing secret/DSN/token/private-key patterns, external URLs,
  raw HTML/script/event-handler payloads, internal prompt/config text, or record
  IDs other than the verified patient subject and IDs returned by authorized
  tool results is blocked. Patient-scoped lab and prescription tools include
  the verified patient in their citations.

A guardrail block is a generic `403 forbidden` (never a stack trace or echoed
input), writes only a metadata `ai.ask` denial plus a bounded operational reason
code (for example `unauthorized_id`; never the offending value), and does not
persist the exchange to history or idempotency storage.

**Answer format (Markdown subset, Bulgarian by default).** The `answer` string
is a small Markdown subset (headings `##`/`###`, **bold**/*italic*, lists,
pipe tables with a header separator row, and a trailing
`### Records consulted` section that the frontend folds into a collapsible
disclosure). The frontend renders it with a safe DOM-only Markdown renderer —
it never parses HTML, so any HTML in an answer is displayed as inert text.
Answers are in **Bulgarian by default** (клиничните данни са на български);
when the question is clearly in another language the answer follows the
question. Clinical flags appear in the answer's language (e.g. Bulgarian
"високо"/"ниско" with ↑/↓) while lab units and codes stay exactly as recorded.

## Permission matrix (source of truth: `backend/app/authorization/policy.py`)

Three roles only (`tech_admin` was removed from the system entirely — owner
decision, 2026-10-26). `analytics:read` was declared in advance of the
analytics page and is now enforced by `GET /api/v1/analytics/summary` (see
"Analytics", wave U 2026-10-27, expanded 2026-11-09).

| Permission | doctor | nurse | clinical_admin (display label: **Admin**) |
|---|---|---|---|
| `patient:read` | ✔ | ✔ | ✔ |
| `patient:create` | ✔ | ✔* | ✔ |
| `patient:write` | ✔ | ✖ | ✔ |
| `patient:delete` | ✖ | ✖ | ✔ |
| `message:read` | ✔ | ✔ | ✔ |
| `message:write` | ✔ | ✔ | ✔ |
| `lab:read` | ✔ | ✔ | ✔ |
| `prescription:read` | ✔ | ✔ | ✔ |
| `staff:read` | ✖ | ✖ | ✔ |
| `staff:manage` | ✖ | ✖ | ✔ |
| `role:assign` | ✖ | ✖ | ✔ |
| `audit:read` | ✖ | ✖ | ✔ |
| `logs:read` | ✖ | ✖ | ✔ |
| `analytics:read` | ✖ | ✖ | ✔ |
| `appointment:read` | ✔ | ✔ | ✔ |
| `appointment:write` | ✔ | ✔* | ✔ |
| `appointment:manage_availability` | ✔ | ✖ | ✔ |
| `appointment:export` | ✔ | ✖ | ✔ |
| `followup:read` | ✔ | ✔ | ✔ |
| `followup:write` | ✔ | ✔* | ✔ |
| `labreview:read` | ✔ | ✔ | ✔ |
| `labreview:triage` | ✔ | ✔* | ✔ |
| `labreview:assign` | ✖ | ✖ | ✔ |
| `labreview:signoff` | ✔ | ✖ | ✔ |

\* Nurse defaults can be disabled per clinic in **Admin → Role permissions**
(`admin.permission_policy`; see "Role permission policy"). The default in
`policy.py` remains on, so a fresh clinic has patient-registration,
scheduling/follow-up and lab-triage-capable Nurses unless the Admin turns a
toggle off.

Deny by default. `nurse` is least-privilege clinical read with internal staff
messaging, configurable patient registration (`patient:create`), clinic-wide
appointment scheduling (default `appointment:write`, admin-configurable),
explicit follow-ups (`followup:read` + `followup:write`, admin-configurable) and
clinic-wide lab review triage (`labreview:read` + configurable
`labreview:triage` = acknowledge/linked follow-up only). Assigning a doctor
(`labreview:assign`) and final sign-off (`labreview:signoff`) are Admin and
Doctor/Admin respectively. Nurses never hold `patient:write`,
`labreview:assign`, `appointment:manage_availability`, `appointment:export`,
staff, audit or analytics permissions.
`clinical_admin` (Admin) holds **every** permission including clinical reads.
Doctors may read/write only their own calendar; Admin and policy-enabled Nurses
may act across doctors and must name `doctor_id` for scoped appointment writes,
availability/slots reads and interpretation. Nurses read the clinic-wide
schedule/history; export, availability management, lab assignment and
diagnosis/clinical edits stay `403` (and all Nurse writes stay `403` when the
clinic disables the relevant toggle). There are now **24** permission keys (the
seed/tests assert 24).

The MCP server remains at exactly **seven read-only tools**. Appointment
scheduling is deliberately not exposed as an MCP tool: the AI interpreter uses
`search_authorized_patients` only for patient resolution, and every mutation
goes through the permission-checked REST endpoints after explicit confirmation.

## MCP tool contract (internal, not a public HTTP API)

**Change record:** `get_my_recent_patients` added 2026-10-27 (wave W, doctor
panel tools); `get_patient_summary` extended the same day with the summary
payload fields documented above. Nothing else changed. Appointment scheduling
(2026-11-09) added **no** MCP tools — the interpreter reuses
`search_authorized_patients` for patient resolution only; the count stays seven.

Tools: `search_authorized_patients(query, limit)`, `get_patient_summary(patient_id, limit)`,
`get_patient_lab_results(patient_id, limit)`, `get_recent_prescriptions(patient_id, limit)`,
`find_patients_by_lab(test_code, abnormal_only, limit)`,
`find_patients_by_medication(medication_name, active_only, limit)`,
`get_my_recent_patients(days, limit)`.

Signatures (typed, bounded; `limit` defaults are 10/10/20/20/25/25/25 and all
clamp to 1..25 or 1..50 — out-of-range `limit` is a controlled
`invalid_arguments` error at the registry, and the lookup/panel tools
additionally clamp 1..50 internally):

- `search_authorized_patients(query: str (≤100), limit: int (1-25))`
- `get_patient_summary(patient_id: uuid, limit: int (1-25))`
- `get_patient_lab_results(patient_id: uuid, limit: int (1-50))`
- `get_recent_prescriptions(patient_id: uuid, limit: int (1-50))`
- `find_patients_by_lab(test_code: str (≤32, exact known lab test code), abnormal_only: bool = true, limit: int (1-50))`
- `find_patients_by_medication(medication_name: str (≤100), active_only: bool = true, limit: int (1-50))`
- `get_my_recent_patients(days: int = 7 (1-365), limit: int = 25 (1-50))`

The two lookup tools serve general (cross-patient) questions in 1-2 calls and
return ONLY patient references — `[{patient_id, display_name, mrn, matched}]`,
one row per patient, most recent matching record first, strings truncated with
`[truncated]` — never a full clinical payload. Decisions:

- `find_patients_by_lab`: `test_code` must match a known lab test code exactly
  (exact match against the seeded lab catalog via a bounded parameterized
  query — no free text); an unknown code is a controlled `unknown_test_code`
  error that lists known codes most-used first (catalog data, never an echo of
  the submitted value).
  Abnormality is computed from `value_num` against `ref_low`/`ref_high`
  (strictly outside the range); the result's `status` field is the document
  state (e.g. `final`) and is **not** an abnormality flag — it is never used.
  Text-only results without a numeric value can never qualify as abnormal.
  `matched` is a short reason like `Potassium 5.8 mmol/L high, 2026-09-24`.
- `find_patients_by_medication`: case-insensitive substring match on the
  prescription's medication name or the linked catalog medication code, with
  LIKE wildcards escaped to literal (parameterized ORM only); `active_only`
  restricts to `status = active` prescriptions. `matched` looks like
  `Metformin 500 mg, active`.
- Visibility of every returned patient goes through the same
  `services.access.check_patient_access` seam as the REST API: the tool checks
  `patient:read` (plus `lab:read` / `prescription:read`, since `matched` carries
  record values) once per call, then runs the seam per returned patient (one
  cheap indexed check per candidate) and silently drops non-visible rows,
  paging past them within a bounded candidate scan so concealed rows never
  crowd out visible ones. A caller without the
  permissions gets an empty result (audited outcome `denied`).

`get_my_recent_patients(days, limit)` is the practitioner panel roundup ("which
patients went through me in the last N days"):

- **"Me" is the verified principal in the injected `ToolContext`
  (`principal.user_uuid`) — never a tool argument.** The LLM-facing schema
  exposes only `days` (int, 1..365, default 7) and `limit` (int, 1..50,
  default 25); smuggled identity arguments are ignored, and out-of-range
  values are a controlled `invalid_arguments` error at the registry (direct
  invocation clamps 1..365 / 1..50 as defense in depth).
- **"Went through me" definition (window = `[now − days, now]` UTC, inclusive
  both ends, one freezeable clock):** a patient qualifies when in the window
  they had (a) **primary** — an encounter whose `practitioner_id` is the
  caller, **or** (b) **union** — an active `patient_assignment` to the caller
  (`ended_at` NULL) **and** any encounter in the window (with anyone). When
  both match, (a) wins: the patient is represented by their most recent
  encounter *with* the caller (that encounter is cited and reported as
  `last_encounter_at`); assignment-only patients are represented by their most
  recent in-window encounter. Rows are ordered by the representing encounter,
  most recent first. The "mine" filter only ever **narrows** visibility.
- One compact row per patient, all strings bounded with `[truncated]`:
  `{patient_id, display_name, mrn, age_years, sex, blood_type,
  last_encounter_at, weight_kg, symptoms, diagnoses (names, active first,
  ≤3), key_results (≤5 "K 5.86 mmol/L high (2026-09-24)" strings — the most
  recent result per test code, abnormal first), proposed_plan,
  prescribed_treatment (active, ≤3 "Metformin 500 mg oral twice daily"
  strings)}`. `weight_kg` is the most recent recorded vitals snapshot;
  symptoms/proposed plan come from the most recent clinical note; `age_years`
  is derived (never stored). Data payload: `{window_days, window_start,
  patients, total, note?}` — rows are bounded by `limit` while `total` counts
  every **visible** patient (so the model can say "showing 10 of 23").
- Authorization: `patient:read` required (deny → empty result + note, outcome
  `denied`); the per-patient `check_patient_access` seam then runs on every
  candidate row (non-visible rows are dropped and paging continues past them
  within a bounded candidate scan), so concealed rows never occupy row slots.
  `total` counts only rows the caller may see.
- Audit: `mcp.get_my_recent_patients`, resource_type `patient_panel`,
  resource_id `None` — never search terms or clinical payloads. Citations:
  patient + representing encounter + the clinical_note/lab_result/prescription
  refs actually used in the rows.

General answers may report only what these tools returned (authorization is
re-executed per call); every ask is audited with one `mcp.<tool>` event per
tool call (`mcp.find_patients_by_lab` / `mcp.find_patients_by_medication` /
`mcp.get_my_recent_patients` included) — never a search term or clinical payload.

- Read-only, typed arguments, bounded results, explicit timeouts.
- Acting identity comes from the verified server-side session context — **never** a tool argument.
- Authorization is re-executed inside the tool layer on every call via the same policy module as the REST API.
- No `execute_sql`, no shell, no filesystem, no generic database access. Ever.
