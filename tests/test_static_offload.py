from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.config import settings
from backend.main import app
from backend.static_offload import normalize_static_base_url, render_html_page
from scripts.export_static import export_static_bundle


def test_normalize_static_base_url_allows_https_and_rejects_unsafe():
    assert normalize_static_base_url("") == ""
    assert normalize_static_base_url("https://apm-static.pages.dev/") == "https://apm-static.pages.dev"
    assert normalize_static_base_url("http://127.0.0.1:9000/") == "http://127.0.0.1:9000"
    for bad in ("http://insecure.example.com", "javascript:alert(1)", "https://user:pass@evil.example", "https://evil.example?a=1", 'https://evil.example"'):
        assert normalize_static_base_url(bad) == ""


def test_render_html_page_rewrites_static_urls_only_when_configured():
    default_res = render_html_page("frontend/index.html", "")
    assert default_res.__class__.__name__ == "FileResponse"

    cdn_res = render_html_page("frontend/index.html", "https://apm-static.pages.dev")
    body = cdn_res.body.decode("utf-8")
    assert 'href="https://apm-static.pages.dev/static/css/landing.css' in body
    assert 'src="https://apm-static.pages.dev/static/js/landing.js' in body
    assert 'href="/static/' not in body and 'src="/static/' not in body


def test_health_assets_reports_self_hosted_and_cdn_modes():
    client = TestClient(app)
    with patch.object(settings, "STATIC_BASE_URL", ""):
        res = client.get("/health/assets")
        assert res.status_code == 200
        assert res.json() == {"mode": "self-hosted", "static_base_url": None}
    with patch.object(settings, "STATIC_BASE_URL", "https://apm-static.pages.dev"):
        res = client.get("/health/assets")
        assert res.status_code == 200
        assert res.json() == {"mode": "cdn", "static_base_url": "https://apm-static.pages.dev"}


def test_export_static_bundle_only_exports_allowlisted_assets(tmp_path: Path):
    out = tmp_path / "dist-static"
    stats = export_static_bundle(out, "https://ai-placement-mentor-zo2w.onrender.com")
    assert stats["files"] > 10
    assert (out / "static" / "css" / "app.css").is_file()
    assert (out / "static" / "js" / "app-shell.js").is_file()
    assert (out / "static" / "icons" / "icon-192.png").is_file()
    assert (out / ".nojekyll").is_file()
    headers = (out / "_headers").read_text(encoding="utf-8")
    assert "Access-Control-Allow-Origin: https://ai-placement-mentor-zo2w.onrender.com" in headers
    assert "nosniff" in headers
    # Never leak HTML shells, Python files, .env, or stale screenshots
    exported_files = list(out.rglob("*"))
    assert not any(f.suffix in {".html", ".py", ".env"} for f in exported_files if f.is_file())
    assert not any("screenshots" in f.parts for f in exported_files)
