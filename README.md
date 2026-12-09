# Clinical AI Platform

A browser-based clinical AI demo: a vanilla HTML/CSS/JS frontend, a FastAPI backend with
role-based authorization and audit logging, a PostgreSQL database of **synthetic**
patient records, an appointment calendar with optional self-hosted whisper.cpp voice
scheduling, and an internal MCP server that lets an optional LLM answer questions
about those records through seven narrow, read-only tools. It is built with
production-grade foundations (deny-by-default authorization, server-side sessions,
parameterized queries, audit events) as a publicly deployable demo.

> **Disclaimer — read this first:** This application runs on **synthetic demo data only**.
> It is **not clinically validated**, is **not a medical device**, and is **not for real
> patient data**. Nothing in it — including AI-generated output — is a diagnosis,
> treatment recommendation, or validated clinical decision. Real patient data requires a
> separate security, privacy, legal, clinical, and regulatory review (see
> `docs/SECURITY.md`).

**Live demo:** not yet deployed — see `docs/DEPLOYMENT.md`. The verified URL will be
posted here only after deployment succeeds (Phase 15). No URL is claimed until then.

**Status:** in active development. The Phase 1 deliverables (architecture, security, and
API-contract documentation) are written; implementation phases are landing per
`PLAN.md` (the lead maintains the phase tracker there). Local/Docker commands below are
verified as of Phase 13; the appointment/voice path is verified locally on 2026-11-09
(real FFmpeg + private whisper.cpp image, no real browser). Hosted-deployment commands
stay marked until Phase 14/15.

---

## Architecture (summary)

```text
Browser ──HTTPS──> Cloudflare Pages (frontend/, static, buildless)
   │
   └──HTTPS JSON API (/api/v1, cookie session + CSRF)──> Render (backend/, FastAPI)
                                                          │
                              ┌───────────────────────────┼──────────────────────┐
                              v                           v                      v (optional,
                     Neon (PostgreSQL)          internal MCP server       OpenCode Console
                     admin/patients/            (7 read-only tools,       inference API,
                     laboratory/medications/    same authz layer)         server-side key)
                     scheduling
                                                          │
                                             optional private speech service
                                             (whisper.cpp Large-v3-Turbo Q8_0, CPU, no public
                                              port; model selectable at build time;
                                              see docs/SPEECH_RECOGNITION.md)
```

Hard rules: the browser and the LLM never touch the database; the MCP server is
internal-only and gets no privileged credentials; acting identity always comes from the
verified server-side session; every patient-data operation goes through one shared
authorization layer. Appointment writes are revalidated under PostgreSQL advisory locks;
the AI can only propose an appointment and a doctor must confirm it. Full detail:
**`docs/ARCHITECTURE.md`**. Permissions: **`docs/SECURITY.md`**. API contract:
**`docs/API.md`**. Voice design/limits: **`docs/SPEECH_RECOGNITION.md`**.
Presentation/defense overview (problem, example questions, agent-vs-REST comparison,
diagrams): **`docs/CONCEPT.md`**. Feature-by-feature guide with diagrams and a demo
script: **`docs/FEATURES_EXPLAINED.md`**. AWS/Cloudflare step-by-step deployment:
**`docs/Instructions.md`**.

---

## Local quickstart

Target: a new engineer running locally in under an hour. Prerequisites:

| Tool | Version | Notes |
|---|---|---|
| Docker + Docker Compose | recent | runs the local PostgreSQL service |
| `uv` | latest | manages the backend's Python environment |
| Python | 3.12 (via `uv`) | pinned for binary-wheel coverage; Docker image `python:3.12-slim` |
| Node | 24.x | only for frontend tooling/tests — the frontend itself is buildless |

Steps *(local commands verified in Phase 13 against the Docker stack)*:

```bash
# 1. Clone
git clone <repository-url> MedicalPlatform
cd MedicalPlatform

# 2. Configure environment (create .env; never commit it)
# A full template is in docs/Instructions.md. Set APP_SECRET_KEY, DATABASE_URL
# (match docker-compose db credentials), and DEMO_* accounts. The LLM
# auto-enables when LLM_API_KEY is set; leave it blank for no AI calls.

# 3. Start the local database (named volume, persists across restarts)
docker compose up -d db

# 4. Install backend dependencies
cd backend
uv sync

# 5. Create the schema
uv run alembic upgrade head

# 6. Load synthetic demo data (idempotent)
uv run python ../scripts/seed_demo_data.py

# 7. Run the API server (default http://localhost:8000)
uv run uvicorn app.main:app --reload

# 8. Open the frontend
# The backend serves the static frontend at http://localhost:8000 (single origin:
# API at /api/v1, health at /health/*). http://localhost:5173 remains pre-allowed
# in the deployment environment for anyone serving frontend/ with a separate
# static server (see docs/Instructions.md for the full environment template).
```

