"""Optional static-asset CDN offload helper (Cloudflare Pages / GitHub Pages).

When STATIC_BASE_URL is unset (the default), HTML pages are served directly with
FileResponse and /static/* URLs stay on the FastAPI origin. When set to a valid
HTTPS origin, /static/ references in served HTML are rewritten to that origin so
Render Free only handles dynamic API requests and HTML shells.
"""

import logging
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from fastapi.responses import FileResponse, HTMLResponse

from backend.config import settings

logger = logging.getLogger("uvicorn.error")
_STATIC_ATTR_RE = re.compile(r'((?:href|src)=["\'])/static/')


def normalize_static_base_url(value: str | None) -> str:
    """Validate an optional CDN base URL. Returns '' if empty or unsafe."""
    raw = str(value or "").strip().rstrip("/")
    if not raw:
        return ""
    if any(ord(ch) < 32 for ch in raw) or "\\" in raw or '"' in raw or "'" in raw:
        logger.warning("Ignoring invalid STATIC_BASE_URL control/quote characters")
        return ""
    parsed = urlsplit(raw)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if not host or parsed.username or parsed.password or parsed.query or parsed.fragment:
        logger.warning("Ignoring invalid STATIC_BASE_URL structure")
        return ""
    if scheme == "https":
        pass
    elif scheme == "http" and host in {"127.0.0.1", "localhost"}:
        pass
    else:
        logger.warning("Ignoring non-HTTPS STATIC_BASE_URL")
        return ""
    port = f":{parsed.port}" if parsed.port else ""
    path = parsed.path.rstrip("/")
    return f"{scheme}://{host}{port}{path}"


@lru_cache(maxsize=64)
def _rewrite_html_cached(html_path: str, base_url: str, mtime_ns: int) -> str:
    text = Path(html_path).read_text(encoding="utf-8")
    return _STATIC_ATTR_RE.sub(rf"\1{base_url}/static/", text)


def render_html_page(html_path: str, static_base_url: str | None = None):
    """Serve an HTML page using FileResponse by default, or CDN-rewritten HTML when configured."""
    base = normalize_static_base_url(settings.STATIC_BASE_URL if static_base_url is None else static_base_url)
    if not base:
        return FileResponse(html_path)
    resolved = Path(html_path)
    mtime_ns = resolved.stat().st_mtime_ns
    rewritten = _rewrite_html_cached(str(resolved), base, mtime_ns)
    return HTMLResponse(content=rewritten)
