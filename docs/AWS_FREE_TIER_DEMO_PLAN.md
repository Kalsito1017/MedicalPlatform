# AWS Free-Tier Demo — One EC2, Docker Compose, and optional k3s

> **Status: plan only, not implemented.** Synthetic demo data only. Not a
> medical device, not clinically validated, and not approved for real patient
> data. See `docs/AWS_EKS_IAM_PLAN.md` for the full EKS/IAM fallback.
>
> **Phase 0 gate (2026-12-04):** do not create AWS resources until the owner
> verifies account creation date, Free plan/credits, instance eligibility, and
> explicitly approves provisioning. See
> `docs/AWS_DEPLOYMENT_READINESS.md`. The 2 GB/Base/swap advice in older
> revisions was superseded by the approved multilingual Q8_0 guidance below.
>
> **Deployment scope:** one EC2 + Docker Compose only. EKS, k3s, Kubernetes,
> RDS, NAT Gateway, ALB, ElastiCache and Redis are **out of scope** for this
> strict-$0 deployment.

## 1. Short answer

For a **$100–$200 AWS Free Tier demo**, the best fit is:

```text
One EC2 instance
  └── Docker Compose
       ├── cloudflared (Cloudflare Tunnel, HTTPS)
       ├── app (FastAPI + static frontend)
       ├── PostgreSQL
       └── speech (whisper.cpp, optional)
```

No Kubernetes layer is added. Do **not** install k3s or EKS for this
deployment: it adds memory/operational cost without serving the strict-$0 goal.
The EKS control plane alone is roughly **$0.10/hour (~$73/month)** before nodes,
storage, NAT, or load balancers. EKS remains a separately approved future plan,
not part of this deployment.

## 2. What the Free Tier actually gives you

There are two different programmes. Accounts created **before 2025-07-15**
keep the legacy 12-month Free Tier (for example 750 hours/month of an eligible
micro instance and 30 GiB EBS, then pay-as-you-go). Accounts created **on/after
2025-07-15** get the credit-based Free plan below. Verify which one applies
before choosing an instance; see `docs/AWS_DEPLOYMENT_READINESS.md` §2.

AWS’s current new-customer offer (for accounts created on/after 2025-07-15):

- **$100 in credits at sign-up**.
- **Up to $100 more** by completing five activities in the Explore AWS widget
  (EC2, RDS, Lambda, Bedrock, AWS Budgets; **$20 each**).
- **6 months** or until credits are exhausted, whichever comes first.
- The Free plan has **no charges** but is limited to selected services; the
  account closes after 6 months/credits, and AWS retains data for 90 days.
- Always-free monthly limits still apply to some services.

Check the current offer before starting:

- <https://aws.amazon.com/free/>
- <https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html>
- <https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans-activities.html>

**Important:** the Free plan is limited to a subset of AWS services. EKS may not
be available on the Free plan; verify in the console before designing around it.
If EKS is unavailable, use k3s on EC2 or upgrade to the Paid plan.

## 3. Option comparison

| Option | Monthly-ish cost | Kubernetes? | Best for |
|---|---:|---|---|
| **Docker Compose on one EC2** | ~$15–$25 | No | Cheapest, simplest demo |
| **k3s on the same EC2** | ~$15–$25 | Yes (lightweight) | Kubernetes bonus without EKS cost |
| **EKS + one small node** | ~$85–$95 | Yes (managed) | Only if EKS itself is required |
| **EKS + NAT + ALB** | ~$130+ | Yes | Not appropriate for this budget |

Approximate costs to verify against current pricing:

- `t4g.small` (2 vCPU burstable, 2 GB) ~$12–$15/month.
- `t3.small` (2 vCPU burstable, 2 GB) ~$15–$18/month.
- **`c7i-flex.large` candidate (2 vCPU, 4 GB) ~$0.0968/hour (~$70.66/month
  at 730 hours)** — public list price, unverified for your account/region.
  This is the smallest candidate that can hold the approved Q8_0 Whisper stack
  with headroom; it is **not** an always-free size. At $200 credits, continuous
  use lasts roughly 2.6 months, not the full 6-month plan.