Health check: `curl http://localhost:8000/health/ready` should return 200 once the
database is reachable (`/health/live` is process liveness only).

### Docker (full stack, single origin)

`docker compose up --build` runs the whole demo in containers: FastAPI serves the API
(`/api/v1`), health (`/health/*`), and the static frontend at `http://localhost:8000`
from one origin — no CORS setup needed. The image is built from `backend/Dockerfile`
(python:3.12-slim, `uv sync --frozen --no-dev`, non-root user, no baked `.env`/secrets);
configuration comes from `.env` / `backend/.env` via compose `env_file`.

```bash
docker compose up --build -d            # build + start db and app (app on :8000)
# migrations run automatically on app start (entrypoint: alembic upgrade head)
docker compose run --rm app python /app/scripts/seed_demo_data.py   # synthetic seed
# Add ~30 future demo appointments spread across the next month:
docker compose run --rm app python /app/scripts/seed_demo_data.py --future-appointments 30
# Re-spread them (removes only seed-marked future demo rows):
docker compose run --rm app python /app/scripts/seed_demo_data.py \
  --future-appointments 30 --refresh-future-appointments
docker compose exec app python /app/scripts/cleanup_e2e_staff.py    # remove E2E staff/message artifacts
docker compose logs -f app              # structured app logs (db: docker compose logs -f db)
docker compose ps                       # app becomes "healthy" via /health/ready
bash scripts/e2e_smoke.sh               # end-to-end smoke of the full workflow

# Reset (all data is synthetic): delete the volume, re-migrate, re-seed
docker compose down -v
docker compose up -d --build            # fresh database; migrations run on start
docker compose run --rm app python /app/scripts/seed_demo_data.py

docker compose down                     # stop; data persists in the postgres_data volume

# Optional voice transcription (private whisper.cpp; no published speech port):
# `speech` is the large model; `speech-fast` is the small base-q5_1 model used
# for short explicit-English clips. The default large model downloads ~834 MiB
# and peaks around 1.0-1.4 GiB RSS; the fast service adds a small container.
# On a 2 GB host use the large-v3-turbo-q5_0 fallback and disable speech-fast.
docker compose --profile speech up --build
# compose points the app at http://speech:8080 and http://speech-fast:8080;
# without this profile the voice endpoint returns 503 and manual scheduling
# still works

# Check the real speech-to-text path with a synthetic/demo recording:
cd backend
uv run python ../scripts/check_voice_transcription.py \
  --audio /tmp/voice-sample.wav --language bg --expect "Елена"
```

The **AI Assistant** uses the standard MediCore app shell and topbar, with the
conversation history in its own rail beside the AI card. The workspace fills the
viewport: only the transcript scrolls vertically while the composer stays
anchored as a separate bottom sibling (not `position: fixed`), and each thread's
scroll position is restored when switching back during the session. Conversations
are real server-side **threads** owned by the signed-in user, with pinned/recent
sections, server search, pin/unpin, delete one and clear all. Questions in a
thread reuse a bounded window of prior turns (last 8 messages / 6,000
characters), while each answer still runs through the same tool authorization,
citation checks and audit metadata. Legacy exchanges remain available and were
backfilled into historical threads. Threads are private workflow data (not audit
data) and are never stored in the browser.

AI questions run as durable background jobs, so sending a question no longer
blocks navigation. The composer re-enables immediately; the shared notification
manager (loaded on every authenticated page) polls only while a job is active,
shows a dismissible completion/failure toast, and links back to the correct
thread or patient conversation. Job status is persisted in PostgreSQL; the
answer is written to the existing thread/history before the job is marked
complete. Execution is in-process, so an application restart marks unfinished
jobs failed with an explicit `interrupted` error rather than silently resuming
them. Notification text never contains the question, answer, patient name, MRN,
or clinical content.

