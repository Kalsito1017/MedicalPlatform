# Deployment

**Scope:** step-by-step deployment of the frontend (Cloudflare Pages), backend (Render free web service), database (Neon free PostgreSQL), and the optional LLM (OpenCode Console), plus verification, rollback, and reset procedures.
**Status:** living document, updated as phases land. Written at Phase 1 — this is the *procedure*, prepared ahead of Phase 14–15. **All `[ ]` items are unchecked because deployment has not happened yet.** URLs, project names, and account specifics are filled in at deployment time; nothing here is invented.

Legend: `[ ]` = not yet done/verified.

---

## 0. Providers at a glance

| Layer | Provider | Free-tier caveats |
|---|---|---|
| Frontend | Cloudflare Pages (static, HTTPS) | plan limits exist; free forever not guaranteed |
| Backend | Render free web service | sleeps after inactivity (cold starts ~30–60 s), monthly limits |
| Database | Neon free PostgreSQL | autosuspends after inactivity (first-query latency), limited backups on free tier |
| LLM (optional) | OpenCode inference API | standard endpoint needs account credit or available free quota; `/go` needs an active Go subscription; budget cap recommended |

Expected cost: **$0/month baseline** (free tiers) + optional LLM pay-per-use **with a
spend cap set in the OpenCode Console**. $0 is not guaranteed forever; see §9.

> **Plan B (not implemented): AWS EC2 / EKS.** If AWS hosting is required, read
> the Phase 0 eligibility report **`docs/AWS_DEPLOYMENT_READINESS.md`** first.
> No AWS resource may be created until the owner confirms the account plan,
> credits and instance eligibility. For the one-EC2 Docker Compose path, see
> **`docs/AWS_FREE_TIER_DEMO_PLAN.md`** and **`docs/Instructions.md`**; EKS is
> documented in **`docs/AWS_EKS_IAM_PLAN.md`** and is not a free-tier path.

---

## 1. Prerequisites

- [ ] Accounts created: Cloudflare, Render, Neon, (optional) OpenCode Console.
- [ ] Repository pushed to a Git host that Cloudflare Pages and Render can pull from.
- [ ] All secrets generated fresh for the hosted environment (never reuse local dev values).
- [ ] Repository + git history reviewed: no secrets, no real patient data.

## 2. Database — Neon

1. [ ] Create a Neon project (choose a region close to the Render service).
2. [ ] Create the **least-privilege application role** (no superuser, no CREATEDB, rights
   limited to the app schemas/tables) and its database.
3. [ ] Optionally create a separate `migrator` role for migrations when elevated rights
   are needed (matches `MIGRATION_DATABASE_URL` in the deployment template in
   `docs/Instructions.md`).
4. [ ] Copy the connection string; it must use TLS (`sslmode=require` — Neon enforces TLS
   by default). It becomes `DATABASE_URL` in Render (SQLAlchemy async form:
   `postgresql+asyncpg://…`).
5. [ ] Run migrations: `cd backend && uv run alembic upgrade head` *(verified locally
   against Docker Postgres (Phase 13); unverified against Neon until Phase 14)*
   pointed at the hosted database.
6. [ ] Load the synthetic seed: `cd backend && uv run python ../scripts/seed_demo_data.py`
   *(verified locally (Phase 13); unverified against Neon until Phase 14)* with the
   `DEMO_*` env vars set (see §5). Seed data is fictional and labelled
   `provenance: 'synthetic'` in the database only — the label is never serialized
   into clinical payloads or shown in the UI.
7. [ ] Verify: seeded demo accounts can log in and synthetic patients are listed.

## 3. Backend — Render (free web service)

1. [ ] Create a Web Service from the repository. Root directory: `backend/`.
2. [ ] Environment: Python 3.12 (project is pinned to 3.12 via `uv`).
3. [ ] Build command (expected — confirm against `backend/pyproject.toml` when it lands):
   `uv sync` *(unverified until Phase 14)*.
