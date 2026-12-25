# MediCore — Agent Instructions

## Before changing code

1. Load and apply the `engineering-trust-loop` skill.
2. Read the relevant source, tests, and docs before editing:
   - `README.md`
   - `docs/ARCHITECTURE.md`
   - `docs/API.md`
   - `docs/SECURITY.md`
   - `docs/SPEECH_RECOGNITION.md`
   - `frontend/DESIGN.md`
3. Check `git status` first. This repository may contain uncommitted work; preserve it.
4. Never use real patient data. The demo is synthetic only. Never add real credentials or commit `.env` files.

## Architecture boundaries

- `frontend/` is buildless vanilla JS/CSS. Do not add a framework, bundler, CDN dependency, or npm runtime unless the task explicitly requires it.
- `backend/app/api/` owns HTTP/auth/permission boundaries; `backend/app/services/` owns domain work; `backend/app/models/` owns persistence.
- The browser talks only to the authenticated app API. It must never call whisper.cpp, the LLM provider, MCP, or infrastructure services directly.
- The private speech container has no public port. Reuse the existing `/voice/transcriptions` or `/voice/transcriptions/jobs` contract; do not add another speech provider.
- Keep authorization server-side. UI hiding is not authorization.
- Voice capture, final-chunk handling, cleanup, and transcription polling belong in the reusable `voice-recorder.js`, `voice-input.js`, and `voice-job.js`. Do not duplicate MediaRecorder logic in pages.
- Voice transcripts require an explicit doctor confirmation before `POST /ai/ask`; never send audio to the LLM or auto-send a transcript.
- Preserve the API error envelope, CSRF, body-size limits, rate limits, audit metadata redaction, and no-audio/no-transcript logging rules.

## Verification

Run the narrowest checks first, then the relevant full suite.

Backend:

```bash
cd backend
uv run ruff check .
uv run pytest -q
```

Frontend:

```bash
node frontend/tests/smoke.mjs
node frontend/tests/graphify.test.mjs
node frontend/tests/print-record.test.mjs
node frontend/tests/i18n.test.mjs
node frontend/tests/markdown.test.mjs
node --test frontend/tests/render/*.test.mjs
node frontend/tests/voice-input.test.mjs
```

Security:

```bash
python3 scripts/security_check.py
```

Runtime, when Docker is available:

```bash
docker compose build app
docker compose --profile speech build speech
docker compose up -d --wait app
curl -fsS http://localhost:8000/health/ready
```

The speech service is private: never publish its port. For voice changes, also exercise the real authenticated job flow with synthetic audio and inspect a browser screenshot/DOM state when possible. A fake microphone is not a physical-microphone test.

## Reporting

- Do not claim a test, build, browser flow, deployment, or proof passed unless it was actually executed and observed.
- Report exact commands/results and any skipped checks.
- State residual risks, including manual browser/permission checks and synthetic-data-only accuracy limits.
- Do not weaken, skip, or delete tests merely to make a change pass.