- `m7i-flex.large` (2 vCPU, 8 GB) ~$65–$75/month — comfortable for whisper.cpp,
  but consumes credits much faster.
- 30 GB gp3 EBS ~$2.40/month.
- Public IPv4 ~$3.65/month (check current AWS pricing).
- ECR storage a few cents/GB-month; CloudWatch small.
- EKS control plane ~$73/month; one node ~$12–$18; EBS ~$2.40.
- NAT gateway ~$33/month + data; ALB ~$16/month + LCU. Avoid both for the demo.

With $200 credits and a `t4g.small`, the infrastructure cost is roughly
**$15–$25/month**, so the 6-month Free plan window is the limiting factor, not
the credit balance. With the 4 GB `c7i-flex.large` candidate plus EBS and a
public IPv4, continuous use is roughly **$77/month**; $200 lasts about
**2.6 months**. To cover the full 6-month window at strict $0, plan on roughly
9–10 hours/day of EC2 runtime or a cheaper speech-disabled configuration.
With EKS, the control plane alone consumes the credit in roughly 1.5–2.5
months.

## 4. Recommended architecture

```mermaid
flowchart LR
    U["Browser"] --> CF["Cloudflare edge<br/>HTTPS"]
    CF --> TUN["cloudflared<br/>outbound-only tunnel"]
    TUN --> EC2["One EC2 instance<br/>c7i-flex.large candidate<br/>2 vCPU / 4 GB"]
    subgraph EC2["Docker Compose"]
        APP["app container<br/>FastAPI + frontend"]
        DB[("PostgreSQL<br/>EBS-backed volume")]
        SPEECH["speech container<br/>whisper.cpp, optional"]
        APP --> DB
        APP --> SPEECH
    end
    TUN --> APP
    ECR["Amazon ECR<br/>or GHCR"] --> APP
    SSM["SSM Session Manager<br/>no public SSH"] --> EC2
    S3["S3 backup bucket<br/>optional"] --> DB
```

### Why one EC2 is enough

- The app is a **single-origin FastAPI image** serving both `/api/v1` and the
  static frontend.
- PostgreSQL is synthetic and small; a Docker volume on EBS is sufficient for a
  demo. RDS adds cost and networking without improving the demo story.
- whisper.cpp is CPU-only and optional. The approved model is
  `large-v3-turbo-q8_0`; it needs a 4 GiB-class host and about 2 GiB peak
  container RSS. A 2 GiB host cannot run it safely. Do not silently switch to
  Base or Q5_0; use the README's measured model guidance and disable voice if
  the host cannot meet it.
- **Cloudflare Tunnel** provides public HTTPS through an outbound-only
  connection, so the EC2 needs **no inbound 80/443 ports**, no public load
  balancer, and no ACM/Route 53 setup. Caddy is an optional alternative if you
  prefer a direct domain-to-EC2 setup.

### Sizing guidance

| Instance | RAM | Fit |
|---|---:|---|
| `t4g.micro` / `t3.micro` | 1 GB | App + Postgres only; no approved whisper; build may OOM |
| `t4g.small` / `t3.small` | 2 GB | App + Postgres + cloudflared, or a small speech model; **not** the approved Q8_0 stack |
| **`c7i-flex.large`** | 4 GB | Candidate for app + Postgres + cloudflared + Q8_0 speech; tight, must be measured |
| `m7i-flex.large` | 8 GB | Comfortable app + Postgres + speech; costs credits faster |

Do **not** add a large swap file to pretend a 2 GB host meets the 4 GB
requirement. If the 4 GB candidate is unstable, disable `speech-fast` first,
keep one inference, then disable self-hosted speech; do not silently downgrade
the Bulgarian model. The `speech-fast` container is optional and is the first
service to remove on a constrained host.

## 5. Runbook — Docker Compose on one EC2

### 5.1 Account and guardrails

1. Use the **existing** AWS account. Do not create a second account to obtain
   more credits. Verify its plan/credits with the Phase 0 checklist; do not
   upgrade to Paid.
