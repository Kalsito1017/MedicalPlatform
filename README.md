<h1 align="center">
  <img src="./frontend/assets/images/favicon.svg" alt="MediCore icon" width="32">&nbsp;
  MediCore: a permission-aware clinical AI workspace
</h1>

<p align="center">
  🩺 A buildless clinical workspace for synthetic patient records, appointments and guarded AI assistance.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/runtime-Docker-2496ED?style=for-the-badge&logo=docker" alt="Docker">
  &nbsp;
  <img src="https://img.shields.io/badge/backend-FastAPI-009688?style=for-the-badge&logo=fastapi" alt="FastAPI">
  &nbsp;
  <img src="https://img.shields.io/badge/database-PostgreSQL-4169E1?style=for-the-badge&logo=postgresql" alt="PostgreSQL">
  &nbsp;
  <img src="https://img.shields.io/badge/frontend-Vanilla%20JS-F7DF1E?style=for-the-badge&logo=javascript" alt="Vanilla JavaScript">
  &nbsp;
  <img src="https://img.shields.io/badge/license-MIT-3DA639?style=for-the-badge" alt="MIT license">
</p>

<p align="center">
  <a href="https://github.com/Kalsito1017/MedicalPlatform/actions/workflows/ci.yml"><img src="https://github.com/Kalsito1017/MedicalPlatform/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
</p>

<p align="center">
  <img src="./frontend/assets/images/og-medicore.png" alt="MediCore Clinical Platform: clinical intelligence, human care" width="720">
</p>

> [!WARNING]
> **Synthetic demo data only. Not clinically validated and not a medical device.** MediCore is not for real patient data or clinical decisions. AI output is never a diagnosis, treatment recommendation, or validated clinical advice. Real patient use requires separate security, privacy, legal, clinical, and regulatory review.

## Why MediCore?

Clinical AI is easy to demo and hard to make trustworthy.

Most prototypes focus on the model and leave authorization as a UI concern. MediCore starts from the other direction: the browser, the LLM, and the MCP tools never receive more access than the signed-in staff member already has. Every patient-data read passes through one server-side authorization layer, every sensitive action is audited, and the AI can only propose an appointment — a doctor must confirm it.

The result is a realistic clinical workspace where permissions, auditability and honest empty states matter as much as the answer text.

## What it is

**MediCore** is a browser-based clinical AI demo built from:

- **Backend:** FastAPI, SQLAlchemy, PostgreSQL, Alembic, server-side sessions and CSRF.
- **Frontend:** buildless HTML/CSS/JavaScript — no framework, bundler, CDN or npm runtime.
- **AI:** an in-process MCP server with seven narrow, read-only tools and an optional server-side LLM provider.
- **Voice:** an optional private whisper.cpp service with no public port.
- **Operations:** Docker Compose, health checks, audit events, role-gated analytics and live system logs.

The product surface includes a permission-scoped **My Day** dashboard, patient records, appointments, internal staff messages, AI Assistant and AI Patient workflows, analytics, system logs and staff administration.

## Features

- ✅ **My Day:** one bounded dashboard request with today's schedule, upcoming visits, recent completions, unread messages, AI activity and explicit follow-up requirements.
- ✅ **Role-aware authorization:** Doctor, Nurse and Admin permissions enforced server-side; the UI is never the control.
- ✅ **Clinical records:** synthetic patients, encounters, diagnoses with ICD-10 coding, labs, prescriptions and printable records.
- ✅ **Appointments:** a full-width month/week/day/year/upcoming calendar, availability, conflict-safe writes under PostgreSQL advisory locks, history and CSV export.
- ✅ **Voice scheduling:** an on-demand, focus-trapped modal with optional private whisper.cpp transcription, guarded discard and explicit doctor review before a transcript reaches the AI.
- ✅ **AI Patient and AI Assistant:** a reading-first assistant workspace with a ChatGPT-style time-grouped conversation rail, concise server-generated titles, manual rename, collapsed-rail/expanded reading view, patient-labelled record citations, guarded tool calls, source references and XSS-safe Markdown.
- ✅ **Background AI jobs:** durable PostgreSQL status rows, animated global completion toasts, a persistent topbar notification center and page-reload recovery.
- ✅ **Internal messaging:** caller-private inbox/sent views, unread counts and bounded attachments.
- ✅ **Lab review inbox:** abnormal lab worklist with acknowledge, assign, linked follow-up creation and Doctor/Admin final sign-off; Nurse triage is Admin-configurable.
- ✅ **Patient timeline:** unified chronological view across encounters, labs, prescriptions, follow-ups, appointments and read-only clinical notes.
- ✅ **Waiting room:** clinic-wide all-doctors check-in flow for Nurse/Admin, with arrived/in-room states and Doctor/Admin/Nurse actions governed by `appointment:write`.
- ✅ **Admin operations:** staff/role management, clinic role-permission policy, active sessions, audit history, analytics and live system logs.
- ✅ **EN/BG localization:** interface strings plus the synthetic clinical vocabulary (test names, medications, directions, encounter summaries and diagnoses), responsive layouts and three theme modes.
- ✅ **Guardrails:** server-side sessions, CSRF, body limits, rate limits, audit redaction and no patient data in web storage.
- ✅ **Verification:** backend tests, buildless frontend checks, render-path scenarios, Docker E2E and a repository security scan.

