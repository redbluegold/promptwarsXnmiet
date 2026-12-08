# StudyOS — Personal Academic Command Center

**Vertical:** Campus Environment (Student Utilities, Academic Assistance & Campus Automation)  
**Live App:** [https://promptwarsxnmiet.vercel.app](https://promptwarsxnmiet.vercel.app)

---

## 1. Problem Statement
Engineering students juggle fragmented academic data across disconnected campus channels: class timetables shared as WhatsApp images/PDFs, exam announcements buried in group chats, and test marks locked inside legacy university ERP portals. Because no single tool connects **deadlines**, **topic mastery**, and **prerequisite dependencies**, students waste study hours revising advanced topics without fixing foundational gaps first.

## 2. Solution
**StudyOS** is a zero-friction academic command center that unifies campus schedules, exam deadlines, and topic mastery into one live workspace powered by **Neon Postgres** and **Gemini 2.5 Flash**:

- **Weekly & Monthly Command Calendar:** Compact, full-width horizontal timetable with week navigation (`< Prev`, `Today`, `Next >`), past-day dimming, category filtering, and interactive deadline completion checkboxes.
- **Interactive Knowledge Graph (`vis-network`):** Cross-subject Directed Acyclic Graph (DAG) starting in a left-to-right hierarchical layout and unlocking free 360° node dragging, zoom clamping, subject filters, and prerequisite chain highlighting.
- **Study Flow Studio (`Mermaid.js`):** Dynamic top-down revision flowcharts per subject highlighting which foundational topic to revise first.
- **Gap Finder & Side-by-Side Comparison:** Automatically flags topics scoring `< 65%` or resting on weak prerequisites, and lets students benchmark any two subjects side by side.
- **Smart Planner & 72h Cram Mode:**
  - `Auto-Plan Week` ranks weak topics by urgency `(100 - score) / days_to_exam` and places non-overlapping 45–55 min study blocks into open timetable slots.
  - `Cram Mode (72h Triage)` isolates only high-weight weak topics tied to exams in the next 72 hours.
- **Multimodal Capture (Zero Manual Typing):**
  - **Telegram Bot (`POST /api/telegram`):** Forward messy group-chat exam notices, upload timetable PDFs/photos, or send `/today` for an IST daily briefing.
  - **Chrome Extension (`studyos-extension/`):** One-click Manifest V3 extension that scrapes structured marks tables—or falls back to Gemini AI extraction on messy portals—and syncs scores directly to Neon Postgres.
  - **In-App PDF/Image Timetable Importer:** Upload any timetable directly from the dashboard.

## 3. Approach & Architecture
```
[ University Portal ] ──(Chrome MV3 Extension)──┐
[ WhatsApp / Telegram ] ──(Telegram Webhook)─────┼──▶ [ FastAPI Serverless (/api/index.py) ] ──▶ [ Neon Postgres ]
[ Web Dashboard UI ] ──(4s Visibility-Aware Poll)┘              │
                                                                ▼
                                                     [ Gemini REST API ]
                                            (2.5-flash → 2.5-flash-lite → 2.0-flash)
```

1. **Multi-Model Gemini Fallback:** Uses a shared `httpx.Client` to cycle across `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemini-2.0-flash`, and `gemini-2.0-flash-lite` on `404/429/500/503` responses for high reliability.
2. **Blank-Slate Architecture:** Starts clean with zero hardcoded mock clutter; all synced data persists in Neon Postgres (`study_subjects`, `study_topics`, `study_deadlines`, `study_schedule_items`, `study_preferences`) with a one-click **Reset Everything** action (`POST /api/reset`).
3. **Efficiency & Security:** GZip response compression, visibility-aware 4s polling (pauses when `document.hidden`), HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`), upload size/MIME validation (`10 MB` cap), and optional Telegram webhook secret verification.

## 4. Technology Stack
- **Frontend:** HTML5, CSS3 (monochrome Linear-inspired UI), Vanilla JavaScript, `vis-network`, `Mermaid.js`
- **Backend:** Python, FastAPI, `httpx`, Pydantic, GZip & CORS Middleware
- **Database:** Neon Serverless Postgres (`psycopg` + `psycopg_pool`)
- **AI Layer:** Google Gemini REST API (`gemini-2.5-flash` / `2.0-flash` fallback chain)
- **Integrations:** Chrome Extension (Manifest V3), Telegram Bot Webhook
- **Deployment & Testing:** Vercel (Static `public/` + Python Serverless `api/index.py`), `pytest`

## 5. Local Setup, Testing & Deployment
1. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```
2. **Configure environment variables (`.env`):**
   ```env
   DATABASE_URL=postgresql://...
   GEMINI_API_KEY=...
   TELEGRAM_BOT_TOKEN=...
   TELEGRAM_WEBHOOK_SECRET=... # optional
   ```
3. **Run automated tests:**
   ```bash
   pytest -v
   ```
4. **Run locally:**
   ```bash
   uvicorn api.index:app --reload
   ```
5. **Load Chrome Extension:** Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** on `studyos-extension/`.

## 6. Assumptions
- Academic mastery scores are normalized on a `0–100` percentage scale (`< 65%` critical, `65–79%` shaky, `80%+` mastered).
- Relative dates in forwarded Telegram messages (e.g., `"this Friday"`, `"tomorrow"`) are resolved using **IST (UTC+5:30)**.
- Uploaded timetable files are PDFs or images (`PNG`, `JPG`, `WEBP`) up to `10 MB`.