2. Set a **$10 / $50 / $100 AWS Budget** with email alerts. This is also one of
   the $20 credit activities. A budget is an alert, not a hard spending cap;
   it does not stop charges.
3. Pick one region and stay there.
4. Enable MFA on the root account; do not create root access keys.
5. Create an EC2 instance role (no static keys) with:
   - `AmazonSSMManagedInstanceCore` (Session Manager);
   - `AmazonEC2ContainerRegistryReadOnly` if pulling from ECR;
   - optional S3 backup policy scoped to one bucket/prefix;
   - optional CloudWatch agent policy.
6. Security group:
   - **no inbound 80/443** — Cloudflare Tunnel is outbound-only;
   - `22` only from your IP, or **no SSH** and use SSM Session Manager;
   - **never** expose `5432` or `8080` publicly;
   - outbound `443` must be allowed for Cloudflare, ECR, and the optional LLM;
   - outbound **7844 TCP and UDP** must be allowed for the Cloudflare Tunnel
     connector (443 is the fallback). Do not create a NAT Gateway.
7. Store the optional `LLM_API_KEY` in SSM Parameter Store (`SecureString`) or
   Secrets Manager. Never put it in user-data, the AMI, the Docker image, Git,
   the static frontend, or a committed `.env`. The instance role reads only that
   one parameter/secret; see §5.3.1.

### 5.2 Launch

1. After the eligibility gate, launch the smallest approved instance that
   passes the memory test (`c7i-flex.large` candidate: 2 vCPU / 4 GB).
2. Attach the instance role and a 30 GB gp3 volume.
3. Add cloud-init/user-data to install Docker, the Compose plugin, and Git.
4. Connect with **SSM Session Manager**, not a public SSH key.
5. Clone the repository or pull the images from ECR/GHCR.
6. Start the stack with the Cloudflare Tunnel overlay (see §5.5).

### 5.3 Configure

Create `/opt/medicore/.env` with mode `600` (or load the same values from SSM
Parameter Store):

```dotenv
APP_ENV=production
APP_PORT=127.0.0.1:8000
POSTGRES_PORT=127.0.0.1:5432
PUBLIC_ORIGIN=https://demo.example.com
API_BASE_URL=https://demo.example.com
ALLOWED_ORIGINS=https://demo.example.com
APP_SECRET_KEY=<generated>
POSTGRES_USER=app
POSTGRES_PASSWORD=<generated>
POSTGRES_DB=clinical_demo
SESSION_COOKIE_NAME=cap_session
CSRF_COOKIE_NAME=csrf_token
CLINIC_TIMEZONE=Europe/Sofia
LLM_API_BASE_URL=https://opencode.ai/inference/go
LLM_MODEL=deepseek-v4.1-flash
LLM_CORRECTION_MODEL=gpt-6-luna
# Optional. Inject from SSM/Secrets Manager at deploy time; leave empty for no AI.
LLM_API_KEY=
WHISPER_BASE_URL=http://speech:8080
WHISPER_AUTH_MODE=none
DEMO_ADMIN_EMAIL=admin@example.com
DEMO_ADMIN_PASSWORD=<generated 64-character value>
DEMO_DOCTOR_EMAIL=doctor@example.com
DEMO_DOCTOR_PASSWORD=doctor123
DEMO_NURSE_EMAIL=nurse@example.com
DEMO_NURSE_PASSWORD=nurse123
```

- `APP_ENV=production` only behind real HTTPS. On plain HTTP, use
  `APP_ENV=development` for the demo and accept the security caveat.
- `APP_PORT` and `POSTGRES_PORT` are loopback bindings. For a strict “no
  published host port” database/app, add an AWS overlay that removes both
  `ports` entries; the tunnel only needs `app:8000` on the private network.
- Do not reuse local demo passwords. Generate fresh values.
- Do not set `DATABASE_URL` or `MIGRATION_DATABASE_URL` by hand. Compose builds
  both from `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`, pointing at
  the `db` service on port `5432`.
- `LLM_API_KEY` is optional; the app works without AI. If used, set a budget cap
  in the OpenCode Console.
- `WHISPER_BASE_URL` can be empty to disable voice; manual scheduling still works.

