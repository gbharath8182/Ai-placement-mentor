"""Build a clean static-asset bundle for Cloudflare Pages or GitHub Pages offload.

Copies ONLY public static assets (css/, js/, icons/) into <out>/static/ so URLs
match Render's /static/... paths 1:1. Never copies HTML shells, .env, Python code,
or stale screenshots.
"""

import argparse
import gzip
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
ALLOW_DIRS = ("css", "js", "icons", "models")
ALLOW_EXTS = {".css", ".js", ".png", ".svg", ".webp", ".ico", ".woff2", ".glb", ".bin"}
DEFAULT_APP_ORIGIN = "https://ai-placement-mentor-zo2w.onrender.com"


def export_static_bundle(out_dir: Path, app_origin: str = DEFAULT_APP_ORIGIN) -> dict:
    origin = app_origin.strip().rstrip("/")
    if not origin.startswith("https://") and not origin.startswith(("http://localhost", "http://127.0.0.1")):
        raise ValueError("app_origin must be an HTTPS origin (or localhost for local testing)")

    if out_dir.exists():
        shutil.rmtree(out_dir)
    static_root = out_dir / "static"
    static_root.mkdir(parents=True, exist_ok=True)

    file_count = 0
    raw_bytes = 0
    gzip_bytes = 0

    for folder in ALLOW_DIRS:
        src_dir = FRONTEND / folder
        if not src_dir.is_dir():
            continue
        for src in sorted(src_dir.rglob("*")):
            if not src.is_file() or src.suffix.lower() not in ALLOW_EXTS:
                continue
            rel = src.relative_to(FRONTEND)
            dest = static_root / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            data = src.read_bytes()
            dest.write_bytes(data)
            file_count += 1
            raw_bytes += len(data)
            gzip_bytes += len(gzip.compress(data, compresslevel=5)) if src.suffix.lower() in {".css", ".js", ".svg"} else len(data)

    # Cloudflare Pages headers (long cache on versioned assets + exact CORS origin)
    headers_content = (
        "/static/*\n"
        f"  Access-Control-Allow-Origin: {origin}\n"
        "  Cache-Control: public, max-age=3600, stale-while-revalidate=86400\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Referrer-Policy: no-referrer\n"
        "\n"
        "/static/models/*\n"
        f"  Access-Control-Allow-Origin: {origin}\n"
        "  Cache-Control: public, max-age=604800, stale-while-revalidate=2592000\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Referrer-Policy: no-referrer\n"
    )
    (out_dir / "_headers").write_text(headers_content, encoding="utf-8")
    # GitHub Pages: ensure directories/files are served verbatim without Jekyll
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    return {
        "out_dir": str(out_dir),
        "files": file_count,
        "raw_bytes": raw_bytes,
        "gzip_est_bytes": gzip_bytes,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Export public static assets for CDN offload.")
    parser.add_argument("--out", default=str(ROOT / "dist-static"), help="Output directory (default: dist-static)")
    parser.add_argument("--app-origin", default=DEFAULT_APP_ORIGIN, help="Exact HTTPS origin of the FastAPI app")
    args = parser.parse_args()
    stats = export_static_bundle(Path(args.out), args.app_origin)
    print(
        f"Exported {stats['files']} static files to {stats['out_dir']} "
        f"({stats['raw_bytes']:,} B raw, ~{stats['gzip_est_bytes']:,} B gzipped)."
    )


if __name__ == "__main__":
    main()
