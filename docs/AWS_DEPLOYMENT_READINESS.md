# AWS EC2 Deployment Readiness — Phase 0 Eligibility Report

**Status:** **BLOCKED — owner eligibility confirmation required.** No AWS
resources were created, no AWS account was changed, and no deployment was
attempted. This report is the Phase 0 gate for the one-EC2 Docker Compose /
Cloudflare Tunnel plan.

**Date:** 2026-12-04
**Scope:** synthetic demo data only. Not a medical device, not clinically
validated, and not approved for real patient data.

---

## 1. Decision

The repository is technically close to the one-EC2 architecture, but the
deployment cannot be approved from repository evidence alone. The AWS account's
creation date, plan, credit balance, and instance eligibility are unknown. Until
the owner supplies the values in §3 and explicitly approves resource creation:

- do **not** launch EC2, EBS, Elastic IP, S3, ECR, SSM parameters, budgets, or
  any other billable resource;
- do **not** upgrade the account or create a second account;
- do **not** claim a $0 deployment or a public URL.

No `aws` CLI command was run during this assessment. The only changes in this
phase are documentation and the eligibility gate.

---

## 2. The two AWS Free Tier programmes

AWS changed the new-customer model on **2025-07-15**. The account creation date
decides which programme applies; an account cannot choose the other programme.

| | **Legacy Free Tier** (account created before 2025-07-15) | **Credit-based Free plan** (account created on/after 2025-07-15) |
|---|---|---|
| Structure | 12-month offers + always-free + short-term trials | $100 sign-up credits + up to $100 activity credits; selected services; always-free limits still apply |
| Duration | 12 months from activation for the 12-month offers; always-free continues | **6 months or until credits are used, whichever comes first**; the account then closes automatically (AWS retains data for 90 days) |
| EC2 allowance | 750 hours/month of an eligible micro instance (typically `t2.micro`, or `t3.micro` where `t2.micro` is unavailable) for 12 months | Usage consumes credits; eligible instance types/regions must be verified. `c7i-flex.large` is **not** an always-free size |
| EBS | 30 GiB of eligible EBS for 12 months (verify current terms) | Consumes credits; size and type must be costed |
| Public IPv4 | 750 hours/month free for 12 months on EC2 | Public IPv4 is billed hourly and consumes credits |
| Out-of-pocket | Usage beyond the 12-month/always-free limits is pay-as-you-go | Free plan is designed to incur no charges, but it ends when credits run out; paid-only services/upgrades can change this |
| Upgrade risk | — | Free plan auto-upgrades to Paid if the account joins AWS Organizations, Control Tower, Partner Network, a Professional Services/Enterprise agreement, Skill Builder Team, or is designated HIPAA/compliant. Verify before creating anything |

Key consequence for this project:

- **Legacy:** the 750-hour micro instance is about 1 GiB RAM. It can run the
  app + PostgreSQL + cloudflared only if measured to fit; it **cannot** run the
  approved `large-v3-turbo-q8_0` Whisper stack. Running `c7i-flex.large` would
  be pay-as-you-go and violates strict $0.
- **Credit-based:** `c7i-flex.large` may be available on the Free plan, but its
  hourly usage consumes credits. At current public list prices, continuous use
  exhausts the maximum $200 credit in roughly 2.6 months, not 6 months. Strict
  $0 for the full 6-month window requires stopping the instance most of the day
  or using a cheaper configuration without the approved speech model.

Official references:

- <https://aws.amazon.com/free/>
- <https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html>
- <https://aws.amazon.com/free/legacy/free-tier-faqs>
- <https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html>

---

## 3. Owner verification checklist (required before approval)

The owner must read these values from the AWS console/Billing and report them in
the deployment thread. **Do not send passwords, root credentials, payment
details, secret keys, or full account IDs.** Redact account IDs in screenshots.

