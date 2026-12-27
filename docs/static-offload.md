# Static-Asset Offload (Cloudflare Pages / GitHub Pages)

Keep FastAPI, MongoDB, auth cookies, and AI/voice routes on **Render Free** while optionally offloading **100% of `/static/*` CSS, JS, and icon downloads** to a free global CDN (Cloudflare Pages or GitHub Pages).

## How It Works
- **Default (`STATIC_BASE_URL` unset):** Render serves `/static/*` directly via `FileResponse` + GZip + `ETag`/`304`. Zero behavior change.
- **Offloaded (`STATIC_BASE_URL=https://<your-pages-domain>`):**
  - `backend/static_offload.py` validates the HTTPS origin and rewrites `href="/static/..."` and `src="/static/..."` inside served HTML shells to `https://<your-pages-domain>/static/...`.
  - Auth cookies (`HttpOnly`), API calls, and HTML routes remain strictly on the Render origin — **no CORS wildcard, no cookie changes, zero frontend build step**.
  - Check active mode anytime at `GET /health/assets`.

## 1. Export the Static Bundle

```powershell
.\.venv\Scripts\python.exe scripts/export_static.py --out dist-static --app-origin https://ai-placement-mentor-zo2w.onrender.com
```

This copies **only** allowlisted `.css`, `.js`, `.png`, `.svg`, `.webp`, `.ico`, and `.woff2` files from `frontend/{css,js,icons}/` into `dist-static/static/...`, plus:
- `_headers` (Cloudflare Pages cache, `nosniff`, `no-referrer`, exact `Access-Control-Allow-Origin`)
- `.nojekyll` (for GitHub Pages)

Private HTML shells, `.env`, backend Python files, and screenshots are never included.

## 2. Deploy the Bundle ($0)
- **Cloudflare Pages:** Upload `dist-static/` via Wrangler (`npx wrangler pages deploy dist-static --project-name apm-static`) or Direct Upload in the Cloudflare dashboard.
- **GitHub Pages:** Publish `dist-static/` to a dedicated `gh-pages` branch on a static-assets repo (with `.nojekyll` already included).

## 3. Enable on Render (and Instant Rollback)
1. In Render **Environment**, set:
   ```dotenv
   STATIC_BASE_URL=https://<your-pages-domain>
   ```
   *(Do not add a trailing slash or `/static` suffix.)*
2. Verify `GET https://<your-render-app>/health/assets` returns `{"mode": "cdn", ...}` and assets load from your CDN origin.
3. **Rollback:** Delete or blank `STATIC_BASE_URL` on Render; FastAPI immediately reverts to self-hosted `/static/*`.
