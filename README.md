# AI Placement Mentor

An end-to-end technical interview & placement preparation workspace built with **FastAPI**, **MongoDB**, **Groq OpenAI-compatible inference**, and **vanilla HTML/CSS/JS**. Read curated lessons publicly, launch a **one-click live demo**, or sign in for a personalized weekly prep schedule, 55 company-tagged DSA problems, Socratic AI tutoring, spoken/mock interviews, and searchable PDF resumes.

[Live Application](https://ai-placement-mentor-zo2w.onrender.com/) (click **Try live demo** on `/` or `/login`) · [Architecture](docs/architecture.md) · [Deployment & Free Uptime](docs/deployment.md)

> **60-Second Demo Walkthrough:**
> 1. Click **Try live demo** on `/` (`POST /auth/demo`) to open a pre-seeded workspace via `HttpOnly` cookies.
> 2. Visit **Learning paths** (`/roadmap`) to generate a weekly schedule from your target role, interview date, and weak mastery topics.
> 3. Open **DSA Track** (`/dsa`) to filter 55 problems by pattern, company, and difficulty and run code.
> 4. Open **AI Mentor** (`/mentor`) to debug code Socratically, test Hybrid RAG, and step through live algorithm simulations.
> *(Record a 60-second screen clip via OBS / Loom and link it right here in your portfolio!)

## Screenshots

| Landing & One-Click Demo (`/`) | Workspace & Study Queue (`/dashboard`) |
| :---: | :---: |
| ![Landing page with one-click demo](frontend/screenshots/01-landing.png) | ![Workspace dashboard and study queue](frontend/screenshots/02-dashboard.png) |

| Personalized Weekly Prep Plan (`/roadmap`) | 55-Problem DSA Track (`/dsa`) |
| :---: | :---: |
| ![Personalized weekly placement prep plan](frontend/screenshots/03-prep-plan.png) | ![Company and pattern tagged DSA workbench](frontend/screenshots/04-dsa-track.png) |

| Full-Window AI Mentor (`/mentor`) | Mock & Voice Interviews (`/mock-interview`) |
| :---: | :---: |
| ![AI Mentor chat windows and interactive Simulation Studio](frontend/screenshots/05-ai-mentor.png) | ![Mock and Voice Interview Studio](frontend/screenshots/06-mock-interview.png) |

| ATS Resume Studio (`/resume`) |
| :---: |
| ![Resume builder and searchable A4 PDF preview](frontend/screenshots/07-resume-studio.png) |

## What's Inside

- **Personalized Weekly Prep Plan (`/roadmap`, `POST /prep-plan/generate`):** Takes your target role, interview date, weekly hours, and target companies to schedule weak mastery concepts, prerequisite lessons, DSA problems, mock interviews, and resume reviews—with one-click rescheduling.
- **55-Problem DSA Placement Track (`/dsa`):** Curated problems across 11 core patterns (`Arrays & Hashing`, `Two Pointers`, `Sliding Window`, `Stack & Queue`, `Binary Search`, `Linked List`, `Trees & BST`, `Heaps & Intervals`, `Graphs & Grids`, `Dynamic Programming`, `Greedy & Backtracking`) tagged by company and difficulty.
- **Hybrid Code Execution (`backend/routes/practice.py` + `frontend/js/code-runner.js`):** Supports remote **Piston** (`PISTON_EXECUTE_URL`) and **Judge0 CE** (`JUDGE0_EXECUTE_URL`) for server-verified grading in Python, JS, C++, C, and Java, plus automatic client-side **Pyodide WASM / Web Worker** fallback (`BrowserCodeRunner`) for Python 3 and JavaScript when no remote runner is configured.
- **Safety-Hardened Hybrid RAG Mentor (`/mentor`, `/topic/{slug}`):** Pure-Python `BM25 + character 3-gram cosine` retriever with 26 CS abbreviation expansions, 6-intent routing, quiz answer-key stripping, Socratic debugging hints, pre-LLM input safety, and a streaming `OutputSafetyGuard` over Groq (`openai/gpt-oss-20b` primary, `openai/gpt-oss-120b` fallback).
- **Mock, Spoken & Resume Tools (`/mock-interview`, `/resume`):** Rubric-scored text interviews, consent-gated spoken interviews (`whisper-large-v3-turbo` STT + `canopylabs/orpheus-v1-english` TTS; local-only camera, no emotion/gaze/accent scoring), and two-stage ATS resume generation with selectable A4 PDF export.
- **Security & Cohort Metrics:** `HttpOnly` access + rotating refresh cookies with MongoDB replay detection (`refresh_sessions`), `SafetyMiddleware` rate/origin/header enforcement, and non-PII pilot tracking via `/analytics/cohort-summary` and `scripts/cohort_metrics.py`.

## Quickstart (Local)

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
copy .env.example .env   # Set a 32+ char JWT_SECRET and disposable local MONGO_URI
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000
```

Open <http://localhost:8000> and click **Try live demo** (or sign up). Optional integrations in `.env`:
- `GROQ_API_KEY`: enables live AI Mentor, simulations, mock/spoken interviews, and resume drafting (missing keys fail explicitly).
- `PISTON_EXECUTE_URL` or `JUDGE0_EXECUTE_URL`: enables server-graded code execution across all 5 languages (Python 3 & JS also run locally in-browser).

## Validation

```powershell
.\.venv\Scripts\python.exe -m pytest tests
node --test tests/frontend-smoke.test.js tests/ai-chatbot-smoke.test.js
.\.venv\Scripts\python.exe scripts/check_secrets.py
```

## Documentation

- [Architecture & Request Flow](docs/architecture.md)
- [Deployment, Judge0/Piston & Free Keep-Alive Ping](docs/deployment.md)
- [Curriculum & Importer Workflow](docs/curriculum.md)
- [Mastery Heuristic & Limitations](docs/mastery.md)
- [Spoken Interview Privacy & Setup](docs/spoken-interviews.md)
- [Production Readiness & Roadmap](docs/production-readiness.md)
- [Database Recovery](docs/database-recovery.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE.md)