| Check | Where to look | Value required |
|---|---|---|
| Account creation date | AWS sign-up confirmation / Billing account information | `YYYY-MM-DD`; before or on/after 2025-07-15 |
| Current account plan | Billing and Cost Management → Free Tier / plan page | `Free plan` or `Paid plan` |
| Free plan active? | Billing → Free Tier | Active / expired / not applicable |
| Plan end date | Billing → Free Tier | Date, if shown |
| Credit balance | Billing → Credits | USD remaining |
| Credit expiration | Billing → Credits | Date, if shown |
| Region | Console region selector | e.g. `eu-central-1` |
| `c7i-flex.large` eligible? | EC2 launch wizard / Free Tier page; optionally `aws ec2 describe-instance-types --filters Name=free-tier-eligible,Values=true` | Yes / No / Not verified |
| Current monthly usage | Billing → Free Tier usage / Cost Explorer | USD or service usage |
| Public IPv4 cost accepted? | VPC/EC2 pricing | Yes / No; if no, document IPv6-only plan |
| EBS encryption default | EC2 → Account attributes → EBS encryption | Enabled / disabled / unknown |
| EBS snapshot/S3 backup approved? | Owner decision | Yes / No; snapshots and S3 can consume credits |
| Cloudflare domain | Cloudflare dashboard | Named tunnel domain or quick tunnel only |
| SSM Session Manager available? | EC2/SSM console; instance profile | Yes / No / Not verified |
| Account in AWS Organizations? | AWS Organizations console | Yes / No (auto-upgrade risk) |

Approval must be explicit, for example:

> “Account created 2026-01-10, Free plan active, $180 credits, expires
> 2026-07-10, `c7i-flex.large` eligible in `eu-central-1`, public IPv4 cost
> accepted, EBS/S3 backups approved. I approve creating one EC2 instance and
> the supporting resources for a synthetic-data demo.”

Without that approval, Phases 1–9 remain blocked.

---

## 4. Repository inspection

### 4.1 Services and runtime behaviour

| Service | Build / image | Host ports (default) | Profile | Health / dependency | Persistence |
|---|---|---|---|---|---|
| `db` | `postgres:16-alpine` | **`5432:5432` on all interfaces** | always | `pg_isready`; app waits for `service_healthy` | named volume `postgres_data` on the Docker host (EBS-backed if the host volume is EBS) |
| `app` | `backend/Dockerfile`; non-root `app` UID 10001 | **`8000:8000` on all interfaces** | always | `/health/ready` via `scripts/healthcheck.py`; depends on healthy `db` | stateless; image serves API + static frontend |
| `speech` | `speech/Dockerfile`; non-root `speech` UID 10001 | none; `expose: 8080` only | `speech` | `/health`; 8 CPU / 2 GiB defaults | model baked into image |
| `speech-fast` | `speech/Dockerfile`; `base-q5_1` | none; `expose: 8080` only | `speech` | `/health`; 12 CPU / 1 GiB defaults | model baked into image |
| `cloudflared` | `cloudflare/cloudflared:latest` | none | tunnel overlay | `depends_on: app: service_healthy`; no healthcheck | token from environment |

Startup and data behaviour:

- `scripts/docker-entrypoint.sh` runs `alembic upgrade head` when
  `RUN_MIGRATIONS_ON_START=1` (default), then execs Uvicorn. A failed migration
  prevents the app from starting.
- Synthetic seed is **not** automatic; it is an explicit
  `docker compose run --rm app python /app/scripts/seed_demo_data.py`.
- `docker compose down` keeps `postgres_data`; `docker compose down -v`
  deletes it and must not be routine.
- No `.env` or secret is baked into either image. The app reads
  `.env`/`backend/.env` through Compose `env_file`; the tunnel reads
  `CLOUDFLARE_TUNNEL_TOKEN`.
- The browser talks only to the app origin. MCP stays in-process; Whisper has
  no host port. There is no public database, MCP, or Whisper endpoint in the
  current Compose model.

### 4.2 Findings that block or complicate an AWS launch

1. **Both `app` and `db` publish on `0.0.0.0` by default.** A security group
   alone is not sufficient defence-in-depth. Before launch, set
   `APP_PORT=127.0.0.1:8000` and `POSTGRES_PORT=127.0.0.1:5432`, or add an AWS
   Compose overlay that removes the host `ports` entirely. The tunnel only
   needs `app:8000` on the private Docker network.