#### 5.3.1 LLM API key: backend secret only (optional)

The AI Assistant and AI Patient call an external LLM. Login, patients,
appointments, print/PDF and speech-to-text do not; the app is fully usable
without AI.

Set these on the **backend/app service only**:

| Variable | Purpose | Where it belongs |
|---|---|---|
| `LLM_API_KEY` | Provider credential | SSM `SecureString` or Secrets Manager; injected at runtime |
| `LLM_API_BASE_URL` | OpenAI-compatible base URL | Runtime config (non-secret) |
| `LLM_MODEL` | Main model id | Runtime config (non-secret) |
| `LLM_CORRECTION_MODEL` | Optional fast model for "Did you mean?" | Runtime config (non-secret) |

Rules:

- The browser never receives the key. All LLM calls go through the
  authenticated backend.
- Never put the key in the static frontend, the Docker image, a build arg,
  GitHub Actions, Git, user-data, the AMI, or a committed `.env`.
- The canonical copy lives in AWS Secrets Manager or SSM Parameter Store. The
  EC2 instance role may read only that one secret/parameter.
- `/opt/medicore/.env` is a runtime injection file: mode `600`, gitignored, and
  not the source of truth. `docker compose` loads it into the app container.

Example (SSM `SecureString`):

```bash
# Read the key without echoing it; never paste it into a tracked file.
read -rs LLM_API_KEY
aws ssm put-parameter --name /medicore/llm-api-key --type SecureString \
  --value "$LLM_API_KEY" --overwrite
```

Grant the instance role `ssm:GetParameter` on
`arn:aws:ssm:<region>:<account>:parameter/medicore/llm-api-key` plus
`kms:Decrypt` if the parameter uses a customer-managed key. For Secrets Manager,
grant `secretsmanager:GetSecretValue` on that secret ARN instead. Do not grant
`ssm:GetParametersByPath` or `secretsmanager:*`.

Fetch it at deploy/restart time and recreate the app:

```bash
cd /opt/medicore
umask 077
LLM_API_KEY="$(aws ssm get-parameter --name /medicore/llm-api-key \
  --with-decryption --query Parameter.Value --output text)"
LLM_API_KEY="$LLM_API_KEY" python3 - <<'PY'
import os, pathlib
path = pathlib.Path('/opt/medicore/.env')
lines = path.read_text().splitlines() if path.exists() else []
lines = [line for line in lines if not line.startswith('LLM_API_KEY=')]
lines.append(f"LLM_API_KEY={os.environ['LLM_API_KEY']}")
path.write_text('\n'.join(lines) + '\n')
path.chmod(0o600)
PY
unset LLM_API_KEY
docker compose up -d --force-recreate app
```

If you use ECS instead of EC2/Compose, put the key in the task definition
`secrets` block with `valueFrom` the SSM/Secrets Manager ARN. Do not put it in
the plain `environment` block.

Without the key: `LLM_API_KEY` empty/absent (or `LLM_ENABLED=false`) makes the
AI ask/interpret endpoints return `503 dependency_unavailable`; the UI shows AI
as unavailable. The optional transcript-correction analysis returns
deterministic suggestions with `analysis_available: false` instead of failing
the endpoint. Login, patients, appointments, print/PDF and speech-to-text still
work. A non-empty key auto-enables AI unless `LLM_ENABLED=false` is set.

What does **not** need the key: the private `speech`/`speech-fast` whisper.cpp
containers (they need CPU/RAM and their model only) and the in-process MCP tools
(part of the backend). Do not give either an LLM key.

### 5.4 Start and verify

```bash
cd /opt/medicore
docker compose build app
docker compose up -d db app
docker compose run --rm app python /app/scripts/seed_demo_data.py
curl -fsS http://127.0.0.1:8000/health/live
curl -fsS http://127.0.0.1:8000/health/ready
```

If the image is pulled from ECR/GHCR instead of built locally, use
`docker compose pull app` before `up`.

Then start the Cloudflare Tunnel and verify:

- `https://demo.example.com/health/ready` → `200`
- login with a demo Doctor account
- patient list, patient detail, appointments, print/PDF
- no `LLM_API_KEY`: AI ask/interpret → `503 dependency_unavailable`; login,
  patients, appointments and speech-to-text still work
- with `LLM_API_KEY`: AI ask and appointment interpretation answer normally
- optional voice flow works without the LLM key
- logs show no secrets

### 5.5 Cloudflare Tunnel (primary path)

Cloudflare Tunnel gives the demo a public HTTPS hostname without opening inbound
ports, running an ALB, or managing certificates on the instance.

#### Create the tunnel

1. Open **Cloudflare Zero Trust → Networks → Tunnels → Create a tunnel**.
2. Choose **Cloudflared**, name it `medicore-demo`, and save.
3. Choose **Docker** as the connector. Copy the tunnel token.
4. Add a **Public Hostname**:
   - Subdomain/domain: `demo.example.com`
   - Service: `http://app:8000`
5. Save. Cloudflare creates the proxied DNS record automatically.

The token is a credential. Store it only in the instance's gitignored `.env` or
in SSM Parameter Store; never commit it, print it, or put it in an image.

#### Add the token and start the overlay

In `/opt/medicore/.env` (mode `600`):

```dotenv
CLOUDFLARE_TUNNEL_TOKEN=<token from the dashboard>
```

Start the stack with the optional tunnel overlay:

```bash
cd /opt/medicore
docker compose -f docker-compose.yml -f docker-compose.tunnel.yml up -d
```

The overlay is `docker-compose.tunnel.yml`; it runs `cloudflared` with the
`TUNNEL_TOKEN` environment variable and depends on the app health check. No
inbound 80/443 ports are required.

For extra safety, bind the app port to localhost only:

```dotenv
APP_PORT=127.0.0.1:8000
```

Then the EC2 security group needs only SSM/SSH inbound; outbound `443` and
**7844 TCP/UDP** are required for the tunnel.

#### Set the app's public origin

```dotenv
APP_ENV=production
PUBLIC_ORIGIN=https://demo.example.com
API_BASE_URL=https://demo.example.com
ALLOWED_ORIGINS=https://demo.example.com
```

Restart the app after changing these values:

```bash
docker compose -f docker-compose.yml -f docker-compose.tunnel.yml up -d app
```

#### Verify

```bash
curl -fsS https://demo.example.com/health/live
curl -fsS https://demo.example.com/health/ready
docker compose -f docker-compose.yml -f docker-compose.tunnel.yml logs --tail=50 cloudflared
```

A healthy connector logs a registered tunnel connection. Then test login,
patient search, patient detail, appointments, and print/PDF through the public
hostname.

Cloudflare notes:

- Keep the DNS record **proxied** (orange cloud); Cloudflare terminates HTTPS at
  the edge.
- The connector needs outbound **7844 TCP/UDP** (and 443 as fallback). No
  inbound port is required.
- Optionally add a **Cloudflare Access** policy (email OTP) in front of the
  hostname for an extra layer; the app still has its own login.
- Cloudflare may cache static assets. After a redeploy, purge the cache or add a
  cache rule that bypasses `/api/*` and HTML. The app already sends
  `Cache-Control: no-cache` for JS/CSS.
- Verify the System Logs live stream (SSE) through the tunnel. If a proxy buffers
  it, add a bypass rule for `/api/v1/admin/logs/stream`.
- If the tunnel token is exposed, rotate it in the Cloudflare dashboard and
  update `.env`; anyone with the token can attach a connector to the tunnel.

#### Quick tunnel (throwaway demo only)

For a short test without a domain:

```bash
cloudflared tunnel --url http://localhost:8000
```

It prints a random `https://<name>.trycloudflare.com` URL. The URL changes when
the process restarts and is not suitable for a stable demo. Set
`APP_ENV=development` and add the generated URL to `ALLOWED_ORIGINS` for the
duration of the test.

#### Caddy fallback

If you prefer a direct domain-to-EC2 setup instead of Cloudflare Tunnel, Caddy
is a valid alternative:

```caddyfile
demo.example.com {
    reverse_proxy app:8000
}
```

