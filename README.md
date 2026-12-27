# AI Placement Mentor

A structured technical interview and placement preparation platform built with **FastAPI**, **MongoDB**, **Groq OpenAI-compatible inference**, and **vanilla HTML/CSS/JavaScript**. Public curriculum lessons, the 55-problem DSA track, interview-grade cheat sheets, and browser-side Python/JS execution work without an account; signing in unlocks mastery tracking, weekly study scheduling, CS fundamentals and HR practice, AI tutoring, hands-free voice-to-voice mock interviews, ATS resume PDFs, and QR-verified evidence reports.

[Live Deployment](https://ai-placement-mentor-zo2w.onrender.com/) · [Architecture](docs/architecture.md) · [Deployment Guide](docs/deployment.md)

## Workspace Modules

| Route | Purpose |
| --- | --- |
| `/` & `/learn` | Public curriculum catalog with an interactive browser Python check |
| `/dashboard` | Study queue with 5/15/45-minute energy filters, mastery tracking, and 3-minute CS refresher |
| `/roadmap` | Weekly placement prep plan built from target role, interview date, and weak `user_mastery` topics |
| `/dsa` | 55 company- and pattern-tagged placement problems with split-pane runner and Socratic nudges |
| `/cheatsheets` | Syntax-highlighted Python, DSA templates, SQL window functions, System Design latencies, and ML reference cards with Copy and Code Workspace links |
| `/fundamentals` | Server-graded OS, DBMS, Computer Networks, and OOP MCQs plus STAR behavioral prompts |
| `/mentor` | Full-window Hybrid RAG AI Mentor with clickable MCQ pills, multi-chat history, and linked Simulation Studio |
| `/mock-interview` | Hands-free Wellfound-style voice-to-voice interview room (Practice Mode & Private / Formal Mode) plus written rubric rounds |
| `/resume` | Resume Studio exporting sanitized, searchable A4 / US Letter PDFs (`POST /resume/export`) |
| `/analytics` | Domain-time horizontal bar chart, skill coverage, spoken transcript delta, and QR-verified evidence PDF |

## Core Capabilities

- **Personalized Weekly Prep Plan (`/roadmap`, `POST /prep-plan/generate`):** Builds a week-by-week study schedule from target role, target interview date, weekly study budget, company tags, and current weak `user_mastery` concepts.
- **55-Problem DSA Track (`/dsa`):** Problems across 11 algorithmic patterns tagged by company and difficulty, validated against reference stdin/stdout suites via [`scripts/validate_dsa.py`](scripts/validate_dsa.py).
- **Hybrid Code Sandbox (`backend/routes/practice.py`, `frontend/js/code-runner.js`):** Executes code via **Piston** (`PISTON_EXECUTE_URL`) or **Judge0 CE** (`JUDGE0_EXECUTE_URL`) across Python, JavaScript, C++, C, and Java, with automatic in-browser **Pyodide WASM / Web Worker** execution (`BrowserCodeRunner`) for Python 3 and JavaScript when no remote runner is configured.
- **CS Fundamentals & HR Behavioral Bank (`/fundamentals`):** Server-graded MCQs across Operating Systems, DBMS, Computer Networks, and OOP (stripping answer keys from `GET` responses) alongside structured STAR behavioral prompts and saved user notes.
- **Safety-Hardened Hybrid RAG Mentor (`/mentor`, `/topic/{slug}`):** Pure-Python `BM25 + character 3-gram cosine` retriever with query normalization, section-level caching (`AI_CACHE_TTL_SECONDS`), per-user daily limits (`AI_DAILY_USER_LIMIT`), pre-LLM safety checks, streaming `OutputSafetyGuard`, clickable MCQ options, and optional free-tier provider failover (`OPENROUTER_API_KEY`, `CEREBRAS_API_KEY`, `MISTRAL_API_KEY`, `GEMINI_API_KEY`).
- **Hands-Free Voice-to-Voice Mock Interviews (`/mock-interview`, `/resume`):** Separate audio/camera capture pipelines, Web Audio silence detection with countdown ring, Groq Whisper STT (`whisper-large-v3-turbo`) + Orpheus TTS (`canopylabs/orpheus-v1-english`), transcript-grounded follow-ups, Practice Mode (optional camera, replay, coaching hints) and Private / Formal Interview Mode (fullscreen guard, zero hints), plus sanitized ReportLab resume PDF exports (`POST /resume/export`).
- **Evidence Reports & Offline Lesson PWA (`/analytics`, `/manifest.webmanifest`, `/sw.js`):** Exports verified progress summaries as PDF (`GET /analytics/readiness-report.pdf`) with QR links to `/verify/{snapshot_id}` and uses a network-first service worker (`placement-mentor-lessons-v3`) for `/static/*` while strictly bypassing private/authenticated routes (`no-store`).
- **Auth, Privacy & Operations:** `HttpOnly` access and rotating refresh cookies with MongoDB replay revocation (`refresh_sessions`), strict security headers and rate limits (`SafetyMiddleware`), `/privacy` and `/terms` pages with self-serve `DELETE /auth/account`, optional `SENTRY_DSN` error hooks, `POST /feedback`, and Atlas M0 storage checks (`scripts/db_maintenance.py`).
- **Optional Standalone Campus Edge Portal ([`integrations/php-edge-portal/`](integrations/php-edge-portal/README.md)):** Zero-dependency PHP 8.1+ Stale-While-Revalidate proxy and SSR catalog/QR-verifier portal for shared Apache/cPanel hosting (completely isolated from the Render Python runtime).

## Local Setup

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
copy .env.example .env
# Configure JWT_SECRET (32+ random characters) and a disposable development MONGO_URI
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000
```

Open <http://localhost:8000>. All core endpoints fail cleanly when optional third-party keys are unset:
- `GROQ_API_KEY` (and optional `OPENROUTER_API_KEY` / `CEREBRAS_API_KEY` / `MISTRAL_API_KEY` / `GEMINI_API_KEY`): AI Mentor, interviews, and resume drafting.
- `PISTON_EXECUTE_URL` or `JUDGE0_EXECUTE_URL`: remote sandbox execution for C++, C, Java, Python, and JavaScript (Python 3 and JavaScript also run in-browser).
- `SENTRY_DSN`: optional error reporting with PII transmission disabled (`send_default_pii=False`).

## Verification

```powershell
.\.venv\Scripts\python.exe -m pytest tests
.\.venv\Scripts\python.exe scripts/validate_dsa.py
node --test tests/frontend-smoke.test.js tests/ai-chatbot-smoke.test.js
.\.venv\Scripts\python.exe scripts/check_secrets.py
```

## Documentation & Governance

- [Architecture & Request Boundaries](docs/architecture.md)
- [Deployment, Judge0/Piston & Maintenance](docs/deployment.md)
- [Curriculum & Importer Workflow](docs/curriculum.md)
- [Mastery Heuristic & Limitations](docs/mastery.md)
- [Spoken Interview Privacy & Setup](docs/spoken-interviews.md)
- [Production Readiness & Roadmap](docs/production-readiness.md)
- [Database Recovery](docs/database-recovery.md)
- [Contributing & DSA Problem PR Guide](CONTRIBUTING.md) · [Security Policy](SECURITY.md) · [License](LICENSE.md)