2. **`speech` and `speech-fast` CPU defaults are sized for the 16-CPU local
   host**, not a 2-vCPU EC2 instance. `WHISPER_CPUS=8`, `WHISPER_THREADS=8`,
   `WHISPER_FAST_CPUS=12`, and `WHISPER_FAST_THREADS=12` must be reduced to the
   EC2 quota (start at 2/2) and measured. Oversubscription increases latency
   and memory pressure.
3. **The approved speech model is large.** Local measurements: Q8_0 main
   container ~1.0 GiB idle and up to ~2.0 GiB cgroup peak; `base-q5_1` fast
   container ~0.2 GiB. App ~0.09 GiB, PostgreSQL ~0.08 GiB, cloudflared small.
   A 4 GiB host is tight but potentially workable with `speech-fast` disabled
   first; a 2 GiB host cannot run the approved Q8 stack. Do **not** solve this
   with a large swap file or by silently switching to Base.
4. **The previous AWS runbook recommended 2 GB + Base + swap.** That conflicted
   with the repository's approved `large-v3-turbo-q8_0` guidance and the
   requirement not to silently degrade Bulgarian recognition. This report and
   the AWS runbooks now use the 4 GiB candidate and the measured Q8 model; the
   old advice is explicitly marked superseded.
5. **`cloudflared` is unpinned (`:latest`) and has no healthcheck or resource
   limit.** Pin a tested version/digest, add a healthcheck if practical, and set
   a small memory/CPU limit before production use.
6. **Outbound Cloudflare Tunnel traffic needs 7844 TCP/UDP** (plus 443 as
   fallback). The current docs mention only outbound 443. Security groups must
   allow the tunnel path while keeping all inbound web/database/speech ports
   closed.
7. **Public IPv4 is billable.** Cloudflare Tunnel works outbound, but a default
   VPC instance normally receives a public IPv4 for IPv4 egress. At ~$0.005/hour
   (~$3.65/month) this must be explicitly accepted; otherwise document an
   IPv6-only egress design and verify Docker Hub/ECR/OpenCode reachability.
8. **EBS encryption and backups are not declared in Compose.** Enable EBS
   encryption (account default or per-volume), and define encrypted `pg_dump`
   + retention + restore. Do not assume the root/container filesystem is a
   backup. Do not create S3 buckets or snapshots without owner approval.
9. **The repository has uncommitted work.** `git status` shows modified
   session-invalidation, voice/docs, and frontend files. Phase 0 preserved all
   of it; no reset/checkout was performed. A deployment commit must include or
   intentionally exclude this work before building images.
10. **`app`, `db` and `cloudflared` have no explicit CPU/memory limits.** Add
    conservative limits after measuring the 4 GiB stack so one container cannot
    take down the host; do not set limits below the measured working set.
11. **Documentation drift (fixed in this phase):** `README.md` and several docs
    referred to a root `Instructions.md`; the actual file is
    `docs/Instructions.md`. The AWS plan and step-by-step guide also contained
    the outdated 2 GB/Base/swap advice. The links and speech guidance are
    corrected; keep them aligned when editing deployment docs.

### 4.3 What is already ready

- Single-origin FastAPI image serving the buildless frontend; no separate
  frontend origin or CORS dependency required in the AWS design.
- Non-root app and speech containers.
- PostgreSQL healthcheck and app readiness gating.
- Explicit migrations-on-start and explicit synthetic seed.
- Private speech services with no host ports.
- Internal MCP; no public transport.
- Optional LLM with `NullProvider` → `503 dependency_unavailable`; the rest of
  the app works without a key.
- Server-side sessions, CSRF, RBAC, audit logging, body/rate limits, and log
  redaction already implemented and covered by tests.
- `docker-compose.tunnel.yml` already provides the outbound Cloudflare Tunnel
  overlay.

---

## 5. Proposed architecture (only after eligibility approval)

