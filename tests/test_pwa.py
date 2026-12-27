from pathlib import Path
from fastapi.testclient import TestClient

from backend.main import app


FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


def test_pwa_manifest_and_service_worker_served_with_correct_types():
    client = TestClient(app)

    m_res = client.get("/manifest.webmanifest")
    assert m_res.status_code == 200
    assert "manifest+json" in m_res.headers["content-type"]
    manifest = m_res.json()
    assert manifest["name"] == "AI Placement Mentor"
    assert manifest["display"] == "standalone"
    assert any(icon["sizes"] == "192x192" for icon in manifest["icons"])
    assert (FRONTEND / "icons" / "icon-192.png").is_file()
    assert (FRONTEND / "icons" / "icon-512.png").is_file()

    sw_res = client.get("/sw.js")
    assert sw_res.status_code == 200
    assert "javascript" in sw_res.headers["content-type"]
    assert "no-store" in sw_res.headers.get("cache-control", "")

    for page_path in ("/mock-interview", "/dashboard", "/analytics"):
        page_res = client.get(page_path)
        assert page_res.status_code == 200
        assert "no-store" in page_res.headers.get("cache-control", "")

    asset_res = client.get("/static/js/spoken-interview.js")
    assert asset_res.status_code == 200
    assert "no-cache" in asset_res.headers.get("cache-control", "")


def test_service_worker_strictly_never_caches_private_routes():
    sw_source = (FRONTEND / "sw.js").read_text(encoding="utf-8")
    for private_prefix in (
        "/auth/",
        "/ai/",
        "/resume/",
        "/mock-interview/",
        "/progress/",
        "/learning/",
        "/workspace/",
        "/activity/",
        "/analytics/",
        "/aptitude/",
        "/fundamentals/",
        "/prep-plan",
        "/feedback",
    ):
        assert f'"{private_prefix}"' in sw_source
    assert "no-store" in sw_source
    assert 'request.headers.get("authorization")' in sw_source
    assert "placement-mentor-lessons-v3" in sw_source
    assert 'fetch(request, { cache: "no-store" })' in sw_source
