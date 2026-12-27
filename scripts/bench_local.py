"""Local single-worker Uvicorn benchmark for AI Placement Mentor.

Runs strictly against 127.0.0.1 with no external network traffic, Groq calls,
or MongoDB writes. Measures wire payload sizes (with GZip), ETag/304 hits,
and stepped concurrency (p50/p95/max/RPS) matching Render's single-worker model.
"""

import asyncio
import os
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.resume_document import build_resume_document, render_resume_pdf
from backend.routes import resume

PORT = int(os.getenv("BENCH_PORT", "8892"))
BASE_URL = f"http://127.0.0.1:{PORT}"
LEVELS = [1, 5, 10, 20, 35, 50, 100]
ENDPOINTS = [
    ("GET /health/live", "/health/live", False),
    ("GET /curriculum", "/curriculum", False),
    ("GET /dsa/problems", "/dsa/problems", False),
    ("GET /", "/", False),
    ("GET /static/js/app-shell.js", "/static/js/app-shell.js", False),
    ("GET /catalog/search?q=python", "/catalog/search?q=python", True),
]


def pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((p / 100.0) * (len(ordered) - 1)))))
    return ordered[idx]


async def hit(client: httpx.AsyncClient, path: str, headers: dict | None = None):
    t0 = time.perf_counter()
    try:
        r = await client.get(path, headers=headers or {"Accept-Encoding": "gzip"})
        ms = (time.perf_counter() - t0) * 1000.0
        raw_len = r.headers.get("content-length")
        wire_bytes = int(raw_len) if raw_len and raw_len.isdigit() else len(r.content)
        return r.status_code, ms, wire_bytes, len(r.content), r.headers.get("content-encoding", ""), r.headers.get("etag", "")
    except httpx.TimeoutException:
        return "timeout", (time.perf_counter() - t0) * 1000.0, 0, 0, "", ""
    except httpx.RequestError:
        return "error", (time.perf_counter() - t0) * 1000.0, 0, 0, "", ""


async def run_http_bench() -> None:
    limits = httpx.Limits(max_connections=120, max_keepalive_connections=120)
    timeout = httpx.Timeout(15.0, connect=5.0)
    async with httpx.AsyncClient(
        base_url=BASE_URL, limits=limits, timeout=timeout, follow_redirects=False, trust_env=False
    ) as client:
        for _ in range(40):
            try:
                if (await client.get("/health/live")).status_code == 200:
                    break
            except Exception:
                pass
            await asyncio.sleep(0.2)

        print("=== Baseline (5 sequential samples, Accept-Encoding: gzip) ===")
        baselines: dict[str, float] = {}
        etags: dict[str, str] = {}
        for label, path, _ in ENDPOINTS:
            samples = []
            last_st = None
            wire = decoded = 0
            enc = etag = ""
            for _ in range(5):
                st, ms, wire, decoded, enc, etag = await hit(client, path)
                last_st = st
                if st == 200:
                    samples.append(ms)
            med = statistics.median(samples) if samples else 0.0
            baselines[label] = med
            if etag:
                etags[label] = etag
            ratio_txt = f"{(1 - wire / decoded) * 100:.0f}% smaller" if enc == "gzip" and decoded else "identity"
            print(f"{label:30s} | {last_st} | wire={wire:6d}B | raw={decoded:6d}B ({ratio_txt:12s}) | p50={med:5.2f} ms")

        if etags:
            print("\n=== Conditional ETag / 304 check ===")
            for label, path, _ in ENDPOINTS:
                tag = etags.get(label)
                if not tag:
                    continue
                st, ms, wire, _, _, _ = await hit(client, path, {"If-None-Match": tag, "Accept-Encoding": "gzip"})
                print(f"{label:30s} | If-None-Match -> status={st} | wire={wire:4d}B | latency={ms:5.2f} ms")

        print("\n=== Stepped concurrency ramp (simultaneous VUs per burst) ===")
        print(f"{'Endpoint':30s} | {'VU':>3s} | {'OK':>3s} | {'429':>3s} | {'Err':>3s} | {'p50 ms':>7s} | {'p95 ms':>7s} | {'max ms':>7s} | {'RPS':>7s}")
        print("-" * 99)
        for label, path, is_limited in ENDPOINTS:
            for vu in LEVELS:
                if is_limited and vu > 50:
                    break
                t0 = time.perf_counter()
                results = await asyncio.gather(*(hit(client, path) for _ in range(vu)))
                elapsed = max(0.001, time.perf_counter() - t0)
                ok = [r[1] for r in results if r[0] == 200]
                n429 = sum(1 for r in results if r[0] == 429)
                errs = sum(1 for r in results if r[0] not in (200, 429))
                all_ms = [r[1] for r in results]
                p50 = pct(ok if ok else all_ms, 50)
                p95 = pct(ok if ok else all_ms, 95)
                mx = max(all_ms) if all_ms else 0.0
                rps = len(results) / elapsed
                print(f"{label:30s} | {vu:3d} | {len(ok):3d} | {n429:3d} | {errs:3d} | {p50:7.1f} | {p95:7.1f} | {mx:7.1f} | {rps:7.1f}")
                if n429 >= max(3, vu // 2) or errs >= max(2, vu // 3):
                    break
                await asyncio.sleep(0.15)


def run_pdf_cpu_bench() -> None:
    print("\n=== CPU-bound ReportLab PDF generation (single-process threadpool) ===")
    facts = resume.ResumeGenerateRequest(
        full_name="Bench Learner",
        target_role="Backend Engineer",
        email="bench@example.com",
        location="Bangalore, Karnataka",
        projects=[{"title": "Study API", "description": "Built FastAPI service with automated tests."}],
        skills=["Python", "FastAPI", "SQL"],
        education="B.E. Computer Science",
    )
    doc = build_resume_document(
        "## Summary\nBuilt backend APIs.\n\n## Technical Skills\nPython, FastAPI, SQL\n\n## Projects\n- **Study API**: Built FastAPI service.\n\n## Education\nB.E. Computer Science",
        facts,
    )
    render_resume_pdf(doc)
    for vu in (1, 5, 10):
        t0 = time.perf_counter()

        def job(_: int) -> float:
            s = time.perf_counter()
            render_resume_pdf(doc)
            return (time.perf_counter() - s) * 1000.0

        with ThreadPoolExecutor(max_workers=vu) as ex:
            lat = list(ex.map(job, range(vu)))
        elapsed = max(0.001, time.perf_counter() - t0)
        print(f"render_resume_pdf | VU={vu:2d} | p50={pct(lat, 50):6.1f} ms | p95={pct(lat, 95):6.1f} ms | wall={elapsed * 1000:6.1f} ms | {vu / elapsed:5.1f} PDFs/s")


def main() -> None:
    env = {
        **os.environ,
        "APP_ENV": "test",
        "JWT_SECRET": "local-bench-only-secret-key-32-chars-min",
        "MONGO_URI": "mongodb://127.0.0.1:27017/placement_mentor_bench_unused",
        "GROQ_API_KEY": "",
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", str(PORT), "--log-level", "warning"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        asyncio.run(run_http_bench())
        run_pdf_cpu_bench()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    main()