The authenticated dashboard is **My Day**, a permission-scoped daily command
center built from one bounded `GET /api/v1/dashboard/my-day` read. It shows the
signed-in doctor's clinic-day schedule (including completed, cancelled and
no-show rows), the next seven days of upcoming visits, caller-private unread
messages and the owner's background AI jobs. Nurse and Admin keep the existing
read-only clinic-wide appointment scope, while messages and AI activity remain
private to the caller. **Prepare Patient Brief** on an upcoming visit reuses the
authorized AI Patient summary flow; there is no second briefing generator.
Structured clinician-approved follow-ups do not exist yet, so that section
returns an explicit unavailable state instead of inventing counts from past
visits, abnormal labs or AI suggestions.
Sessions are server-side. Logging out, session expiry, account deactivation and a
backend restart all end the session; the browser is sent back to sign-in with a
short explanation. `SESSION_INVALIDATE_ON_STARTUP` defaults to `true`.

The **AI Patient** tab is a bounded conversational workspace inside the
patient record: a compact one-row action toolbar whose suggestions collapse
behind **Suggestions** after the first answer, one scrollable conversation with
a collapsible saved-question history, a wide 66rem reading column with fluid
17–19px Markdown/table typography, grouped and labelled source references, and a
compact composer fixed as the final flex sibling. **Expand view** hides the
patient header/tabs and uses the viewport below the sticky topbar with a 68rem
column; **Collapse view** restores the record. The tab scrolls into place below
the sticky topbar; the patient page itself is not forced into a fixed app shell.
Conversation scroll position is preserved across tab switches, and a reader who
scrolls up while waiting is not pulled back to the bottom. Source labels come
only from records the page is already authorized to read; raw UUIDs are not
shown and missing metadata falls back to a neutral record-type label.

The **AI Assistant** and **AI Patient** composers also have a microphone for
accounts with `appointment:write`. Their spoken-language selector defaults to
the selected interface language (English or Bulgarian), which skips Whisper
auto-detection and avoids misdetecting short, accented English as Bulgarian.
**Auto-detect** remains available, as do explicit English/Bulgarian choices.
Short explicit-English recordings use a private fast base-q5_1 service
(measured 1–3 s) while Bulgarian, Auto and longer clips stay on the large model
for accuracy. On AI Patient the transcript is placed in the editable question
box and is not sent until the doctor presses **Send voice message**; editing it
switches the action to **Send as text**. The appointment
scheduler and direct API clients have the same explicit options. Pinned Silero
VAD rejects silence-only recordings and trims long pauses; explicit EN/BG
recordings of at least 8 seconds also receive a short language-specific medical
vocabulary prompt. Denoising is opt-in because the benchmark did not show a
consistent gain. Voice mode replaces the textarea
inside the existing composer with a 32-bar real-RMS recording stage, then opens
a **Voice message ready** preview showing the recording duration and detected
language. The transcript is directly editable in the preview — click it and
change it in place; there is no separate Edit text/Save changes step. An
unchanged transcript sent with **Send voice message** is stored as a voice
message; if you edit it, the action becomes **Send as text** and the message is
stored as text. Nothing enters the typed draft or `/ai/ask` until the doctor
explicitly sends it. Sending adds a
microphone-labelled user bubble with the duration and transcript, then the
normal AI answer; recognized text keeps its spoken language. Audio never
reaches the LLM. The browser voice paths use the authenticated short-lived
`/voice/transcriptions/jobs` workflow and poll status so long auto-language
recordings do not hold an HTTP request open past a proxy deadline. The voice UI
is the reusable `assets/js/voice-input.js` component (with
`assets/css/voice-input.css`), backed by the shared MediaRecorder lifecycle in
`voice-recorder.js`; transcript preview editing and submission remain in
`ai-assistant.js`.

Data persistence: PostgreSQL data lives in the named volume `postgres_data` and survives
`docker compose down`, restarts, and image rebuilds; only `docker compose down -v` (or an
explicit volume removal) deletes it. See `docs/DEPLOYMENT.md` §9 for the full reset /
retention procedure and `docs/TROUBLESHOOTING.md` for failures.

Synthetic demo dataset: the seed loads **45 fictional patients** (neutral
`MRN-XXXX` identifiers; the synthetic origin is recorded database-internally and
is not shown in the product surface) with 2–6 encounters, 6–12 lab results, and 0–5 prescriptions each,
plus a 15-entry fictional medication catalog. The dataset is **Bulgarian-language**:
patient and staff names, clinical notes, encounter summaries, diagnoses, lab test names,
and medication names are natural Bulgarian (Cyrillic UTF-8), while machine identifiers
(MRNs, test/ICD/medication codes, enum values, units) stay ASCII. Lab values carry
deliberate, coherent abnormal patterns (high potassium, anemia, diabetes, high LDL,
elevated liver enzymes, and more) so AI lookups have realistic answers to find.