## What it does not do

MediCore will not claim a clinical or security property it does not have:

- ❌ **No real patient data.** The dataset is synthetic; the product is not clinically validated and is not a medical device.
- ❌ **No diagnosis or treatment advice.** AI output is informational only and can be incomplete or wrong.
- ❌ **No MFA, SSO, SCIM, backups/PITR, monitoring/on-call or retention/erasure workflows yet.** See `docs/BACKLOG.md`.
- ❌ **No patient-care-relationship authorization.** Access is role-based, not relationship-based.
- ❌ **No inferred follow-up tasks.** Follow-ups are only explicit clinician-recorded requirements; they are never inferred from visits, labs or AI, and no automatic appointment linkage is stored beyond the follow-up status.
- ❌ **No audio/transcript persistence in the AI or audit path.** Audio and transcripts are not sent to the LLM and are not written to audit logs.
- ❌ **No stable public demo URL is claimed.** Any current demo runs behind a temporary tunnel; do not bookmark the hostname.

<p align="center">
  <img src="./docs/screenshots/my-day.png" alt="MediCore My Day dashboard showing schedule, KPIs, upcoming visits and AI activity" width="900">
</p>

<p align="center"><sub>My Day — permission-scoped schedule, unread messages, AI activity and follow-up availability (synthetic data).</sub></p>

<p align="center">
  <img src="./docs/screenshots/appointments-calendar-1570x853.png" alt="MediCore Appointments full-width month calendar with a secondary Voice Scheduling action" width="900">
</p>

<p align="center"><sub>Appointments — the calendar keeps the full workspace; voice scheduling opens only when requested (synthetic data).</sub></p>

<p align="center">
  <img src="./docs/screenshots/appointments-voice-modal-1570x853.png" alt="MediCore Voice Scheduling modal over the appointment calendar" width="900">
</p>

<p align="center"><sub>Voice Scheduling — guarded modal with explicit transcription, proposal review and creation confirmation (synthetic data).</sub></p>

## Get started

### Docker

```bash
git clone https://github.com/Kalsito1017/MedicalPlatform.git
cd MedicalPlatform

# Create local configuration. Never commit the populated .env.
cp .env.example .env
# Set APP_SECRET_KEY, POSTGRES_PASSWORD and DEMO_* values in .env.

docker compose up --build -d
docker compose run --rm app python /app/scripts/seed_demo_data.py
```

Open **http://localhost:8000**.

Migrations run automatically on app start. The seed is idempotent and loads 45 fictional patients, their clinical history, appointments, 20 follow-ups and the seven demo staff accounts (Admin, three Doctors, three Nurses). On an existing seeded deployment the data migration `f5a6b7c8d9e0` adds the two extra Doctors, two extra Nurses and 20 synthetic follow-ups; set the new `DEMO_DOCTOR2_*` / `DEMO_DOCTOR3_*` / `DEMO_NURSE2_*` / `DEMO_NURSE3_*` values before upgrading.

```bash
docker compose ps
docker compose logs -f app
curl -fsS http://localhost:8000/health/ready
```

Optional private speech:

```bash
docker compose --profile speech up --build
# No speech port is published; only the compose network can reach it.
```

Without the speech profile the voice endpoint returns `503 dependency_unavailable`; manual scheduling still works.

### Native development

```bash
docker compose up -d db
# Native development reads backend/.env (Docker reads the repo-root .env).
cp .env.example backend/.env
cd backend
uv sync
uv run alembic upgrade head
uv run python ../scripts/seed_demo_data.py
uv run uvicorn app.main:app --reload
```

The backend serves the static frontend at `http://localhost:8000` from the same origin as `/api/v1`.

## Demo accounts

Credentials are never committed. They are seeded from the `DEMO_*` variables in your local `.env` at seed time.

| Account | Environment variables | Role | Scope |
|---|---|---|---|
| Doctor | `DEMO_DOCTOR_EMAIL` / `DEMO_DOCTOR_PASSWORD` | `doctor` | Clinical reads/writes, own calendar, messaging, AI |
| Doctor 2 | `DEMO_DOCTOR2_EMAIL` / `DEMO_DOCTOR2_PASSWORD` | `doctor` | Clinical reads/writes, own calendar, messaging, AI |
| Doctor 3 | `DEMO_DOCTOR3_EMAIL` / `DEMO_DOCTOR3_PASSWORD` | `doctor` | Clinical reads/writes, own calendar, messaging, AI |
| Nurse | `DEMO_NURSE_EMAIL` / `DEMO_NURSE_PASSWORD` | `nurse` | Clinical reads, clinic scheduling and follow-ups (Admin-configurable), staff messaging; no patient creation or availability/export administration |
| Nurse 2 | `DEMO_NURSE2_EMAIL` / `DEMO_NURSE2_PASSWORD` | `nurse` | Clinical reads, clinic scheduling and follow-ups (Admin-configurable), staff messaging; no patient creation or availability/export administration |
| Nurse 3 | `DEMO_NURSE3_EMAIL` / `DEMO_NURSE3_PASSWORD` | `nurse` | Clinical reads, clinic scheduling and follow-ups (Admin-configurable), staff messaging; no patient creation or availability/export administration |
| Admin | `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` | `clinical_admin` | All permissions, including staff, audit, logs and analytics |

Nobody can assign roles to themselves. The full matrix is in `docs/SECURITY.md`.

## Architecture

```text
Browser (same origin)
   │  HTTPS + server-side session cookie + CSRF
   ▼
FastAPI app (/api/v1, static frontend, health)
   ├── PostgreSQL ── synthetic clinical data, sessions, audit, AI job status
   ├── in-process MCP server ── 7 narrow read-only tools
   │        └── optional LLM provider (server-side key only)
   └── optional private whisper.cpp service (no public port)
```

Hard rules:

- The browser talks only to the authenticated app API.
- The LLM never touches the database and receives no provider key in the browser.
- MCP tools run in-process and re-check authorization on every call.
- Acting identity always comes from the verified server-side session.
- Appointment writes are revalidated under PostgreSQL advisory locks.
- The AI can propose an appointment, but a doctor must confirm it.

Full detail: `docs/ARCHITECTURE.md`.

## Using MediCore

1. Sign in with one of the seeded demo accounts.
2. Open **My Day** for today's schedule, upcoming visits, unread messages and AI activity.
3. Search for a patient and review demographics, summary, labs, prescriptions, encounters, diagnoses and the printable record.
4. Open **AI Patient** for a patient-scoped question or the existing summary workflow.
5. Open **AI Assistant** for a general lookup or a server-side conversation thread.
6. Use **Appointments** for the full calendar, availability, history and optional voice-assisted scheduling in the guarded modal.
7. Admins can manage staff, review audit history, open analytics and follow live system logs.

## Security and limits

- Session and CSRF handling are server-side; authorization is deny-by-default.
- Patient content is not stored in web storage; only the theme preference is local.
- AI answers are rendered as sanitized Markdown and carry source/citation metadata.
- Patient data, prompts, answers, transcripts and audio are excluded from audit/log payloads.
- Voice transcripts require explicit doctor confirmation before `POST /ai/ask`.
- The private speech container has no published host port.
- The repository security scan checks tracked files for secrets, forbidden files, frontend hygiene and database credentials.
- This is a synthetic-data demo, not a production clinical system.

