# Performance Baselines & Tier 1 Optimizations

Measured with [`scripts/bench_local.py`](../scripts/bench_local.py) against a single-worker local Uvicorn instance (`backend.main:app` + `SafetyMiddleware`, Windows Python 3.13, zero external network / MongoDB Atlas RTT).

> **Note on live Render benchmarking:** Probing `https://ai-placement-mentor-zo2w.onrender.com/health/live` from a non-browser HTTP client returned `HTTP 429` with Cloudflare's JS challenge (`cf-mitigated: challenge`, `challenges.cloudflare.com`). Non-browser probes stopped immediately rather than attempting to bypass it. That edge challenge also affects automated HTTP keep-alive pings and server-side `curl` relays targeting `*.onrender.com`.

## What Changed in Tier 1
1. **SSE-safe GZip compression (`StreamingSafeGZipMiddleware` in `backend/middleware.py`, mounted in `backend/main.py`):** Compresses JSON, HTML, and static JS/CSS (`minimum_size=500`, `compresslevel=5`) while explicitly bypassing `/ai/chat`, `/ai/explain`, and `Accept: text/event-stream` so token-by-token streaming is never buffered.
2. **Pre-serialized JSON + weak `ETag` / `304 Not Modified`:**
   - `GET /curriculum` caches its serialized UTF-8 bytes and weak `ETag` (`@lru_cache(maxsize=1)`).
   - Unfiltered, unauthenticated `GET /dsa/problems` caches its serialized UTF-8 bytes and weak `ETag` (filtered or signed-in requests still execute dynamically for per-user `solved` status).
   - `/static/*` already supports `ETag` / `Last-Modified` via Starlette `StaticFiles`.
3. **Proxy-aware & per-user rate-limit keying (`SafetyMiddleware`):**
   - `docs/deployment.md` documents `--proxy-headers` for Uvicorn on Render so unauthenticated `/auth/*` limits don't collapse every user onto the reverse proxy's IP.
   - Non-`/auth/*` rate-limited routes extract the bucket key **only from a signature-verified access JWT** (`Bearer` header or `access_token` cookie, `type == "access"`), so classmates sharing a college NAT IP each receive their own `API_RATE_LIMIT` bucket. Invalid/forged tokens safely fall back to client IP.

## Before vs. After (Local Single-Worker Uvicorn)

### Payload Size & Conditional Caching (`Accept-Encoding: gzip`)

| Endpoint | Before (raw) | After (GZip wire) | Reduction | `If-None-Match` |
| --- | ---: | ---: | ---: | --- |
| `GET /dsa/problems` | `92,073 B` | `13,820 B` | **-85%** | `304`, `0 B` (`7.45 ms`) |
| `GET /static/js/app-shell.js` | `18,406 B` | `5,031 B` | **-73%** | `304`, `0 B` (`7.82 ms`) |
| `GET /curriculum` | `7,492 B` | `2,071 B` | **-72%** | `304`, `0 B` (`5.96 ms`) |
| `GET /catalog/search?q=python` | `1,957 B` | `506 B` | **-74%** | dynamic |
| `GET /` | `14,123 B` | `4,412 B` | **-69%** | HTML `200` |
| `GET /health/live` | `47 B` | `47 B` | below 500 B threshold | dynamic |

### Concurrency Ramp Highlights (`1 → 100` simultaneous VUs)

| Endpoint | `1 VU` `p50` | `20 VU` `p95` | `50 VU` `p95` | `100 VU` `p95` | `100 VU` RPS |
| --- | ---: | ---: | ---: | ---: | ---: |
| `GET /dsa/problems` (before) | `10.3 ms` | `226.7 ms` | `686.7 ms` | `1,566.8 ms` | `58.2` |
| `GET /dsa/problems` (after) | `10.1 ms` | `224.4 ms` | `609.9 ms` | **`1,329.3 ms`** | **`67.2`** |
| `GET /curriculum` (after) | `6.5 ms` | `218.9 ms` | `572.2 ms` | `1,344.4 ms` | `68.4` |
| `GET /static/js/app-shell.js` (after) | `8.5 ms` | `222.7 ms` | `581.7 ms` | `1,200.2 ms` | `73.5` |
| `GET /health/live` (after) | `6.6 ms` | `224.1 ms` | `564.1 ms` | `1,291.5 ms` | `68.7` |
| `GET /catalog/search?q=python` | `8.1 ms` | `219.0 ms` | `429` × 50 | — | stops cleanly at `60/min` |

### CPU-Bound ReportLab PDF Generation (`render_resume_pdf`)

| Concurrency | `p50` | `p95` | Wall time | Throughput |
| ---: | ---: | ---: | ---: | ---: |
| `1 VU` | `8.0 ms` | `8.0 ms` | `8.5 ms` | `117.0 PDFs/s` |
| `5 VU` | `21.9 ms` | `25.5 ms` | `35.8 ms` | `139.5 PDFs/s` |
| `10 VU` | `23.2 ms` | `35.6 ms` | `64.6 ms` | `154.8 PDFs/s` |

*(On Render Free's 0.1 vCPU and 512 MiB RAM, expect roughly 10–30× slower CPU-bound execution and additional Atlas RTT on database-backed endpoints. AI/spoken endpoints remain gated primarily by external Groq/Whisper/Orpheus free-tier RPM/TPM limits and `AI_DAILY_USER_LIMIT`.)*

## Optional Static-Asset Offload (Stay on Render Free)
Without migrating FastAPI off Render, you can optionally mirror `frontend/` (`css/`, `js/`, `icons/`) to **Cloudflare Pages** or **GitHub Pages** to remove static asset hits and outbound bandwidth from the Render Free dyno completely. Keep API calls and `HttpOnly` auth cookies on the Render origin (configuring `ALLOWED_ORIGINS` strictly to that exact HTTPS origin — no wildcard), or wait until bandwidth grows since GZip + `ETag`/`304` already eliminates ~70–85% of wire bytes and repeat downloads.

## Reproducing Locally

```powershell
.\.venv\Scripts\python.exe scripts/bench_local.py
```