---

## Demo accounts

Demo credentials are **never committed**. They are seeded from the `DEMO_*` variables in
your local `.env` at seed time (step 6) — you choose the passwords locally. On the
public demo, use the documented demo credentials provided at deployment time, and
remember a shared public account gives no real accountability.

| Account | Env variables | Role | Permissions (see `docs/SECURITY.md` for the full matrix) |
|---|---|---|---|
| Doctor | `DEMO_DOCTOR_EMAIL` / `DEMO_DOCTOR_PASSWORD` | `doctor` | `patient:read`, `patient:write`, `message:read`, `message:write`, `lab:read`, `prescription:read`, `appointment:read`, `appointment:write`, `appointment:manage_availability`, `appointment:export` |
| Nurse | `DEMO_NURSE_EMAIL` / `DEMO_NURSE_PASSWORD` | `nurse` | `patient:read`, `message:read`, `message:write`, `lab:read`, `prescription:read`, `appointment:read` (read-only clinical/appointment access; messaging only) |
| Admin | `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` | `clinical_admin` | **all** permissions, including appointments and analytics |

Note the deliberate asymmetries: the nurse role is **least privilege** — clinical
reads, internal staff messaging, and a read-only clinic appointment/history view,
with **no** appointment writes, availability management, voice scheduling,
history export, staff/audit administration, or admin panel; the Admin role holds
every permission (clinical reads included); nobody can assign roles to themselves.
Three roles exactly — `tech_admin` was removed from the system entirely (owner
decision, 2026-10-26).

---

## Testing

Backend tests need PostgreSQL — start it first. The suite runs against the isolated
`clinical_demo_test` database and skips loudly if Postgres is unreachable:

```bash
docker compose up -d db
cd backend
uv sync
uv run pytest -q
uv run ruff check .
```

Frontend checks need Node 24 but no `npm install` — the frontend is buildless:

```bash
cd frontend
node tests/smoke.mjs
node tests/graphify.test.mjs
node tests/print-record.test.mjs
node tests/markdown.test.mjs
node tests/render-smoke.mjs
```

Repository security scan (stdlib-only Python, safe to run anywhere):

```bash
python3 scripts/security_check.py
```

End-to-end smoke against the running stack (Docker or `uv run`), covering health,
the frontend + security headers/CSP, login/CSRF, clinical reads, the documented
AI-503 path, role boundaries, logout, audit rows, a container-log secret scan,
and persistence across `docker compose restart app`:

```bash
bash scripts/e2e_smoke.sh                # docker steps included
bash scripts/e2e_smoke.sh --no-docker    # against a locally running uvicorn
```

The backend suite covers permission mapping, API auth/roles/validation/pagination,
migrations and seed behavior, appointment availability/slots/conflicts/locks/DST,
voice upload conversion and cleanup with a mocked speech endpoint, AI appointment
proposals (never writes), MCP authorization and bounds, mocked LLM behavior,
escalation attempts, and audit events. The frontend checks cover static hygiene, module
import safety, api.js behaviour against a stubbed fetch, Graphify chart primitives, the
safe Markdown renderer/XSS boundary, and render-path scenarios against a DOM shim. The security scan checks tracked files for committed key material,
forbidden files (`.env`, keys, dumps), `.gitignore` coverage, frontend hygiene
(no external resources, no patient/session web storage — only the theme preference — and no console logging), and database credentials —
it reports `file:line` and pattern names only, never secret values.