4. [ ] Start command (expected): `uv run uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   *(unverified until Phase 14)*.
5. [ ] Set all environment variables from §5 in the Render dashboard (secret values are
   generated, never copied from this document).
6. [ ] Health check path: **`/health/ready`** (checks the database; the optional LLM does
   **not** gate readiness). `/health/live` exists for process liveness.
7. [ ] Deploy and confirm `/health/ready` returns 200 from the public URL.
8. [ ] Confirm the LLM key (if set) exists only here — not in the frontend, not in the repo.

## 4. Frontend — Cloudflare Pages

1. [ ] Create a Pages project connected to the repository. Output directory: `frontend/`
   (buildless — no build step; if a build command is required by the UI, use `echo ok`).
2. [ ] **Same-origin API proxy (required for first-party session cookies).** Create
   `frontend/_redirects` at deploy time with the real backend domain:

   ```text
   /api/*  https://<backend-onrender-domain>/api/:splat  200
   ```

   The browser then talks to one origin, so `cap_session` (`SameSite=Lax`) flows
   first-party, CSRF double-submit works as designed, and `connect-src 'self'`
   in the CSP stays valid. The frontend needs **no code change**: its default
   `API_BASE_URL` is the same-origin `/api/v1`. (Fallback if proxying is
   unavailable: cross-origin API + `SameSite=None; Secure` cookies + the backend
   origin added to `connect-src` and `ALLOWED_ORIGINS` — weaker, use only if the
   proxy is impossible.)
3. [ ] **Edge security headers.** `frontend/_headers` (already in the repo) mirrors
   the backend's security headers and CSP for pages served by Pages. If the inline
   `window.__APP_CONFIG__` bootstrap block ever changes, regenerate the
   `script-src` hash (the backend computes it at startup; keep them identical).
   `scripts/security_check.py` section 6/6 fails the build if they drift.
4. [ ] Deploy and confirm the site loads over HTTPS with no mixed-content requests.
5. [ ] Custom domain: only if one is already owned and its cost is accepted; otherwise
   use the free `*.pages.dev` subdomain. Record the final URL here at deployment time:
   **Public URL: `<to be filled in Phase 15 — do not invent>`**.

## 4a. Public website completeness (metadata, robots, sitemap, legal pages)

- **Canonical origin.** Set `PUBLIC_ORIGIN` to the verified public HTTPS origin
  (for example the final Pages or custom domain). The backend generates
  `/robots.txt` and `/sitemap.xml` from this value, so no production domain is
  hard-coded in the repository. A path/query/fragment is rejected at startup.
- **Pages hosting.** If the frontend is served by Cloudflare Pages, proxy
  `/robots.txt` and `/sitemap.xml` to the backend (alongside `/api/*`) or
  generate static copies with the same canonical origin. The sitemap must
  contain only `/`, `/privacy.html`, and `/terms.html`.
- **Noindex.** Authenticated clinical pages and `/404.html` carry
  `noindex, nofollow` metadata and `X-Robots-Tag` headers. The robots.txt
  whitelist does not enumerate private routes. robots.txt is **not** an access
  control; server-side authentication and authorization remain mandatory.
- **Legal pages.** `privacy.html` and `terms.html` are public templates with
  clearly marked placeholders for the legal entity, address, contacts, legal
  bases, retention, transfers, and governing law. Qualified legal counsel must
  review and complete them before real patient data is used. Do not invent a
  company, address, registration number, or certification.
- **Cookies and measurement.** The current app uses only strictly necessary
  authentication/CSRF cookies plus the local theme preference. No analytics,
  advertising, session-recording, or third-party tracking is installed, so no
  cookie banner is shown. If optional tracking is added, implement consent,
  withdrawal, and a privacy-policy update first. If aggregate product usage is
  later required, the smallest acceptable option is a first-party aggregate
  counter with no cookies, no user identifiers, no patient/clinical data, no
  URLs containing sensitive values, short retention, and a consent gate where
  required; do not add a third-party tracker or session recorder.
- **Contact information.** The repository has no verified support, privacy, or
  business contact. The former placeholder `support@example.com` link has been
  removed. Supply a real, verified contact before publishing; do not invent one.
- **Open Graph.** The 1200x630 image is local at
  `frontend/assets/images/og-medicore.png`; public pages use root-relative
  canonical/OG URLs until the deployment origin is configured. For reliable
  social previews, set absolute `og:url`/`og:image` values from the canonical
  origin at deploy time.

## 5. Environment variables

Set in the Render dashboard (backend) unless noted. **Examples are placeholders — never
real values.**

| Name | Purpose | Where set | Example placeholder |
|---|---|---|---|
| `APP_ENV` | runtime mode (`development` / `test` / `production`) | Render | `production` |
| `APP_SECRET_KEY` | signing/secret material (32+ random bytes) | Render | `change-me-32-byte-random-string` |
| `PUBLIC_ORIGIN` | origin the browser loads the app from | Render | `https://<frontend-pages-domain>` |
| `API_BASE_URL` | backend base URL used by the frontend | Cloudflare Pages (and local `.env`) | `https://<backend-onrender-domain>` |
| `DATABASE_URL` | least-privilege app DB connection (TLS) | Render | `postgresql+asyncpg://app:change-me@host/db` |
| `MIGRATION_DATABASE_URL` | migration-only connection (elevated role) | local / CI, Render if migrated there | `postgresql+asyncpg://migrator:change-me@host/db` |
| `SESSION_COOKIE_NAME` | session cookie name | Render | `cap_session` |
| `SESSION_TTL_HOURS` | session lifetime | Render | `8` |
| `SESSION_INVALIDATE_ON_STARTUP` | revoke all active sessions before accepting traffic after a restart (default `true`) | Render | `true` |
| `LLM_ENABLED` | optional kill switch; omit/`true` auto-enables when a key is present, `false` force-disables | Render | *(unset)* or `false` |
| `LLM_API_BASE_URL` | OpenCode inference base URL (standard or Go) | Render | `https://opencode.ai/inference/go` |
| `LLM_API_KEY` | service-account key ("Models: Request" only); present key auto-enables AI | Render (secret) | `oc_sk_replace_me` |
| `LLM_MODEL` | default model | Render | `deepseek-v4.1-flash` (Go) / `gpt-6-luna` (standard) |
| `LLM_CORRECTION_MODEL` | fast non-reasoning model for the “Did you mean?” transcription check; blank falls back to `LLM_MODEL` | Render | `gpt-6-luna` |
| `LLM_MAX_TOOL_CALLS` | patient-scoped tool-call bound per question | Render | `4` |
| `LLM_MAX_TOOL_CALLS_GENERAL` | general-lookup tool-call bound per question (clamped 1–20) | Render | `10` |
| `LLM_REQUEST_TIMEOUT_SECONDS` | LLM request timeout | Render | `45` |
| `AI_JOB_MAX_CONCURRENT` | bounded in-process background AI jobs (1–4); status is durable, execution is not | Render (optional) | `2` |
| `CLINIC_TIMEZONE` | IANA clinic timezone for working hours/display | Render | `Europe/Sofia` |
| `WHISPER_BASE_URL` | private large-model speech origin; empty disables voice | Render (optional) | `http://speech:8080` locally; private URL in a hosted setup |
| `WHISPER_FAST_BASE_URL` | optional private base-q5_1 origin for short explicit-English clips; empty disables the fast path | Render (optional) | `http://speech-fast:8080` locally |
| `WHISPER_FAST_MODEL_NAME` | model label used in API responses/log timing for the fast path | app (optional) | `base-q5_1` |
| `WHISPER_FAST_CPUS` / `WHISPER_FAST_THREADS` | fast container CPU quota and whisper worker threads; match the host (12 measured on 16 logical CPUs) | speech-fast (optional) | `12` / `12` on this host; `8` / `8` on 8 vCPU |
| `VOICE_FAST_MAX_DURATION_SECONDS` | maximum English recording length that uses the fast model; longer clips use large | app (optional) | `15` |
| `WHISPER_MODEL` / `WHISPER_MODEL_NAME` | build-time model and matching API label; values must match | speech build / app (optional) | `large-v3-turbo-q8_0` (or `large-v3-turbo-q5_0` on 2 GB) |
| `WHISPER_THREADS` | whisper worker threads; match the vCPU quota | speech (optional) | `8` on 8+ vCPU; `2`-`4` on a 2 vCPU fallback |
| `WHISPER_NATIVE` | compile CPU kernels for the build host (`ON`) or portable baseline (`OFF`) | speech build (optional) | `ON` self-hosted; `OFF` for heterogeneous image moves |
| `VOICE_MAX_CONCURRENT_INFERENCES` | process-wide inference slots; excess requests get `429` | app (optional) | `1` |
| `VOICE_JOB_TTL_SECONDS` | in-memory completed-job transcript lifetime | app (optional) | `600` |
| `WHISPER_AUTH_MODE` | `none` / `bearer` / `gcp_iam` | Render (optional) | `none` on a private network |
| `WHISPER_BEARER_TOKEN` | bearer token when that mode is used (secret) | Render (optional secret) | `replace-me` |
| `WHISPER_AUDIENCE` | Cloud Run ID-token audience when `gcp_iam` is used | Render (optional) | `https://<speech-service-url>` |
| `VOICE_MAX_UPLOAD_BYTES` | exact-route voice upload allowance (64 KiB–8 MiB) | Render (optional) | `4194304` |
| `VOICE_MAX_DURATION_SECONDS` | maximum recording duration | Render (optional) | `60` |
| `MESSAGE_ATTACHMENT_MAX_BYTES` | one staff-message attachment (64 KiB–8 MiB) | Render (optional) | `5242880` |
| `ALLOWED_ORIGINS` | CORS allowlist (single frontend origin) | Render | `https://<frontend-pages-domain>` |
| `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` | seeds the Admin demo account (`clinical_admin`, all permissions) | seed-time env only | `admin@example.com` / `<64-character secret>` |
| `DEMO_DOCTOR_EMAIL` / `DEMO_DOCTOR_PASSWORD` | seeds the doctor demo account | seed-time env only | `doctor@example.com` / `doctor123` |
| `DEMO_NURSE_EMAIL` / `DEMO_NURSE_PASSWORD` | seeds the nurse demo account | seed-time env only | `nurse@example.com` / `nurse123` |

Rules: never commit populated secret values; generate strong `APP_SECRET_KEY`, Admin
demo password and DB passwords per environment. The shared Doctor/Nurse demo accounts
use easy demo-only passwords by default (override via `DEMO_*` at seed time if needed);
never reuse them with real data. `DEMO_*` values are set only when running the seed.
If `DEMO_ADMIN_PASSWORD` contains `$`, single-quote the value in `.env` so Compose
does not expand it.

### Optional speech service

Voice transcription is optional. If `WHISPER_BASE_URL` is unset, the endpoint
returns `503 dependency_unavailable` and the manual calendar/transcript path
works normally.

Local Docker:

```bash
docker compose --profile speech up --build
# compose points the app at http://speech:8080 and the fast English path at
# http://speech-fast:8080 by default; override in the repo-root .env only when
# using other private speech origins.
```

Both `speech` and `speech-fast` have **no published host port**; they are
reachable only on the compose network. The fast service uses the small base-q5_1
model for short explicit-English recordings and routes Bulgarian, Auto-detect,
and longer clips to the large service. It adds roughly 0.2–0.5 GiB of
private-memory use; on a 2 GB host run only the large service and set
`WHISPER_FAST_BASE_URL` to an empty value. Without the speech profile the app still starts and the voice
endpoint fails closed with `503`; manual scheduling remains available. The image
builds whisper.cpp v1.9.5 (checksum-pinned) and bakes the model selected by
`WHISPER_MODEL` (default `large-v3-turbo-q8_0`; about 834 MiB on disk, measured
peak container RSS ~1.0-1.4 GiB). The first build downloads the model and
compiles the CPU engine, so it is slow. Compose defaults to 8 threads and
`WHISPER_NATIVE=ON` on a dedicated self-hosted build host (AVX2/AVX512 where
available); use `WHISPER_NATIVE=OFF` for an image moved between heterogeneous
hosts. On a 2 GB host use the lower-memory
`WHISPER_MODEL=large-v3-turbo-q5_0` fallback and set both model env vars. Full
`large-v3` needs roughly 8 GB of RAM and is not the default.

The backend image installs FFmpeg/FFprobe at runtime; no host FFmpeg is needed
inside Docker. This makes the image larger — verify the host's image-size and
build-time limits before relying on voice in a hosted environment. The global
request body limit remains 1 MiB; only the exact
`POST /api/v1/voice/transcriptions` and `POST /api/v1/voice/transcriptions/jobs`
routes receive the configured voice allowance, hard-clamped to 8 MiB.

Browser voice recordings use the authenticated job workflow: `202` + private
temp job, bounded inference capacity, authenticated polling and best-effort
cancel. The in-memory job store is valid for the current single app replica;
multi-replica deployments need a shared store/queue and a shared capacity
guard. Completed job data expires from memory after `VOICE_JOB_TTL_SECONDS`
(default 600); audio is deleted as soon as the worker finishes.

Hosted speech: the code supports `WHISPER_AUTH_MODE=bearer` and
`gcp_iam` (metadata ID token). Cloud Run deployment is **documented, not
verified**; the current deployment target is Render + Cloudflare + Neon.
Cross-cloud IAM (Render calling a private Cloud Run service) is a known blocker.
Do not claim voice transcription works in a hosted environment until the speech
service, IAM, and a real browser recording are verified end-to-end.

## 6. CORS, HTTPS, cookies, and the internal MCP boundary

- [ ] `ALLOWED_ORIGINS` contains **exactly one** origin: the deployed frontend
  (e.g. `https://<frontend-pages-domain>`). No wildcards, no extra localhosts in prod.
- [ ] HTTPS everywhere: Cloudflare Pages and Render both terminate TLS; all requests are
  HTTPS so the `Secure` cookie attribute is satisfied and there are no mixed-content
  warnings.
- [ ] Edge headers live: `curl -I https://<frontend>` shows the same
  `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`,
  `Referrer-Policy`, `Permissions-Policy` and HSTS as the backend serves
  (compare with `curl -I https://<backend>/`).
- [ ] Cookies: `cap_session` is `HttpOnly; Secure; SameSite=Lax; Path=/`; CSRF
  double-submit applies to all non-GET requests (`X-CSRF-Token` header).
- [ ] **MCP is internal-only.** There is no public MCP route or transport. It runs inside
  the backend process and is unreachable from the internet. Verify by attempting to
  reach any MCP-looking path from outside — expect 404.
- [ ] LLM is **optional**: the app must pass smoke tests with no key or
  `LLM_ENABLED=false`. If enabled, set a **budget cap** in the OpenCode Console on
  the service-account key (restricted to "Models: Request"). Use
  `https://opencode.ai/inference` with a funded/free-quota model, or
  `https://opencode.ai/inference/go` with an active Go subscription; otherwise the
  API returns `503 dependency_unavailable` with an actionable reason.

## 7. Verification checklist (mirrors PLAN.md Phase 15 smoke test)

Run against the **public deployed URL**, not localhost:

- [ ] 1. Homepage opens over HTTPS.
- [ ] 2. Login works with a documented synthetic demo account.
- [ ] 3. Correct role and permitted navigation are displayed.
- [ ] 4. Patient search finds a seeded synthetic patient.
- [ ] 5. Patient detail page opens.
- [ ] 6. Synthetic labs and prescriptions are readable.
- [ ] 6a. Patient lab trends load for an authorized patient; empty/error states remain usable, and another patient's trend URL still returns the concealed `404 not_found` response.
- [ ] 7. AI summary works if configured; otherwise the graceful unavailable/demo state shows.
- [ ] 8. An unauthorized API operation is rejected by the backend (403/404), not just hidden.
- [ ] 9. Admin panel is denied for a non-admin (403 at the API).
- [ ] 10. Admin panel role management and Role permissions toggles work for an authorized admin (changes confirm, persist, apply on the next request and write audit events).
- [ ] 11. After logout, protected pages and API calls stop working (401).
- [ ] 12. Reload: data still available (persistence across app restart).
- [ ] 13. Network inspection: no DB credential, LLM key, or privileged secret in any response or asset.
- [ ] 14. Logs and audit events show the key operations (login, denials, record reads, role changes, appointment mutations).
- [ ] 15. No visible synthetic-data / non-clinical-use notice exists by design (2026-10-30 de-marking); confirm the product surface stays clean and disclosure remains documentation-only.
- [ ] 16. Appointments: Doctor sees only their own calendar; Admin and policy-enabled Nurse select a doctor and can schedule; Nurse without `appointment:write` (disabled in Admin → Role permissions) is read-only and receives `403` on appointment writes; availability/export remain restricted.
- [ ] 17. Manual create/reschedule/cancel works; a deliberately overlapping booking returns `409`; an out-of-hours booking returns `400`.
- [ ] 18. Voice (only if `WHISPER_BASE_URL` is configured): a real browser can record, stop releases the microphone, the transcript is editable, the AI proposal creates nothing, and explicit confirmation creates exactly one appointment. Confirm the audio/transcript is absent from logs and the database.
- [ ] 19. The edge preserves `Permissions-Policy: microphone=(self)`; otherwise browser recording is blocked even though the API works.

Additional checks:

- [ ] `/health/ready` returns 200; `/health/live` returns 200.
- [ ] CORS: a request from any other origin is rejected.
- [ ] Database persistence verified across an app redeploy/restart.
- [ ] Cold-start and autosuspend behavior observed and recorded (durations).
- [ ] Incognito browser and narrow mobile viewport tested.
- [ ] Browser console and server logs free of errors and secrets.

## 8. Rollback procedure

Frontend (Cloudflare Pages): [ ] roll back to a previous deployment from the Pages
dashboard, or redeploy the last known-good commit.

Backend (Render): [ ] redeploy the previous commit (Render keeps prior images/releases —
use the dashboard rollback if available, otherwise `git revert` + redeploy).

Database: rollbacks are **not** automatic. Alembic supports `uv run alembic downgrade
<revision>`, but downgrades are only safe for reversible migrations and are tested only
locally. If a migration is destructive: restore from backup (see §10 limits) or rebuild
from migrations + synthetic seed. Because all data is synthetic, **rebuild is an
acceptable recovery path**: reset and reseed.

## 9. Database reset / demo-data refresh

**Retention:** the demo database (schema + synthetic seed + audit history) lives
for the lifetime of the database instance; there is no automated retention or
deletion job (backlog — `docs/BACKLOG.md`). Audit events are cleared along with
the data on every reset — expected for a demo. Because every record is synthetic,
a full reset is always safe and is also the recovery path.

**Local Docker stack (verified):**

```bash
docker compose down -v                      # stop stack AND delete the postgres_data volume
docker compose up -d --build                # fresh database; migrations run on app start
docker compose run --rm app python /app/scripts/seed_demo_data.py   # synthetic seed
# verify: login with a DEMO_* account and list patients
```

**Hosted database (Neon) / local `uv` workflow:**

1. [ ] Drop and recreate the app schemas (or recreate the Neon database/branch).
2. [ ] `cd backend && uv run alembic upgrade head`
3. [ ] `cd backend && uv run python ../scripts/seed_demo_data.py` with `DEMO_*` set.
4. [ ] Verify login + patient list.

The seed is idempotent (keyed by natural keys; running it twice creates no
duplicates). The demo cohort is 45 synthetic patients (2–6 encounters, 6–12 lab
results, 0–5 prescriptions each) plus a 15-entry fictional medication catalog, with
deliberate coherent abnormal lab patterns for AI lookups. The dataset is
Bulgarian-language (names, clinical notes, diagnoses, lab and medication display
names in Cyrillic UTF-8; machine identifiers stay ASCII). Resetting clears audit
history along with the data — expected for a demo.

## 9a. Database backup and restore (appointment history and all records)

PostgreSQL is the source of truth. A `.txt` file, CSV export or a printed
appointment summary is **not** a database backup. Appointment history survives
application restarts and non-destructive migrations because it remains in
`scheduling.appointment` and `scheduling.appointment_event`. Internal-message
attachment bytes live in `admin.message_attachment`, so the same encrypted
database dump backs up messages and their attachments together.

**Local/self-managed PostgreSQL — encrypted backup and restore script**

`scripts/backup_database.py` implements the local baseline. Prerequisites on the
operator host: PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`, matching
or newer than the server major version), `gpg`, and Python via the backend `uv`
environment. Set `PG_BIN` if the PostgreSQL binaries are not on `PATH`.

```bash
cd backend

# 1. Encrypted backup outside the git repository (default output: ~/medicore-backups).
#    Symmetric mode uses a 0600 passphrase file stored separately from backups;
#    asymmetric mode uses a GPG public-key recipient instead:
uv run python ../scripts/backup_database.py backup \
  --output-dir ~/medicore-backups \
  --passphrase-file ~/.config/medicore/backup-passphrase
# or: --recipient <gpg-key-id-or-fingerprint>

# 2. Restore ONLY into a freshly created, empty database.
#    The target URL must be explicit (--database-url or RESTORE_DATABASE_URL); it
#    never falls back to DATABASE_URL.
createdb clinical_demo_restore
uv run python ../scripts/backup_database.py restore \
  --backup ~/medicore-backups/clinical_demo-<timestamp>.dump.gpg \
  --database-url postgresql+asyncpg://app:change-me@localhost:5432/clinical_demo_restore \
  --passphrase-file ~/.config/medicore/backup-passphrase

# 3. Verify the restored data before pointing the app at it.
DATABASE_URL=postgresql+asyncpg://app:change-me@localhost:5432/clinical_demo_restore \
  uv run alembic current
# Then start/point the app at the restored DB and check GET /health/ready, sign-in,
# patient list, appointment history, messages/attachments and audit/system logs.
```

Safety behavior and operational rules:

- Output directories are refused if they resolve inside the git repository; the
  script creates the directory as `0700` and writes each encrypted file as `0600`
  through an atomic `.partial` staging file. `.gitignore` also blocks
  `*.dump.gpg`, `*.dump.age` and `backups/`.
- The plaintext dump exists only in a private temporary directory and is deleted
  after encryption/restore. Encryption defaults to GPG symmetric AES-256 (PBKDF2
  S2K SHA-512) or GPG public-key encryption with `--recipient`. Keep the
  passphrase/private key separate from the backup and never commit either.
- Credentials are converted from the URL into libpq `PG*` environment variables
  for the client tools, so passwords do not appear in process arguments or
  output. Backups are refused unless the selected encryption method and its
  passphrase-file permissions (`0600`) are valid.
- Restore refuses any target that already has user tables and refuses to infer
  the target from `DATABASE_URL`. It decrypts into a private temporary file,
  restores with `pg_restore --no-owner --no-acl --exit-on-error
  --single-transaction`, and then verifies the restored table count and
  Alembic version. Recreate the target DB to retry a failed restore.
- Retain backups according to the environment's policy; do not leave old dumps
  or keys in the repository, CI logs, chat, or shared temp directories. Use a
  managed KMS/secret store and off-host encrypted storage in any hosted setup.
- The demo's synthetic data may be rebuilt from migrations + seed, but that is
  **not** a retention policy for real records. Real patient-data backup,
  retention, deletion, jurisdiction-specific legal/privacy review, and
  restoration SLAs remain required before real use (`docs/BACKLOG.md`).
- Supplementary exports (CSV now; individual PDF summary is deferred) are
  generated from the authorized persisted query, respect filters/role scope,
  exclude notes/clinical content, and are not substitutes for backups.

**Verified local restore proof (2026-12-26, synthetic data only).** Using a
local PostgreSQL 16.2 instance and the seeded synthetic dataset (45 patients,
437 encounters, 1,431 lab results, 104 prescriptions, 3 appointments, 38
tables, Alembic `d5e6f7a8b9c0`), the backup command produced an encrypted
234,972-byte `clinical_demo-*.dump.gpg` (non-plaintext OpenPGP header, SHA-256
`f7ff8b4be324de7e8f7689e5b0abd43ca4e611140f3398a1325c790dffbbeea3`). Restoring
into a separate freshly created empty database succeeded with 38 tables and
Alembic `d5e6f7a8b9c0`; the table list and every row count across all 38 tables
matched the source DB, and a second restore attempt into the now non-empty
target was refused. Artifacts and the test passphrase lived only under `/tmp`
and were not committed. This proves the local encrypted backup/restore path;
it is **not** a hosted backup, scheduled off-host copy or PITR drill.

**Hosted backup / PITR (deferred — STOP before configuration).** Enabling
provider PITR, scheduled off-host backups, retention, encryption-key management
or alerting requires a paid provider tier/account decision and owned credentials.
Hosted backup configuration is intentionally not implemented in this change
(tracked as B10 in `docs/BACKLOG.md`).

## 10. Known free-tier risks and cost

| Risk | Impact | Mitigation |
|---|---|---|
| Render free tier sleeps | First request after idle takes ~30–60 s (looks like downtime) | Documented in README/TROUBLESHOOTING; health-check pings reduce surprise but are not a fix |
| Neon free tier autosuspends | First query after idle is slow | Same; connection retry logic in backend |
| Quotas/limits (requests, hours, bandwidth, storage) | Service throttling or stoppage at month end | Keep demo traffic light; monitor provider dashboards |
| LLM spend | Pay-per-use charges if enabled | Console budget cap; `LLM_ENABLED` kill switch; rate limit on the AI endpoint |
| Free-tier terms change | Features/pricing shift under the project | Provider knowledge isolated in env vars + this doc; see `docs/BACKLOG.md` B15 (IaC) |
| No PITR on free DB tier | Point-in-time recovery unavailable | Accept for synthetic demo; rebuild-from-seed is the recovery path; B10 tracks real backups |

Cost summary: **$0/month baseline** (all free tiers) + optional LLM pay-per-use bounded
by a budget cap. This is an expectation, not a guarantee.

## 11. Post-deployment record (fill in at Phase 15)

- Public URL: `<pending — do not invent>`
- Deployment commit: `<pending>`
- Services status (frontend / API / DB / MCP internal / LLM): `<pending>`
- Smoke test results: `<pending>`
- Observed cold-start / autosuspend timings: `<pending>`