```mermaid
flowchart LR
    B["Browser<br/>HTTPS"] --> CF["Cloudflare edge"]
    CF --> TUN["cloudflared<br/>outbound-only tunnel"]
    TUN --> APP["app<br/>FastAPI + static frontend<br/>private Docker network"]
    subgraph EC2["One EC2 instance — Ubuntu 24.04 LTS"]
        APP
        DB[("PostgreSQL 16<br/>named EBS-backed volume")]
        SP["speech<br/>large-v3-turbo-q8_0<br/>no host port"]
        APP --> DB
        APP --> SP
    end
    APP --> LLM["OpenCode inference<br/>external HTTPS; optional"]
    ADMIN["SSM Session Manager<br/>no public SSH"] --> EC2
```

- **One** `c7i-flex.large` candidate: 2 vCPU, 4 GiB, Ubuntu 24.04 LTS,
  `eu-central-1`, 30 GiB gp3 (encrypted), Docker Compose.
- No RDS, EKS/k3s, NAT Gateway, ALB, ElastiCache, or Redis.
- No inbound 80/443, 22, 5432, or 8080. Admin via SSM Session Manager; if SSM
  cannot be used, a documented owner-IP-restricted alternative, never
  unrestricted SSH.
- Cloudflare named tunnel → `http://app:8000`; only outbound 7844 TCP/UDP and
  443.
- `speech-fast` is optional and is the first service to disable if the 4 GiB
  host is unstable. `VOICE_MAX_CONCURRENT_INFERENCES=1` remains.
- Do **not** add a second large multilingual model for a Bulgarian fast route:
  the 2026-12-04 50-phrase benchmark measured a reduced-context Q8 profile and
  rejected it for critical-fact/number regressions (see
  `docs/SPEECH_RECOGNITION.md`).
- The app never receives AWS administrative credentials. The optional
  `LLM_API_KEY` is server-side only (SSM/Secrets Manager, injected at runtime).

---

## 6. Expected resource consumption and cost estimate

Local container baseline (2026-12-04, 16-CPU development host; memory only,
not a 2-vCPU latency claim):

| Container | Observed memory |
|---|---:|
| `app` | ~89 MiB |
| `db` | ~80 MiB |
| `speech` (Q8_0) | ~1.04 GiB idle; cgroup peak ~1.83–1.99 GiB |
| `speech-fast` (Base Q5_1) | ~206 MiB |
| `cloudflared` | not measured; expect a small tens-of-MiB footprint |

The four application/speech containers therefore need roughly **2.2–2.3 GiB**
at peak before the OS, Docker daemon, page cache and tunnel. A 4 GiB host has
headroom but is tight; a 2 GiB host cannot run the approved Q8 stack. These are
not EC2 latency measurements.

These are **public list-price estimates**, not account quotes. Verify in the
AWS console and the owner's Billing page before provisioning.

Assumptions: `eu-central-1`, Linux on-demand, 730 hours/month, 30 GiB gp3,
one public IPv4, under 100 GB/month egress, no snapshots/S3 unless approved,
no AWS support plan, LLM billed separately by OpenCode.

| Item | Assumption | Monthly estimate |
|---|---|---:|
| EC2 `c7i-flex.large` | 2 vCPU / 4 GiB, $0.0968/hour (public list, unverified) | **~$70.66** |
| EBS gp3 | 30 GiB × ~$0.0952/GiB-month | **~$2.86** |
| Public IPv4 | $0.005/hour × 730 | **~$3.65** |
| Data transfer | <100 GB/month assumed | **$0** (overage billed) |
| Cloudflare Tunnel | Free plan | **$0** |
| Domain | Existing Cloudflare domain; otherwise ~$10/year | **$0–$0.84/month** |
| EBS snapshots (optional) | 30 GiB × ~$0.05/GiB-month per snapshot | **~$1.50/snapshot/month** |
| OpenCode LLM | Separate OpenCode subscription/free quota; optional | **$0 on AWS** |
| **Baseline continuous** | EC2 + EBS + IPv4, no snapshots | **~$77.17/month** |

Credit burn:

- $100 sign-up credit: **~1.3 months** of continuous `c7i-flex.large`.
- $200 maximum credit (sign-up + all activities): **~2.6 months**.
- To make $200 last the full 6-month Free plan window, the average total must
  be ≤ ~$33.33/month. With EBS persisting, that is roughly **9–10 hours/day**
  of EC2 runtime, or a cheaper instance/speech-disabled configuration. Stopping
  the instance is a normal demo-shutdown step; EBS and any retained public IPv4
  can still consume credits.
- A legacy `t3.micro` 750-hour allowance is free for 12 months but provides
  ~1 GiB RAM; it cannot run the approved Q8 Whisper stack. Running
  `c7i-flex.large` on a legacy account is pay-as-you-go.

**Budgets are alerts, not hard spending caps.** They do not stop charges. The
Free plan's “no charges” property applies only while the account remains on the
Free plan and within credits; an upgrade, paid-only service, or usage outside
the plan can bill the payment method.

---

## 7. Phase 1–9 execution gates (after approval)

1. **Owner evidence + explicit approval** for the checklist in §3.
2. Create a budget/alerts, the least-privilege instance role, and the
   encrypted EC2/EBS resources. Do not create NAT/ALB/RDS/EKS.
3. Install Docker/Compose, verify SSM Agent, and build images **serially** on
   the instance (app first, then speech) to avoid memory exhaustion.
4. Start PostgreSQL, then the app; verify migrations; run the synthetic seed
   explicitly.
5. Configure `.env` with `APP_ENV=production`, the exact HTTPS origin, loopback
   or removed host ports, 2/2 speech threads, and `VOICE_MAX_CONCURRENT_INFERENCES=1`.
6. Benchmark the full stack on the 4 GiB instance. If unstable: disable
   `speech-fast`, then reduce concurrency/resources, then disable self-hosted
   speech. Do not add a large swap file or silently downgrade the Bulgarian
   model.
7. Start the named Cloudflare Tunnel; verify the public hostname and SSE.
8. Run backend/frontend tests, security scan, Docker E2E, login/RBAC/clinical
   flows, Bulgarian/English speech, restart persistence, and a backup restore.
9. Record the public URL only after all checks pass. Export data and document
   teardown before the Free plan expires.

---

## 8. Strict-free fallback (if ineligible)

If the account is legacy-expired, not on the Free plan, has insufficient
credits, or cannot use the candidate instance:

- do **not** create EC2 or any paid AWS resource;
- keep the existing Cloudflare Pages + Render Free + Neon Free architecture in
  `docs/DEPLOYMENT.md`;
- verify current provider quotas/limits before use;
- disable self-hosted Whisper if no suitable free persistent compute exists;
- keep the LLM optional and document that OpenCode may require a separate
  subscription/free quota;
- do not claim permanent uptime or production reliability.

---

## 9. Phase 0 verification record

- `git status --short` preserved the existing uncommitted session, voice and
  documentation work; no reset/checkout was performed.
- `docker compose config --services` → `db`, `app`.
- `docker compose --profile speech config --services` → `db`, `speech`,
  `speech-fast`, `app`.
- `docker ps` confirms the local app and DB publish `0.0.0.0:8000` /
  `0.0.0.0:5432` by default, while `speech` and `speech-fast` publish no host
  port. This is the basis for the loopback/overlay requirement above.
- `APP_PORT=127.0.0.1:8000 POSTGRES_PORT=127.0.0.1:5432 docker compose config`
  resolves both host bindings to `host_ip: 127.0.0.1`.
- With the tunnel overlay and a dummy token, `docker compose ... config
  --services` resolves `db`, `app`, `cloudflared`; the tunnel has no published
  port.
- Local memory figures are from `docker stats` and the speech container's
  cgroup `memory.peak`; they are not an EC2 benchmark.
- `python3 scripts/security_check.py` → **PASS — 0 findings, 0 warnings**.
- `git diff --check` → clean.
- No `aws` CLI command was run; no AWS resource was created, modified or
  deleted.

## 10. Phase 0 conclusion

**BLOCKED on owner-provided eligibility evidence.** The repository is
technically close, but the strict-$0 constraint cannot be demonstrated without
the account creation date, plan, credits, instance eligibility, and explicit
approval. No AWS resources were created. The next action is the checklist in
§3; Phases 1–9 must not start until it is complete.