Read `docs/SECURITY.md`, `docs/AI_GUARDRAILS.md`, `docs/ARCHITECTURE.md` and `docs/BACKLOG.md` before deploying or extending the access model.

## Documentation

| Document | What it covers |
|---|---|
| [`PLAN.md`](PLAN.md) | Phase tracker and dated implementation log |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System design, trust boundaries and decision log |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Permission matrix, sessions, audit, secrets and non-claims |
| [`docs/API.md`](docs/API.md) | Frozen API contract and endpoint reference |
| [`docs/CONCEPT.md`](docs/CONCEPT.md) | Product concept, example questions and agent-vs-REST comparison |
| [`docs/BRAND_TEMPLATE.md`](docs/BRAND_TEMPLATE.md) | Canonical brand template text, lockup and live placements |
| [`docs/FEATURES_EXPLAINED.md`](docs/FEATURES_EXPLAINED.md) | Feature-by-feature guide with a demo script |
| [`docs/AI_GUARDRAILS.md`](docs/AI_GUARDRAILS.md) | Patient-data/AI guardrail assessment and gap register |
| [`docs/SPEECH_RECOGNITION.md`](docs/SPEECH_RECOGNITION.md) | Voice design, model choices, benchmarks and limits |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Deployment, verification, rollback and reset procedures |
| [`docs/Instructions.md`](docs/Instructions.md) | AWS EC2 + Cloudflare Tunnel step-by-step path |
| [`docs/KUBERNETES.md`](docs/KUBERNETES.md) | Local production-shaped Kubernetes workflow |
| [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) | Failure modes and safe diagnostics |
| [`frontend/DESIGN.md`](frontend/DESIGN.md) | UI patterns, accessibility, responsive and My Day design notes |
| [`AGENTS.md`](AGENTS.md) | Repository rules for coding agents and contributors |

## Development

### Backend

```bash
docker compose up -d db
cd backend
uv sync
uv run ruff check .
uv run pytest -q
```

The suite targets the isolated `clinical_demo_test` database and skips loudly if PostgreSQL is unreachable.

### Frontend

The frontend is buildless — no `npm install` is required for the application or its tests.

```bash
node frontend/tests/smoke.mjs
node frontend/tests/graphify.test.mjs
node frontend/tests/print-record.test.mjs
node frontend/tests/i18n.test.mjs
node frontend/tests/markdown.test.mjs
node frontend/tests/render-smoke.mjs
node frontend/tests/voice-input.test.mjs
```

### Security and end-to-end checks

```bash
python3 scripts/security_check.py
bash scripts/e2e_smoke.sh
```

CI (`.github/workflows/ci.yml`) runs four jobs: backend, frontend, speech Dockerfile/model smoke, and security/dependency audit. Pull requests use synthetic fixtures and mocks only; no live patient data or LLM calls are involved.

## Repository map

```text
MedicalPlatform/
├── frontend/                 buildless HTML/CSS/JS + render tests
├── backend/                  FastAPI app, services, migrations and pytest suite
├── speech/                   private whisper.cpp image and server
├── scripts/                  seed, healthcheck, E2E, security scan, entrypoint
├── docs/                     architecture, API, security, deployment and guides
├── docker-compose.yml        local PostgreSQL + single-origin app
├── docker-compose.tunnel.yml optional Cloudflare Tunnel overlay
├── PLAN.md                   phase tracker and dated progress log
└── .github/workflows/ci.yml  CI
```

## Contributing

Read [`AGENTS.md`](AGENTS.md) before changing anything. The important boundaries are non-negotiable:

- Synthetic data only; never add real patient data or commit `.env` files.
- Keep authorization server-side; UI hiding is not authorization.
- Keep the browser away from the database, speech service, MCP server and LLM provider.
- Reuse the existing voice recorder/transcription/job components instead of duplicating them.
- Never weaken, skip or delete tests just to make a change pass.

Run the narrowest checks first, then the relevant full suite. CI is the final automated gate.

## License

MIT — see [`LICENSE`](LICENSE).

MediCore is an independent demo project. It is not affiliated with or endorsed by Microsoft, OpenCode, Cloudflare, AWS or any clinical provider. All patient data in the repository is synthetic.