CI (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`,
in three jobs: `backend` (ruff + pytest against a `postgres:16` service container, and
the job fails if DB-backed tests were skipped), `frontend` (all Node check scripts:
`smoke.mjs`, `graphify.test.mjs`, `markdown.test.mjs`, `print-record.test.mjs`,
`render-smoke.mjs`),
and `security` (`scripts/security_check.py` plus a dependency audit of `backend/uv.lock`
via `pip-audit`, with advisory severity resolved through the OSV database). The
dependency audit **fails on HIGH/CRITICAL advisories** and warns on MODERATE/LOW; to
accept a specific advisory while a fix is prepared, set the repository variable
`SECURITY_AUDIT_ALLOW` to its comma-separated IDs and track a remediation issue, or set
`SECURITY_AUDIT_MODE=warn` to downgrade the gate temporarily. CI uses only mocks and
synthetic fixtures — no live LLM or external API calls — and references no secrets, so
pull requests from forks receive nothing sensitive.

---

## Repository map

```text
MedicalPlatform/
├── PLAN.md                  execution plan (phases 0–15) and progress log
├── README.md                this file
├── docker-compose.yml       local stack (Postgres + app container)
├── docker-compose.tunnel.yml optional Cloudflare Tunnel overlay
├── frontend/                static HTML/CSS/JS (Cloudflare Pages)
├── backend/                 FastAPI app (auth, authorization, services, MCP, LLM)
│   ├── app/                 application code
│   ├── migrations/          Alembic
│   ├── Dockerfile           single-origin container image (API + static frontend)
│   └── tests/               pytest suite
├── scripts/                 seed_demo_data.py, healthcheck.py, cleanup_e2e_staff.py,
│                            e2e_smoke.sh, docker-entrypoint.sh, security_check.py
├── docs/
│   ├── API.md               frozen API contract (source of truth for endpoints)
│   ├── ARCHITECTURE.md      system design and decision log
│   ├── SECURITY.md          permissions, threats, audit, secrets, non-claims
│   ├── AI_GUARDRAILS.md     patient-data/AI baseline assessment + gap register
│   ├── CONCEPT.md           product and AI concept overview
│   ├── BACKLOG.md           deferred production requirements
│   ├── DEPLOYMENT.md        provider setup, verification, rollback
│   ├── Instructions.md      AWS EC2 + Cloudflare Tunnel step-by-step
│   ├── AWS_DEPLOYMENT_READINESS.md  Phase 0 eligibility gate and readiness report
│   ├── KUBERNETES.md        local Kubernetes workflow
│   ├── AWS_FREE_TIER_DEMO_PLAN.md  one-EC2 Docker/k3s demo plan
│   ├── ICD10_DIAGNOSIS_CODING.md  ICD-10 catalogue, assignment, print, limitations
│   ├── AWS_EKS_IAM_PLAN.md  Plan B: AWS EKS + IAM deployment blueprint
│   ├── TROUBLESHOOTING.md   failures and fixes
│   └── INITIAL_ASSESSMENT.md Phase 0 findings
└── .github/workflows/       CI
```

---

## Known limitations and caveats

- **Synthetic data only; not for clinical use.** Not clinically validated; not a medical
  device (see the disclaimer above).
- **Free-tier hosting, honestly:** Render free web services **sleep** (cold starts of
  roughly 30–60 s after idle); Neon free databases **autosuspend** (slow first query);
  quotas and limits apply; **$0/month is a baseline expectation, not a guarantee**. See
  `docs/DEPLOYMENT.md` §10.
- **AWS EC2 deployment is not provisioned.** The Phase 0 assessment is blocked on
  owner-verified Free plan eligibility and credit balance. No AWS resources have been
  created. See `docs/AWS_DEPLOYMENT_READINESS.md`.
- **AI is optional.** Put `LLM_API_KEY` in `.env` and the provider auto-enables;
  `LLM_ENABLED=false` is the explicit kill switch. The current Go configuration
  uses `https://opencode.ai/inference/go` with `deepseek-v4.1-flash`, which
  requires an active OpenCode Go subscription. The standard
  `https://opencode.ai/inference` endpoint remains available for funded keys or
  free quota, with `gpt-6-luna` as the standard example. The app returns a
  controlled `503` with the reason when the key has no usable model
  (`docs/TROUBLESHOOTING.md` §9).
- **Not production-hardened:** no MFA, SSO, SCIM, backups/PITR, monitoring/on-call, or
  retention/erasure workflows yet. The full honest inventory — covered, deferred, and
  out of scope — is **`docs/BACKLOG.md`**.
- **Structured follow-ups are not implemented.** My Day shows an explicit
  unavailable state because there is no clinician-approved follow-up record
  table; it never infers follow-up obligations from visits, labs or AI output.
- Simplified demo access policy (role-based, not patient-care-relationship-based).
- Single-tenant.

## Reporting issues and license

- **Issues:** use the repository's issue tracker. For security-sensitive reports, do not
  include exploit details or secrets publicly — a private reporting channel/contact is
  being set up (placeholder; see `docs/SECURITY.md` §8). Include the `X-Request-Id` from
  the failing response and follow the redaction list in `docs/TROUBLESHOOTING.md`.
- **License:** placeholder — no license has been chosen yet. Until one is added, no
  usage rights are granted beyond review. The lead will set this before public release.