Caddy obtains and renews the certificate automatically; open `80` and `443` for
HTTP-01/TLS-ALPN. This is optional and not needed with Cloudflare Tunnel.

### 5.6 Speech (optional)

```bash
docker compose --profile speech up -d speech
```

Start with the approved `large-v3-turbo-q8_0` model on the 4 GB candidate:

```dotenv
WHISPER_MODEL=large-v3-turbo-q8_0
WHISPER_MODEL_NAME=large-v3-turbo-q8_0
WHISPER_THREADS=2
WHISPER_CPUS=2
WHISPER_MEM_LIMIT=2g
VOICE_MAX_CONCURRENT_INFERENCES=1
```

- Do **not** add a large swap file to disguise inadequate RAM.
- Do **not** silently substitute Base/Q5_0; that changes Bulgarian clinical
  accuracy. Use the README's measured model guidance.
- Start without `speech-fast`; enable it only after measuring memory and CPU.
  If either is unstable, disable `speech-fast` first, then lower concurrency,
  then disable self-hosted speech.
- Build the app and speech images **serially** on the instance, not in parallel.
- Do not run `--profile speech up` without a service name on the 2-vCPU host:
  it also starts `speech-fast` with the desktop 12-thread default. Target
  `speech`, or set `WHISPER_FAST_THREADS=2` / `WHISPER_FAST_CPUS=2` first.
- Stop the speech container when not demonstrating.

The speech containers never receive `LLM_API_KEY`; they only need their model,
CPU and RAM. The MCP tools are in-process backend code and also need no separate
key.

## 6. Kubernetes bonus — excluded from this deployment

> **Do not install k3s or EKS for the strict-$0 deployment.** This section is
> retained only as a historical/optional paid path; the accepted architecture
> is one EC2 with Docker Compose. Kubernetes is not part of the acceptance
> criteria and must not be added without a new owner decision.

k3s is a lightweight, CNCF-certified Kubernetes distribution that runs on one
EC2 instance. It gives you a Kubernetes story without the EKS control-plane
bill, at the cost of extra memory and operational complexity.

> **Run one stack at a time.** The Compose stack and k3s both want ports 80/443
> and a PostgreSQL data directory. Stop the Compose stack before starting k3s
> (or use separate ports/volumes). On a 2 GB instance, run k3s without the
> speech container; use `m7i-flex.large` if you need both comfortably.

### 6.1 Install

```bash
curl -sfL https://get.k3s.io | sh -
sudo k3s kubectl get nodes
```

- k3s includes Traefik ingress, local-path storage, and metrics-server.
- Restrict the Kubernetes API (`6443`) to your IP in the security group.
- Use `--tls-san` if you expose the API by DNS.
- Keep the kubeconfig private; do not commit it.

### 6.2 Build/import images

Simplest for one host:

```bash
docker build -f backend/Dockerfile -t medicalplatform-app:local .
docker save medicalplatform-app:local | sudo k3s ctr images import -
```

Or push to ECR/GHCR and set the image in the manifests. k3s does not
automatically use the EC2 instance role for pod image pulls; use a registry
pull secret, a public image, or import the image locally.

### 6.3 Deploy the existing manifests

Start from `k8s/` and adapt:

```bash
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/secret.yaml          # local-only generated file
kubectl apply -f k8s/postgres.yaml
kubectl apply -f k8s/app-deployment.yaml
kubectl apply -f k8s/app-service.yaml
```

Changes for the EC2/k3s demo:

- `k8s/app-deployment.yaml`: use the image you imported/pushed; keep the probes,
  non-root/read-only security context, and resource limits.
- `k8s/app-service.yaml`: use `ClusterIP`; expose through Traefik ingress.
- `k8s/ingress.example.yaml`: change `ingressClassName` from `nginx` to
  `traefik`; set the real hostname.
- `k8s/postgres.yaml`: local-path PVC is fine for the demo; keep port 5432
  cluster-internal.
- `k8s/configmap.yaml`: set `APP_ENV=production`, real `PUBLIC_ORIGIN` /
  `API_BASE_URL` / `ALLOWED_ORIGINS`, and `RUN_MIGRATIONS_ON_START=0`.
