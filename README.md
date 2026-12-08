# StudyOS

**Live Demo:** [https://promptwarsxnmiet.vercel.app](https://promptwarsxnmiet.vercel.app)

StudyOS is a low-friction academic dashboard built to eliminate manual study tracking. Instead of copying exam dates and marks by hand, StudyOS pulls deadlines straight from Telegram messages and syncs subject scores directly from college portals via a lightweight Chrome Extension—backing everything with a serverless FastAPI + Neon Postgres pipeline.

---

## Key Features

* **Centralized Academic Dashboard:** Interactive Weekly Overview, Deadlines tracker, Knowledge Graph, Study Flow, Gap Finder, and Compare views.

* **Telegram Bot Capture:** Forward or send any deadline (e.g., `Deadline: Unit Test 2 | Engineering Maths | 2026-12-12`) to the connected Telegram bot and it automatically parses and saves to the live dashboard.

* **One-Click Portal Sync (Chrome Extension):** Extracts subject scores from a college marks portal (testable via `/mock-portal.html`) and pushes them directly to the database.

* **Persistent Serverless Architecture:** Built on Vercel Serverless Functions (FastAPI) and Neon Postgres so data stays synced across sessions without managing a dedicated server.

---

## Tech Stack

| Layer | Technology |

| :--- | :--- |

| **Frontend** | HTML5, CSS3, Vanilla JavaScript (`public/`) |

| **Backend** | Python, FastAPI (`api/index.py`) |

| **Database** | Neon Serverless PostgreSQL |

| **Deployment** | Vercel (Static hosting + Serverless Python runtime) |

| **Integrations** | Telegram Bot API (Webhooks), Chrome Extension (Manifest V3) |

---

## Project Structure

```text

├── api/

│   └── index.py            # FastAPI backend (CRUD, /api/telegram, /api/sync-scores)

├── public/

│   ├── index.html          # Main StudyOS dashboard

│   ├── styles.css          # Dashboard styling

│   ├── app.js              # UI logic + live /api/state hydration

│   ├── data.js             # Default demo dataset

│   └── mock-portal.html    # Mock college marks portal for extension testing

├── studyos-extension/      # Chrome Extension for syncing portal scores

├── requirements.txt        # Python dependencies

└── vercel.json             # API rewrite rules for Vercel
