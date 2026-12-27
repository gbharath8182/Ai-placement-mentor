# PHP 8 Edge Portal & SWR Caching Proxy

An **optional, standalone, zero-dependency PHP 8.1+ edge portal** designed for shared campus/college hosting (Apache, cPanel, XAMPP, or LAMP). It is completely isolated under `integrations/php-edge-portal/` and **does not touch or affect the Render Python 3.11.9 deployment**.

## Why PHP shines here
- **Near-zero hosting cost & instant setup:** runs directly on standard college cPanel/Apache PHP hosting with no Composer packages, Node build step, or persistent daemon.
- **Eliminates cold-start latency for public browsing & QR scans:** uses a file-backed **Stale-While-Revalidate (SWR)** + **Stale-If-Error** cache with `flock()` stampede protection and atomic `tempnam()` + `rename()` writes.
- **Zero-DB server-side filtering:** students filter all placement DSA problems by pattern, difficulty, company tag, and keyword directly in PHP from the cached JSON snapshot without waking the FastAPI/MongoDB origin.
- **Strict allowlist:** only `/curriculum`, `/dsa/problems`, `/health/live`, and `/verify/{snapshot_id}` may be cached. Private routes (`/auth/`, `/ai/`, `/mock-interview/`, `/resume/`, etc.) are never proxied.

## Local preview (requires PHP 8.1+ with `curl` and `json`)

```bash
APM_ORIGIN_URL=https://ai-placement-mentor-zo2w.onrender.com \
php -S 127.0.0.1:8088 -t integrations/php-edge-portal/public
```

Then visit:
- `http://127.0.0.1:8088/` — SSR curriculum overview with live `X-APM-Cache` state
- `http://127.0.0.1:8088/dsa` — zero-DB server-filtered DSA track explorer
- `http://127.0.0.1:8088/verify/<snapshot_id>` — cached QR evidence verifier relay
- `http://127.0.0.1:8088/health` — cache telemetry JSON

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `APM_ORIGIN_URL` | `https://ai-placement-mentor-zo2w.onrender.com` | HTTPS FastAPI origin (HTTP allowed only for `localhost`/`127.0.0.1`) |
| `APM_CACHE_TTL_SECONDS` | `300` | Fresh cache lifetime before background revalidation |
| `APM_STALE_TTL_SECONDS` | `86400` | Max age served when upstream is sleeping or returns 5xx |
| `APM_ORIGIN_TIMEOUT_SECONDS` | `6` | Hard timeout for upstream fetches (2–15s) |
| `APM_WARM_HMAC_SECRET` | _(empty — disabled)_ | Enables `POST /api/warm` with `X-APM-Signature: sha256=<hmac>` |

## Apache / cPanel deployment

1. Upload `integrations/php-edge-portal/` to your shared host.
2. Point the subdomain document root to `integrations/php-edge-portal/public/`.
3. Keep `config.php`, `src/`, and `cache/` **outside** the web-accessible `public/` directory.
4. Ensure `cache/` is writable by the PHP user (`chmod 0750 cache`).
5. Optionally add a cron job sending an HMAC-signed `POST /api/warm` before placement drives.

## Security guarantees
- HTTPS origin validation with TLS verification enforced (`CURLOPT_SSL_VERIFYPEER => true`, `CURLOPT_SSL_VERIFYHOST => 2`).
- Zero redirects followed, 2 MiB max response ceiling, SHA-256 cache filenames (no path traversal).
- `htmlspecialchars()` escaping on all dynamic output, `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
- Constant-time `hash_equals()` check on HMAC-signed cache warming requests.