- Run migrations as a one-shot Job, not on every app replica.
- `k8s/seed-job.yaml`: demo only; never in production.
- Optional speech: a Deployment + ClusterIP Service; set `WHISPER_BASE_URL` to
  `http://speech:8080`; keep it off if memory is tight.

### 6.4 Cloudflare Tunnel in k3s

Run `cloudflared` as a Deployment in the cluster and point the public hostname at
the app's ClusterIP Service:

```bash
kubectl -n clinical create secret generic cloudflared-token \
  --from-literal=TUNNEL_TOKEN="$CLOUDFLARE_TUNNEL_TOKEN"

kubectl -n clinical apply -f - <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cloudflared
  namespace: clinical
spec:
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: cloudflared
  template:
    metadata:
      labels:
        app.kubernetes.io/name: cloudflared
    spec:
      containers:
        - name: cloudflared
          image: cloudflare/cloudflared:latest
          args: ["tunnel", "--no-autoupdate", "run"]
          env:
            - name: TUNNEL_TOKEN
              valueFrom:
                secretKeyRef:
                  name: cloudflared-token
                  key: TUNNEL_TOKEN
          resources:
            requests:
              cpu: 20m
              memory: 32Mi
            limits:
              cpu: 200m
              memory: 128Mi
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
YAML
```

In the Cloudflare dashboard, set the public hostname service to the app
Service's cluster port. With the provided `k8s/app-service.yaml` that is:

```text
http://app:8081
```

or the fully qualified `http://app.clinical.svc:8081`. If you change the
Service port to 8000, use that instead. No external Traefik Ingress is required;
Traefik can remain internal or be disabled. The token is a Secret and must not
be committed. Delete the Secret/Deployment when tearing down.

### 6.5 Kubernetes → Docker → Services mapping

| Layer | What it is | Demo implementation |
|---|---|---|
| **Docker** | Build once, run anywhere | `backend/Dockerfile`, `speech/Dockerfile`, PostgreSQL image |
| **Kubernetes** | Orchestration and desired state | Namespace, ConfigMap, Secret, Postgres StatefulSet, app Deployment, probes, resources, PDB |
| **Services** | Stable in-cluster networking | ClusterIP for app/db/speech; Traefik Ingress for the browser |

This satisfies the “Kubernetes → Docker → Services” bonus without paying for
EKS. If the assessor specifically requires **EKS**, use the EKS plan and accept
the cost.

## 7. EKS caveat (Plan B)

Use EKS only if one of these is true:

- the task explicitly requires EKS;
- the account is on the Paid plan and the credit budget is accepted;
- you need managed control-plane/IAM integration for the demonstration.

Minimum-cost EKS demo:

- one small managed node group in a public subnet;
- no NAT gateway;
- no ALB; use `kubectl port-forward` or a NodePort restricted to your IP;
- no RDS; keep PostgreSQL in-cluster on EBS;
- delete the cluster immediately after the demo.

Approximate burn: **~$85–$95/month**, so $200 credits last roughly 2 months.
Full IAM/EKS detail: `docs/AWS_EKS_IAM_PLAN.md`.

## 8. IAM for the one-EC2 plan

| Principal | Purpose | Permissions |
|---|---|---|
| **EC2 instance role** | SSM, ECR pull, optional backups, optional LLM key read | `AmazonSSMManagedInstanceCore`, `AmazonEC2ContainerRegistryReadOnly`, scoped S3 backup policy, and `ssm:GetParameter` (or `secretsmanager:GetSecretValue`) on the one LLM secret ARN |
| **GitHub Actions OIDC role** | Build/push/deploy | ECR push to one repo; `ssm:SendCommand` to the one instance; no static keys |
| **Human SSO role** | Console/SSM access | Least privilege; MFA; no root |
| **Break-glass** | Recovery | Time-bounded admin, alarmed |

Rules:

- No IAM access keys on the instance or in GitHub.
- No `AdministratorAccess` on the instance role.
- Scope S3 backup permissions to one bucket/prefix.
- Scope SSM `SendCommand` to the instance ARN.
- Use SSM Session Manager instead of public SSH.
- Store secrets in SSM Parameter Store/Secrets Manager or a `600` env file;
  never commit them.
- Scope the instance's LLM-key permission to the one parameter/secret ARN. The
  key is injected into the backend at runtime; it is never a build arg, image
  layer, frontend value, or GitHub Actions secret used by `docker build`.

## 9. CI/CD on a budget

1. GitHub Actions builds the app image on merge.
2. OIDC assumes a narrowly scoped AWS role.
3. Push the image to ECR (or GHCR).
4. Trigger deployment with SSM Run Command:
   ```bash
   docker compose pull app
   docker compose up -d app
   ```
5. For k3s, `kubectl set image` or `kubectl apply -k` over SSM.
6. Keep one previous image tag for rollback.

No long-lived AWS keys, no self-hosted runner required for the demo. The image
build must not receive `LLM_API_KEY`; the instance fetches it from SSM/Secrets
Manager when the app starts, so the key never enters the image, build args, or
CI logs.

## 10. Backups and teardown

- **Database:** encrypted `pg_dump` copied off the instance, with a documented
  retention (for example 7 daily + 4 weekly) and a tested restore. Do not leave
  plaintext dumps on the instance. S3 uploads and EBS snapshots consume credits
  and require explicit owner approval.
- **Secrets:** keep an encrypted offline copy; do not put them in the repository.
- **Routine updates:** `docker compose up -d app` keeps the volume. Never use
  `docker compose down -v` during a deployment, update, or restart; it deletes
  the PostgreSQL volume. Reserve it for a deliberate full reset after exporting
  the data.
- **Teardown:** stop/terminate the instance, delete the EBS volume/snapshot,
  ECR images, S3 backup objects, SSM parameters, Elastic IP, and any k3s
  resources. The Free plan account closes after 6 months/credits; export
  anything you need before then.
- **Budget alarm:** set it before launching anything.

## 11. Recommendation

1. **Confirm Free plan eligibility and credits first**; then start with one
   `c7i-flex.large` (2 vCPU / 4 GB) if the account/region permits it. Use a
   cheaper 2 GB instance only for a speech-disabled demo.
2. Add **Cloudflare Tunnel** for HTTPS (Caddy only as a fallback).
3. Keep PostgreSQL in Docker; skip RDS for the demo.
4. Run the approved Q8_0 speech model only when demonstrating and only after a
   measured memory test; disable `speech-fast` first if the host is tight.
5. **Do not add k3s, EKS or any Kubernetes layer** for this deployment.
6. Keep **EKS as a separately approved future plan** only if a later task
   explicitly requires it; it is not part of this deployment.

This gives the best demo value per credit and still tells the full
**Kubernetes → Docker → Services** story.

## 12. Non-claims

- Plan only; not implemented or verified.
- Synthetic data only; real patient data is prohibited.
- No HIPAA/GDPR/clinical-validation claim.
- Free Tier terms, eligible services, instance types, credits, and prices can
  change; verify in the AWS console before launching.
- EKS availability on the Free plan must be confirmed; the control plane is a
  paid resource.
- The demo is not an officially approved Bulgarian medical record system.

## 13. References

- `docs/AWS_DEPLOYMENT_READINESS.md` — Phase 0 eligibility report, inspection
  findings, cost estimate, and the no-cost stop gate.
- `docs/AWS_EKS_IAM_PLAN.md` — full EKS/IAM fallback.
- `docs/Instructions.md` — step-by-step AWS account, EC2, Docker Compose, and
  Cloudflare Tunnel runbook.
- `docs/KUBERNETES.md` — local production-shaped manifests.
- `docs/DEPLOYMENT.md` — current Cloudflare/Render/Neon deployment.
- `docs/ICD10_DIAGNOSIS_CODING.md` — ICD-10 catalogue and print feature.
- AWS Free Tier: <https://aws.amazon.com/free/>
- AWS Free Tier plans: <https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html>
- AWS Free Tier activities: <https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans-activities.html>
- EC2 Free Tier eligibility: <https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html>
