"""StudyOS — FastAPI + Neon Postgres serverless API."""

from __future__ import annotations

import base64
import hmac
import io
import json
import os
import re
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import httpx
from dotenv import load_dotenv
from fastapi import Body, FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field

try:
    from pypdf import PdfReader

    HAS_PYPDF = True
except Exception:  # pragma: no cover - optional runtime fallback
    PdfReader = None  # type: ignore[assignment]
    HAS_PYPDF = False

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
GEMINI_MODEL = "gemini-2.5-flash"
IST = timezone(timedelta(hours=5, minutes=30))
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
ALLOWED_MIME_TYPES = {"application/pdf", "image/png", "image/jpeg", "image/webp"}

pool: ConnectionPool | None = None
http_client = httpx.Client(timeout=httpx.Timeout(35.0, connect=10.0))

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS study_subjects (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    short_name TEXT NOT NULL,
    credits INTEGER NOT NULL DEFAULT 3,
    color TEXT NOT NULL DEFAULT '#38BDF8'
);

CREATE TABLE IF NOT EXISTS study_topics (
    id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL REFERENCES study_subjects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
    prerequisites JSONB NOT NULL DEFAULT '[]'::jsonb,
    days_to_exam INTEGER,
    est_hours REAL NOT NULL DEFAULT 2.0,
    summary TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS study_deadlines (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subject_id TEXT,
    due_date DATE NOT NULL,
    time_label TEXT NOT NULL DEFAULT '11:59 PM',
    type TEXT NOT NULL,
    weight TEXT NOT NULL DEFAULT '',
    completed BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS study_schedule_items (
    id TEXT PRIMARY KEY,
    day_key TEXT NOT NULL,
    category TEXT NOT NULL,
    time_label TEXT NOT NULL,
    title TEXT NOT NULL,
    subject_id TEXT,
    meta TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS study_preferences (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS telegram_links (
    chat_id BIGINT PRIMARY KEY,
    link_code TEXT NOT NULL,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_context_snapshots (
    link_code TEXT PRIMARY KEY,
    college_hours JSONB NOT NULL DEFAULT '{"start": "09:00", "end": "16:00"}'::jsonb,
    weekly_timetable JSONB NOT NULL DEFAULT '[]'::jsonb,
    subjects JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS telegram_chat_history (
    id BIGSERIAL PRIMARY KEY,
    chat_id BIGINT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS study_attendance (
    id BIGSERIAL PRIMARY KEY,
    link_code TEXT,
    subject TEXT NOT NULL,
    attended INT DEFAULT 0,
    total INT DEFAULT 0,
    percentage REAL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS confidence_logs (
    id BIGSERIAL PRIMARY KEY,
    link_code TEXT NOT NULL,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL,
    confidence INT NOT NULL,
    note TEXT,
    source TEXT DEFAULT 'telegram',
    synced BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS link_code TEXT;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS item_type TEXT DEFAULT 'task';
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS start_time TEXT;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS end_time TEXT;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS has_explicit_time BOOLEAN DEFAULT FALSE;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS cancelled BOOLEAN DEFAULT FALSE;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS conflict_acknowledged BOOLEAN DEFAULT FALSE;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS has_conflict BOOLEAN DEFAULT FALSE;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS conflict_summary TEXT;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS venue TEXT;
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS source_type TEXT DEFAULT 'manual';
ALTER TABLE study_deadlines ADD COLUMN IF NOT EXISTS registration_url TEXT;

ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS link_code TEXT;
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS excluded_dates JSONB DEFAULT '[]'::jsonb;
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS conflict_acknowledged BOOLEAN DEFAULT FALSE;
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS has_conflict BOOLEAN DEFAULT FALSE;
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS conflict_summary TEXT;
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS venue TEXT;
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS source_type TEXT DEFAULT 'manual';
ALTER TABLE study_schedule_items ADD COLUMN IF NOT EXISTS registration_url TEXT;

CREATE INDEX IF NOT EXISTS idx_study_topics_subject_id ON study_topics(subject_id);
CREATE INDEX IF NOT EXISTS idx_study_deadlines_due_date ON study_deadlines(due_date);
CREATE INDEX IF NOT EXISTS idx_study_deadlines_link_code ON study_deadlines(link_code);
CREATE INDEX IF NOT EXISTS idx_study_schedule_day_key ON study_schedule_items(day_key);
CREATE INDEX IF NOT EXISTS idx_study_schedule_link_code ON study_schedule_items(link_code);
CREATE INDEX IF NOT EXISTS idx_telegram_chat_history_chat_id ON telegram_chat_history(chat_id, id DESC);
"""


def get_pool() -> ConnectionPool:
    """Return the active Neon Postgres connection pool or raise 503 if unconfigured."""
    if pool is None:
        raise HTTPException(
            status_code=503,
            detail="DATABASE_URL is not configured. Set your Neon Postgres connection string.",
        )
    return pool


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize Neon Postgres pool and schema on startup, close cleanly on shutdown."""
    global pool
    if DATABASE_URL:
        pool = ConnectionPool(
            conninfo=DATABASE_URL,
            min_size=1,
            max_size=5,
            kwargs={"row_factory": dict_row},
        )
        with pool.connection() as conn:
            conn.execute(SCHEMA_SQL)
            conn.commit()
    try:
        yield
    finally:
        if pool is not None:
            pool.close()
            pool = None
        http_client.close()


app = FastAPI(title="StudyOS API", version="1.0.0", lifespan=lifespan)

app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "OPTIONS"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    """Attach baseline HTTP security headers to all API responses."""
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------
class SubjectIn(BaseModel):
    id: str
    code: str
    name: str
    short_name: str
    credits: int = 3
    color: str = "#38BDF8"


class TopicIn(BaseModel):
    id: str
    subject_id: str
    name: str
    score: int = Field(ge=0, le=100)
    prerequisites: list[str] = Field(default_factory=list)
    days_to_exam: int | None = Field(default=None, ge=1)
    est_hours: float = 2.0
    summary: str = ""


class DeadlineIn(BaseModel):
    id: str
    title: str
    subject_id: str | None = None
    due_date: str
    time_label: str = "11:59 PM"
    type: str = "Assignment"
    weight: str = ""
    completed: bool = False


class DeadlinePatch(BaseModel):
    completed: bool


class ScheduleItemIn(BaseModel):
    id: str
    day_key: str
    category: str
    time_label: str
    title: str
    subject_id: str | None = None
    meta: str = ""


class PreferenceIn(BaseModel):
    value: Any


class ScoreSyncItem(BaseModel):
    subject: str
    topic: str
    score: int = Field(ge=0, le=100)
    days_to_exam: int | None = Field(default=None, ge=1)


class SyncScoresIn(BaseModel):
    scores: list[ScoreSyncItem] = Field(default_factory=list)
    raw_text: str | None = None


DAY_NAME_TO_KEY = {
    "monday": "mon",
    "mon": "mon",
    "tuesday": "tue",
    "tue": "tue",
    "tues": "tue",
    "wednesday": "wed",
    "wed": "wed",
    "thursday": "thu",
    "thu": "thu",
    "thur": "thu",
    "thurs": "thu",
    "friday": "fri",
    "fri": "fri",
    "saturday": "sat",
    "sat": "sat",
    "sunday": "sun",
    "sun": "sun",
}


def _slugify(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", value.strip().lower()).strip("_")
    return cleaned[:40] or "item"


def _parse_gemini_json(text: str) -> Any:
    """Extract and parse raw JSON object or array from Gemini text output."""
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)

    obj_start = cleaned.find("{")
    obj_end = cleaned.rfind("}")
    arr_start = cleaned.find("[")
    arr_end = cleaned.rfind("]")

    # Extract array if '[' precedes '{' (e.g., sync-scores / parse-timetable), else extract object '{...}'
    if arr_start != -1 and arr_end > arr_start and (obj_start == -1 or arr_start < obj_start):
        return json.loads(cleaned[arr_start : arr_end + 1])
    if obj_start != -1 and obj_end > obj_start:
        return json.loads(cleaned[obj_start : obj_end + 1])
    return json.loads(cleaned)


def extract_pdf_text(file_bytes: bytes, layout: bool = False) -> str:
    """Extract embedded text from a digital PDF using pypdf (with layout mode fallback)."""
    if not HAS_PYPDF or PdfReader is None or not file_bytes:
        return ""
    try:
        reader = PdfReader(io.BytesIO(file_bytes))
        chunks: list[str] = []
        for page in reader.pages:
            page_text = ""
            if layout:
                try:
                    page_text = page.extract_text(extraction_mode="layout") or ""
                except Exception:
                    page_text = ""
            if not page_text.strip():
                page_text = page.extract_text() or ""
            if page_text.strip():
                chunks.append(page_text.strip())
        return "\n".join(chunks).strip()
    except Exception:
        return ""


def call_groq_json(
    prompt: str,
    file_bytes: bytes | None = None,
    mime_type: str | None = None,
    response_schema: dict[str, Any] | None = None,
) -> dict | list:
    """Call Groq OpenAI-compatible chat completions endpoint with strict JSON output."""
    groq_key = os.environ.get("GROQ_API_KEY", "").strip()
    if not groq_key:
        raise RuntimeError("GROQ_API_KEY not set")

    url = "https://api.groq.com/openai/v1/chat/completions"
    headers = {
        "Authorization": f"Bearer {groq_key}",
        "Content-Type": "application/json",
    }
    timeout = httpx.Timeout(20.0, connect=8.0)

    if file_bytes and mime_type and mime_type.startswith("image/"):
        b64 = base64.b64encode(file_bytes).decode("utf-8")
        models_to_try = [("qwen/qwen3.8-27b", "none", False)]
        messages: list[dict[str, Any]] = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64}"}},
                ],
            }
        ]
    elif file_bytes is not None:
        raise RuntimeError("Groq only supports text or image inputs")
    elif response_schema is not None:
        models_to_try = [
            ("openai/gpt-oss-20b", "low", True),
            ("qwen/qwen3.8-27b", "none", False),
        ]
        messages = [{"role": "user", "content": prompt}]
    else:
        models_to_try = [
            ("qwen/qwen3.8-27b", "none", False),
            ("openai/gpt-oss-20b", "low", False),
        ]
        messages = [{"role": "user", "content": prompt}]

    last_error = "All Groq models failed"
    for model_name, reasoning_effort, use_schema in models_to_try:
        resp_format: dict[str, Any] = (
            {
                "type": "json_schema",
                "json_schema": {
                    "name": "studyos_action",
                    "strict": True,
                    "schema": response_schema,
                },
            }
            if use_schema and response_schema is not None
            else {"type": "json_object"}
        )
        body: dict[str, Any] = {
            "model": model_name,
            "messages": messages,
            "response_format": resp_format,
            "reasoning_effort": reasoning_effort,
        }
        try:
            resp = http_client.post(url, headers=headers, json=body, timeout=timeout)
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            last_error = f"Timeout/network error on {model_name}: {exc}"
            continue

        if resp.status_code == 404 or resp.status_code == 429 or resp.status_code >= 500:
            last_error = f"HTTP {resp.status_code} on {model_name}: {resp.text[:140]}"
            continue
        if resp.status_code >= 400:
            raise RuntimeError(f"HTTP {resp.status_code} on {model_name}: {resp.text[:140]}")

        content = resp.json()["choices"][0]["message"]["content"]
        return _parse_gemini_json(content)

    raise RuntimeError(last_error)


def call_gemini_json(
    prompt: str,
    file_bytes: bytes | None = None,
    mime_type: str | None = None,
) -> dict | list:
    """Call Gemini REST API across late-2026 Flash models with automatic fallback."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise ValueError("GEMINI_API_KEY is missing")

    suffix = (
        "\n\nReturn ONLY a raw valid JSON array with no markdown or extra text."
        if "JSON array" in prompt
        else "\n\nReturn ONLY a raw valid JSON object with no markdown or extra text."
    )
    parts: list[dict[str, Any]] = [{"text": prompt + suffix}]
    if file_bytes and mime_type:
        parts.append(
            {
                "inlineData": {
                    "mimeType": mime_type,
                    "data": base64.b64encode(file_bytes).decode("utf-8"),
                }
            }
        )

    headers = {"Content-Type": "application/json"}
    params = {"key": api_key}
    request_timeout = httpx.Timeout(25.0, connect=8.0)

    models = [
        "gemini-3.5-flash-lite",
        "gemini-2.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-3.6-flash",
    ]

    last_error = "All Gemini models failed"
    for model in models:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        body: dict[str, Any] = {"contents": [{"parts": parts}]}
        try:
            resp = http_client.post(
                url,
                params=params,
                headers=headers,
                json=body,
                timeout=request_timeout,
            )
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            last_error = f"Timeout/network error on {model}: {exc}"
            continue
        if resp.status_code in (404, 429, 500, 502, 503, 504):
            last_error = f"HTTP {resp.status_code} on {model}: {resp.text[:140]}"
            continue
        if resp.status_code >= 400:
            raise RuntimeError(f"HTTP {resp.status_code} on {model}: {resp.text[:140]}")

        data = resp.json()
        raw_text = data["candidates"][0]["content"]["parts"][0]["text"]
        return _parse_gemini_json(raw_text)

    raise RuntimeError(last_error)


def call_ai_json(
    prompt: str,
    file_bytes: bytes | None = None,
    mime_type: str | None = None,
    response_schema: dict[str, Any] | None = None,
) -> tuple[dict | list, str]:
    """Route AI JSON parsing through Groq and Gemini with explicit provider fallback."""
    is_scanned_pdf = bool(file_bytes and mime_type == "application/pdf")

    if is_scanned_pdf:
        gemini_err = "not attempted"
        try:
            return call_gemini_json(prompt, file_bytes=file_bytes, mime_type=mime_type), "Gemini"
        except Exception as exc:
            gemini_err = f"{type(exc).__name__}: {exc}"
        raise RuntimeError(f"Groq: PDF requires text or image | Gemini: {gemini_err}")

    groq_err = "not attempted"
    try:
        return (
            call_groq_json(
                prompt,
                file_bytes=file_bytes,
                mime_type=mime_type,
                response_schema=response_schema,
            ),
            "Groq",
        )
    except Exception as exc:
        groq_err = f"{type(exc).__name__}: {exc}"

    gemini_err = "not attempted"
    try:
        return call_gemini_json(prompt, file_bytes=file_bytes, mime_type=mime_type), "Gemini"
    except Exception as exc:
        gemini_err = f"{type(exc).__name__}: {exc}"

    raise RuntimeError(f"Groq: {groq_err} | Gemini: {gemini_err}")


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health_check() -> dict[str, Any]:
    """Verify FastAPI service, AI provider readiness, and optional Neon Postgres connectivity."""
    db_status = "unconfigured"
    if pool is not None:
        with pool.connection() as conn:
            conn.execute("SELECT 1")
        db_status = "connected"
    return {
        "status": "ok",
        "database": db_status,
        "version": "ai-v3",
        "has_groq_key": bool(os.environ.get("GROQ_API_KEY", "").strip()),
        "has_gemini_key": bool(os.environ.get("GEMINI_API_KEY", "").strip()),
        "has_pypdf": HAS_PYPDF,
    }


_cached_bot_username: str | None = None


@app.get("/api/telegram-info")
def get_telegram_info() -> dict[str, str]:
    """Return the configured Telegram bot username for 1-click deep linking."""
    global _cached_bot_username
    if _cached_bot_username:
        return {"username": _cached_bot_username}

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        return {"username": ""}

    try:
        resp = http_client.get(f"https://api.telegram.org/bot{token}/getMe", timeout=8.0)
        if resp.status_code == 200:
            username = str((resp.json().get("result") or {}).get("username") or "").strip()
            if username:
                _cached_bot_username = username
                return {"username": username}
    except Exception:
        pass
    return {"username": ""}


@app.get("/api/state")
def get_state(code: str = "") -> dict[str, Any]:
    """Fetch StudyOS records scoped to a user's Telegram link_code."""
    clean_code = code.strip().upper()
    if not clean_code:
        return {
            "linked": False,
            "subjects": [],
            "topics": [],
            "deadlines": [],
            "schedule_items": [],
            "scheduleItems": [],
            "preferences": {},
        }

    db = get_pool()
    with db.connection() as conn:
        link_row = conn.execute(
            "SELECT 1 FROM telegram_links WHERE link_code = %s LIMIT 1",
            (clean_code,),
        ).fetchone()
        linked = bool(link_row)

        subjects = conn.execute("SELECT * FROM study_subjects ORDER BY code").fetchall()
        topics = conn.execute("SELECT * FROM study_topics ORDER BY name").fetchall()
        deadlines = conn.execute(
            "SELECT id, title, subject_id, due_date::text AS due_date, time_label, type, weight, completed, "
            "COALESCE(item_type, 'task') AS item_type, start_time, end_time, COALESCE(has_explicit_time, FALSE) AS has_explicit_time, "
            "COALESCE(cancelled, FALSE) AS cancelled, COALESCE(conflict_acknowledged, FALSE) AS conflict_acknowledged, "
            "COALESCE(has_conflict, FALSE) AS has_conflict, conflict_summary, venue, COALESCE(source_type, 'manual') AS source_type, registration_url "
            "FROM study_deadlines WHERE link_code = %s ORDER BY due_date ASC",
            (clean_code,),
        ).fetchall()
        schedule_items = conn.execute(
            "SELECT * FROM study_schedule_items WHERE link_code = %s",
            (clean_code,),
        ).fetchall()
        attendance = conn.execute(
            "SELECT subject, attended, total, percentage FROM study_attendance WHERE link_code = %s ORDER BY subject ASC",
            (clean_code,),
        ).fetchall()
        confidence_logs = conn.execute(
            "SELECT id, subject, topic, confidence, note, source, created_at::text AS created_at "
            "FROM confidence_logs WHERE link_code = %s ORDER BY id DESC LIMIT 30",
            (clean_code,),
        ).fetchall()
        pref_rows = conn.execute("SELECT key, value FROM study_preferences").fetchall()

    pending_conflicts = [
        d for d in deadlines
        if d.get("has_conflict") and not d.get("conflict_acknowledged") and not d.get("cancelled")
    ]
    preferences = {row["key"]: row["value"] for row in pref_rows}
    return {
        "linked": linked,
        "subjects": subjects,
        "topics": topics,
        "deadlines": deadlines,
        "schedule_items": schedule_items,
        "scheduleItems": schedule_items,
        "attendance": attendance,
        "confidence_logs": confidence_logs,
        "pending_conflicts": pending_conflicts,
        "preferences": preferences,
    }


@app.post("/api/sync-context")
def sync_context_snapshot(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Store opt-in timetable snapshot for a Telegram-linked profile."""
    clean_code = str(payload.get("code") or "").strip().upper()
    if not clean_code:
        return {"status": "ignored", "reason": "missing_code"}

    college_hours = payload.get("college_hours")
    if not isinstance(college_hours, dict):
        college_hours = {"start": "09:00", "end": "16:00"}
    weekly_timetable = payload.get("weekly_timetable")
    if not isinstance(weekly_timetable, list):
        weekly_timetable = []
    subjects = payload.get("subjects")
    if not isinstance(subjects, list):
        subjects = []

    db = get_pool()
    with db.connection() as conn:
        linked = conn.execute(
            "SELECT 1 FROM telegram_links WHERE link_code = %s LIMIT 1",
            (clean_code,),
        ).fetchone()
        if not linked:
            return {"status": "ignored", "reason": "not_linked"}

        conn.execute(
            """
            INSERT INTO user_context_snapshots (link_code, college_hours, weekly_timetable, subjects, updated_at)
            VALUES (%s, %s, %s, %s, NOW())
            ON CONFLICT (link_code) DO UPDATE SET
                college_hours = EXCLUDED.college_hours,
                weekly_timetable = EXCLUDED.weekly_timetable,
                subjects = EXCLUDED.subjects,
                updated_at = NOW()
            """,
            (clean_code, Jsonb(college_hours), Jsonb(weekly_timetable), Jsonb(subjects)),
        )
        conn.commit()
    return {"status": "synced"}


@app.post("/api/reset")
def reset_all_data(payload: dict[str, Any] | None = Body(default=None)) -> dict[str, str]:
    """Delete StudyOS records (scoped by link_code if provided, or all if omitted)."""
    clean_code = str((payload or {}).get("code") or "").strip().upper()
    db = get_pool()
    with db.connection() as conn:
        if clean_code:
            conn.execute(
                "DELETE FROM telegram_chat_history WHERE chat_id IN (SELECT chat_id FROM telegram_links WHERE link_code = %s)",
                (clean_code,),
            )
            conn.execute("DELETE FROM user_context_snapshots WHERE link_code = %s", (clean_code,))
            conn.execute("DELETE FROM confidence_logs WHERE link_code = %s", (clean_code,))
            conn.execute("DELETE FROM study_attendance WHERE link_code = %s", (clean_code,))
            conn.execute("DELETE FROM study_deadlines WHERE link_code = %s", (clean_code,))
            conn.execute("DELETE FROM study_schedule_items WHERE link_code = %s", (clean_code,))
            conn.execute("DELETE FROM telegram_links WHERE link_code = %s", (clean_code,))
        else:
            conn.execute("DELETE FROM telegram_chat_history")
            conn.execute("DELETE FROM user_context_snapshots")
            conn.execute("DELETE FROM confidence_logs")
            conn.execute("DELETE FROM study_attendance")
            conn.execute("DELETE FROM study_deadlines")
            conn.execute("DELETE FROM study_schedule_items")
            conn.execute("DELETE FROM study_topics")
            conn.execute("DELETE FROM study_subjects")
            conn.execute("DELETE FROM study_preferences")
            conn.execute("DELETE FROM telegram_links")
        conn.commit()
    return {"status": "reset"}


@app.post("/api/subjects", status_code=201)
def upsert_subject(payload: SubjectIn) -> dict[str, Any]:
    """Create or update a subject in Neon Postgres."""
    db = get_pool()
    with db.connection() as conn:
        row = conn.execute(
            """
            INSERT INTO study_subjects (id, code, name, short_name, credits, color)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                code = EXCLUDED.code,
                name = EXCLUDED.name,
                short_name = EXCLUDED.short_name,
                credits = EXCLUDED.credits,
                color = EXCLUDED.color
            RETURNING *
            """,
            (
                payload.id,
                payload.code,
                payload.name,
                payload.short_name,
                payload.credits,
                payload.color,
            ),
        ).fetchone()
        conn.commit()
    return row


@app.post("/api/topics", status_code=201)
def upsert_topic(payload: TopicIn) -> dict[str, Any]:
    """Create or update a topic and its mastery score."""
    db = get_pool()
    with db.connection() as conn:
        row = conn.execute(
            """
            INSERT INTO study_topics (id, subject_id, name, score, prerequisites, days_to_exam, est_hours, summary)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                subject_id = EXCLUDED.subject_id,
                name = EXCLUDED.name,
                score = EXCLUDED.score,
                prerequisites = EXCLUDED.prerequisites,
                days_to_exam = EXCLUDED.days_to_exam,
                est_hours = EXCLUDED.est_hours,
                summary = EXCLUDED.summary
            RETURNING *
            """,
            (
                payload.id,
                payload.subject_id,
                payload.name,
                payload.score,
                Jsonb(payload.prerequisites),
                payload.days_to_exam,
                payload.est_hours,
                payload.summary,
            ),
        ).fetchone()
        conn.commit()
    return row


@app.post("/api/deadlines", status_code=201)
def create_deadline(payload: DeadlineIn) -> dict[str, Any]:
    """Create or update a deadline/exam entry."""
    db = get_pool()
    with db.connection() as conn:
        row = conn.execute(
            """
            INSERT INTO study_deadlines (id, title, subject_id, due_date, time_label, type, weight, completed)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                title = EXCLUDED.title,
                subject_id = EXCLUDED.subject_id,
                due_date = EXCLUDED.due_date,
                time_label = EXCLUDED.time_label,
                type = EXCLUDED.type,
                weight = EXCLUDED.weight,
                completed = EXCLUDED.completed
            RETURNING id, title, subject_id, due_date::text AS due_date, time_label, type, weight, completed
            """,
            (
                payload.id,
                payload.title,
                payload.subject_id,
                payload.due_date,
                payload.time_label,
                payload.type,
                payload.weight,
                payload.completed,
            ),
        ).fetchone()
        conn.commit()
    return row


@app.patch("/api/deadlines/{deadline_id}")
def toggle_deadline(deadline_id: str, payload: DeadlinePatch) -> dict[str, Any]:
    """Update a deadline's completion status."""
    db = get_pool()
    with db.connection() as conn:
        row = conn.execute(
            """
            UPDATE study_deadlines
            SET completed = %s
            WHERE id = %s
            RETURNING id, title, subject_id, due_date::text AS due_date, time_label, type, weight, completed
            """,
            (payload.completed, deadline_id),
        ).fetchone()
        conn.commit()
    if row is None:
        raise HTTPException(status_code=404, detail="Deadline not found")
    return row


@app.post("/api/schedule", status_code=201)
def create_schedule_item(payload: ScheduleItemIn) -> dict[str, Any]:
    """Create a class lecture or extracurricular slot."""
    db = get_pool()
    with db.connection() as conn:
        row = conn.execute(
            """
            INSERT INTO study_schedule_items (id, day_key, category, time_label, title, subject_id, meta)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                day_key = EXCLUDED.day_key,
                category = EXCLUDED.category,
                time_label = EXCLUDED.time_label,
                title = EXCLUDED.title,
                subject_id = EXCLUDED.subject_id,
                meta = EXCLUDED.meta
            RETURNING *
            """,
            (
                payload.id,
                payload.day_key,
                payload.category,
                payload.time_label,
                payload.title,
                payload.subject_id,
                payload.meta,
            ),
        ).fetchone()
        conn.commit()
    return row


@app.put("/api/preferences/{key}")
def save_preference(key: str, payload: PreferenceIn) -> dict[str, Any]:
    """Persist planner or UI preferences in Neon Postgres."""
    db = get_pool()
    with db.connection() as conn:
        row = conn.execute(
            """
            INSERT INTO study_preferences (key, value, updated_at)
            VALUES (%s, %s, NOW())
            ON CONFLICT (key) DO UPDATE SET
                value = EXCLUDED.value,
                updated_at = NOW()
            RETURNING key, value
            """,
            (key, Jsonb(payload.value)),
        ).fetchone()
        conn.commit()
    return row


@app.post("/api/sync-scores")
def sync_scores(payload: SyncScoresIn) -> dict[str, Any]:
    """Upsert structured scores or Gemini-extracted raw_text scores into Neon Postgres."""
    db = get_pool()
    items_to_sync: list[ScoreSyncItem] = list(payload.scores)

    if payload.raw_text and payload.raw_text.strip():
        prompt = (
            "Extract all academic subjects, topics, and test scores/percentages from the following messy webpage text. "
            'Return ONLY a valid JSON object: {"scores": [{"subject": "...", "topic": "...", "score": 0, "days_to_exam": 7}]}. '
            "score must be an integer 0-100 (convert fractions like 18/25 to percentage), days_to_exam >= 1 (default 7). "
            "If no scores exist, return {\"scores\": []}.\n\n"
            f"WEBPAGE TEXT:\n{payload.raw_text.strip()[:15000]}"
        )
        try:
            extracted, _provider = call_ai_json(prompt)
            raw_list = extracted.get("scores", []) if isinstance(extracted, dict) else extracted
            if isinstance(raw_list, list):
                for entry in raw_list:
                    if not isinstance(entry, dict):
                        continue
                    subj = str(entry.get("subject") or "").strip()
                    topic = str(entry.get("topic") or "").strip()
                    if not subj or not topic:
                        continue
                    try:
                        score_val = int(round(float(entry.get("score", 0))))
                    except (TypeError, ValueError):
                        continue
                    score_val = max(0, min(100, score_val))
                    try:
                        days_val = max(1, int(entry.get("days_to_exam") or 7))
                    except (TypeError, ValueError):
                        days_val = 7
                    items_to_sync.append(
                        ScoreSyncItem(
                            subject=subj,
                            topic=topic,
                            score=score_val,
                            days_to_exam=days_val,
                        )
                    )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Gemini score extraction failed: {exc}",
            ) from exc

    synced_count = 0

    with db.connection() as conn:
        for item in items_to_sync:
            subj_label = item.subject.strip()
            topic_label = item.topic.strip()
            if not subj_label or not topic_label:
                continue

            existing_subj = conn.execute(
                """
                SELECT id FROM study_subjects
                WHERE LOWER(id) = LOWER(%s)
                   OR LOWER(code) = LOWER(%s)
                   OR LOWER(short_name) = LOWER(%s)
                   OR LOWER(name) = LOWER(%s)
                LIMIT 1
                """,
                (subj_label, subj_label, subj_label, subj_label),
            ).fetchone()

            if existing_subj:
                subject_id = existing_subj["id"]
            else:
                subject_id = f"subj_{_slugify(subj_label)}"
                code = re.sub(r"[^A-Za-z0-9]", "", subj_label)[:8].upper() or "EXT"
                conn.execute(
                    """
                    INSERT INTO study_subjects (id, code, name, short_name)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (subject_id, code, subj_label, subj_label[:20]),
                )

            existing_topic = conn.execute(
                """
                SELECT id FROM study_topics
                WHERE subject_id = %s AND LOWER(name) = LOWER(%s)
                LIMIT 1
                """,
                (subject_id, topic_label),
            ).fetchone()

            topic_id = (
                existing_topic["id"]
                if existing_topic
                else f"topic_{_slugify(subject_id)}_{_slugify(topic_label)}"
            )

            conn.execute(
                """
                INSERT INTO study_topics (id, subject_id, name, score, days_to_exam, summary)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (id) DO UPDATE SET
                    score = EXCLUDED.score,
                    days_to_exam = COALESCE(EXCLUDED.days_to_exam, study_topics.days_to_exam)
                """,
                (
                    topic_id,
                    subject_id,
                    topic_label,
                    item.score,
                    item.days_to_exam,
                    "Synced via Chrome Extension",
                ),
            )
            synced_count += 1

        conn.commit()

    return {"status": "synced", "count": synced_count}


def send_telegram_reply(
    chat_id: int | None,
    text: str,
    reply_markup: dict[str, Any] | None = None,
) -> None:
    """Send a Markdown reply (with optional inline keyboard) back to a Telegram chat."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token or chat_id is None:
        return
    body: dict[str, Any] = {"chat_id": chat_id, "text": text, "parse_mode": "Markdown"}
    if reply_markup is not None:
        body["reply_markup"] = reply_markup
    try:
        http_client.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json=body,
            timeout=5.0,
        )
    except Exception:
        pass


def _answer_callback_query(callback_query_id: str, text: str = "Updated") -> None:
    """Acknowledge a Telegram inline button tap."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token or not callback_query_id:
        return
    try:
        http_client.post(
            f"https://api.telegram.org/bot{token}/answerCallbackQuery",
            json={"callback_query_id": callback_query_id, "text": text},
            timeout=5.0,
        )
    except Exception:
        pass


def _edit_telegram_message(chat_id: int | None, message_id: int | None, text: str) -> None:
    """Update an existing Telegram bot message after inline button selection."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token or chat_id is None or message_id is None:
        return
    try:
        http_client.post(
            f"https://api.telegram.org/bot{token}/editMessageText",
            json={
                "chat_id": chat_id,
                "message_id": message_id,
                "text": text,
                "parse_mode": "Markdown",
            },
            timeout=5.0,
        )
    except Exception:
        pass


_MONTH_MAP = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

_WEEKDAY_MAP = {
    "monday": 0, "mon": 0,
    "tuesday": 1, "tue": 1, "tues": 1,
    "wednesday": 2, "wed": 2,
    "thursday": 3, "thu": 3, "thur": 3, "thurs": 3,
    "friday": 4, "fri": 4,
    "saturday": 5, "sat": 5,
    "sunday": 6, "sun": 6,
}


def _resolve_month_day(month: int, day: int, year_raw: str | None, today_ist: date) -> date | None:
    """Resolve a month/day (with optional year) relative to today_ist."""
    year = int(year_raw) if year_raw else today_ist.year
    try:
        candidate = date(year, month, day)
    except ValueError:
        return None
    if not year_raw and (today_ist - candidate).days > 7:
        try:
            candidate = date(year + 1, month, day)
        except ValueError:
            return None
    return candidate


def _detect_subject_keyword(text: str) -> str:
    """Infer a concise subject label from common academic keywords."""
    low = text.lower()
    if re.search(r"\b(math|maths|calc|calculus|algebra)\b", low):
        return "Maths"
    if re.search(r"\bchem(istry)?\b", low):
        return "Chemistry"
    if re.search(r"\bphys(ics)?\b", low):
        return "Physics"
    if re.search(r"\b(elec\w*|bee|bxe)\b", low):
        return "Electrical"
    if re.search(r"\b(dsa|c\s*prog\w*|python|cs)\b", low):
        return "CS / Programming"
    return "General"


_EVENT_KEYWORDS_RE = re.compile(
    r"\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|presentation|practical|seminar|workshop|club|meeting)\b",
    re.IGNORECASE,
)
_TASK_KEYWORDS_RE = re.compile(
    r"\b(assignment|submission|submit|journal|homework|hw|form|upload|record)\b",
    re.IGNORECASE,
)


def _classify_item_type(title: str, explicit_type: Any = None) -> str:
    """Classify an item as 'event' (test/exam/viva/etc.) or 'task' (assignment/submission)."""
    if isinstance(explicit_type, str) and explicit_type.strip().lower() in {"event", "task"}:
        return explicit_type.strip().lower()
    if _EVENT_KEYWORDS_RE.search(title):
        return "event"
    if _TASK_KEYWORDS_RE.search(title):
        return "task"
    return "task"


def _to_24h(hour: int, minute: int, meridiem: str | None) -> str | None:
    """Convert 12h/24h hour+minute+am/pm into HH:MM 24h string."""
    if meridiem:
        mer = meridiem.lower()
        if hour < 1 or hour > 12 or minute < 0 or minute > 59:
            return None
        if mer == "am":
            hour = 0 if hour == 12 else hour
        elif mer == "pm":
            hour = 12 if hour == 12 else hour + 12
    elif hour < 0 or hour > 23 or minute < 0 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def _add_one_hour_24h(hhmm: str) -> str:
    """Return HH:MM + 1 hour, capped at 23:59."""
    h, m = map(int, hhmm.split(":"))
    total = min(23 * 60 + 59, h * 60 + m + 60)
    return f"{total // 60:02d}:{total % 60:02d}"


def _parse_explicit_times(text: str) -> tuple[str | None, str | None, bool]:
    """Extract explicit start/end HH:MM 24h times or morning/afternoon windows from text."""
    # 1. Explicit range: "10:00-11:00", "10:00–11:30", "2pm - 4pm", "10.30am to 11.30am"
    range_m = re.search(
        r"\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:-|–|to)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b",
        text,
        re.IGNORECASE,
    )
    if range_m:
        h1, m1, mer1, h2, m2, mer2 = range_m.groups()
        # Require at least one colon or meridiem so plain numbers like "1-2" don't false-trigger
        if m1 or m2 or mer1 or mer2:
            eff_mer1 = mer1 or mer2
            s_t = _to_24h(int(h1), int(m1 or 0), eff_mer1)
            e_t = _to_24h(int(h2), int(m2 or 0), mer2 or mer1)
            if s_t and e_t and s_t < e_t:
                return s_t, e_t, True

    # 2. Single explicit time: "at 2pm", "2:30 pm", "14:00"
    single_m = re.search(
        r"\b(?:at\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b|\b(?:at\s+)(\d{1,2}):(\d{2})\b",
        text,
        re.IGNORECASE,
    )
    if single_m:
        if single_m.group(1):
            s_t = _to_24h(int(single_m.group(1)), int(single_m.group(2) or 0), single_m.group(3))
        else:
            s_t = _to_24h(int(single_m.group(4)), int(single_m.group(5)), None)
        if s_t:
            return s_t, _add_one_hour_24h(s_t), True

    # 3. Morning / afternoon window keywords
    low = text.lower()
    if re.search(r"\bmorning\b", low):
        return "09:00", "12:00", True
    if re.search(r"\bafternoon\b", low):
        return "13:00", "16:00", True

    return None, None, False


def _extract_date_from_text(text: str, today_ist: date) -> date | None:
    """Extract a calendar date from ISO, natural month/day, numeric, or relative text."""
    raw = str(text or "").strip()
    if not raw or raw.lower() in {"null", "none", "n/a"}:
        return None
    low = raw.lower()

    # 1. Explicit ISO date: YYYY-MM-DD (also handles trailing T... timestamp)
    iso_m = re.search(r"\b(\d{4})-(\d{1,2})-(\d{1,2})(?:[tT\s].*)?\b", raw)
    if iso_m:
        try:
            return date(int(iso_m.group(1)), int(iso_m.group(2)), int(iso_m.group(3)))
        except ValueError:
            pass

    # 2. Day + Month (+ optional Year): "25th December", "25 Dec", "27th dec 2026"
    dm_m = re.search(
        r"\b(\d{1,2})(?:st|nd|rd|th)?\s+"
        r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
        r"sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
        r"(?:\s*,?\s*(\d{4}))?\b",
        low,
    )
    if dm_m:
        resolved = _resolve_month_day(
            _MONTH_MAP[dm_m.group(2)],
            int(dm_m.group(1)),
            dm_m.group(3),
            today_ist,
        )
        if resolved:
            return resolved

    # 3. Month + Day (+ optional Year): "Dec 25", "December 25th, 2026"
    md_m = re.search(
        r"\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
        r"sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+"
        r"(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b",
        low,
    )
    if md_m:
        resolved = _resolve_month_day(
            _MONTH_MAP[md_m.group(1)],
            int(md_m.group(2)),
            md_m.group(3),
            today_ist,
        )
        if resolved:
            return resolved

    # 4. Numeric DD/MM or DD-MM-YYYY
    num_m = re.search(r"\b(\d{1,2})[/\-](\d{1,2})(?:[/\-](\d{2,4}))?\b", raw)
    if num_m:
        d_val = int(num_m.group(1))
        m_val = int(num_m.group(2))
        y_raw = num_m.group(3)
        if y_raw and len(y_raw) == 2:
            y_raw = f"20{y_raw}"
        if 1 <= m_val <= 12 and 1 <= d_val <= 31:
            resolved = _resolve_month_day(m_val, d_val, y_raw, today_ist)
            if resolved:
                return resolved

    # 5. Relative keywords: day after tomorrow, tomorrow, today, next <weekday>
    if "day after tomorrow" in low:
        return today_ist + timedelta(days=2)
    if "tomorrow" in low:
        return today_ist + timedelta(days=1)
    if "today" in low:
        return today_ist

    wd_m = re.search(
        r"\b(?:next|this)\s+(monday|mon|tuesday|tues?|wednesday|wed|thursday|thu(?:r|rs)?|"
        r"friday|fri|saturday|sat|sunday|sun)\b",
        low,
    )
    if wd_m:
        target_wd = _WEEKDAY_MAP[wd_m.group(1)]
        delta = (target_wd - today_ist.weekday()) % 7
        if delta == 0:
            delta = 7
        return today_ist + timedelta(days=delta)

    return None


def _normalize_due_date(raw_date: str, today_ist: date) -> str:
    """Normalize a date string to YYYY-MM-DD anchored to today_ist, or '' if invalid/empty."""
    cleaned = str(raw_date or "").strip()
    if not cleaned or cleaned.lower() in {"null", "none", "n/a"}:
        return ""
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}[tT].*", cleaned):
        cleaned = cleaned[:10]
    parsed = _extract_date_from_text(cleaned, today_ist)
    return parsed.isoformat() if parsed else ""


def smart_fallback_deadline(text: str, today_ist: date) -> dict[str, Any]:
    """Deterministic regex date, time, item_type, and subject parser anchored to IST today."""
    cleaned = re.sub(r"^deadline\s*:\s*", "", text, flags=re.IGNORECASE).strip()
    pipe_subject: str | None = None
    if "|" in cleaned:
        parts = [p.strip() for p in cleaned.split("|") if p.strip()]
        if parts:
            cleaned = parts[0]
        if len(parts) >= 2 and not re.search(r"\d{4}-\d{2}-\d{2}", parts[1]):
            pipe_subject = parts[1]

    due_date_obj = _extract_date_from_text(text, today_ist) or (today_ist + timedelta(days=3))

    subject = pipe_subject or _detect_subject_keyword(text)
    title_clean = re.sub(r"\b\d{4}-\d{2}-\d{2}\b", "", cleaned).strip(" -|:,")
    final_title = (title_clean or "Telegram Task")[:120]
    item_type = _classify_item_type(text)
    start_time, end_time, has_explicit_time = _parse_explicit_times(text)
    return {
        "title": final_title,
        "subject": subject,
        "due_date": due_date_obj.isoformat(),
        "item_type": item_type,
        "start_time": start_time,
        "end_time": end_time,
        "has_explicit_time": has_explicit_time,
    }


def _download_telegram_file(file_id: str) -> bytes:
    """Resolve file_path via Telegram getFile and download the raw bytes."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        raise ValueError("TELEGRAM_BOT_TOKEN is missing")

    meta_resp = http_client.get(
        f"https://api.telegram.org/bot{token}/getFile",
        params={"file_id": file_id},
        timeout=10.0,
    )
    meta_resp.raise_for_status()
    file_path = meta_resp.json()["result"]["file_path"]

    dl_resp = http_client.get(
        f"https://api.telegram.org/file/bot{token}/{file_path}",
        timeout=20.0,
    )
    dl_resp.raise_for_status()
    return dl_resp.content


def _resolve_subject_id(conn: Any, subject_hint: str | None) -> str | None:
    if not subject_hint:
        return None
    row = conn.execute(
        """
        SELECT id FROM study_subjects
        WHERE LOWER(id) = LOWER(%s)
           OR LOWER(code) = LOWER(%s)
           OR LOWER(short_name) = LOWER(%s)
           OR LOWER(name) = LOWER(%s)
        LIMIT 1
        """,
        (subject_hint, subject_hint, subject_hint, subject_hint),
    ).fetchone()
    return row["id"] if row else None


STUDYOS_ACTION_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "action": {"type": "string", "enum": ["create", "update", "cancel", "delete", "query", "log_confidence"]},
        "target_id": {"type": ["string", "null"]},
        "title": {"type": ["string", "null"]},
        "subject": {"type": ["string", "null"]},
        "item_type": {"type": ["string", "null"], "enum": ["event", "task", None]},
        "date": {"type": ["string", "null"]},
        "start_time": {"type": ["string", "null"]},
        "end_time": {"type": ["string", "null"]},
        "has_explicit_time": {"type": "boolean"},
        "confidence": {"type": ["integer", "null"]},
        "note": {"type": ["string", "null"]},
        "inferred_from": {"type": ["string", "null"]},
        "needs_clarification": {"type": "boolean"},
        "clarification_options": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "label": {"type": "string"},
                    "start_time": {"type": "string"},
                    "end_time": {"type": "string"},
                },
                "required": ["label", "start_time", "end_time"],
            },
        },
        "reply_text": {"type": ["string", "null"]},
        "schedule_items": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "title": {"type": "string"},
                    "day": {"type": "string"},
                    "start_time": {"type": "string"},
                    "end_time": {"type": "string"},
                },
                "required": ["title", "day", "start_time", "end_time"],
            },
        },
        "exams": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "title": {"type": "string"},
                    "subject": {"type": "string"},
                    "due_date": {"type": "string"},
                    "item_type": {"type": "string", "enum": ["event", "task"]},
                    "start_time": {"type": ["string", "null"]},
                    "end_time": {"type": ["string", "null"]},
                    "has_explicit_time": {"type": "boolean"},
                },
                "required": [
                    "title", "subject", "due_date", "item_type",
                    "start_time", "end_time", "has_explicit_time",
                ],
            },
        },
    },
    "required": [
        "action", "target_id", "title", "subject", "item_type", "date",
        "start_time", "end_time", "has_explicit_time", "confidence", "note", "inferred_from",
        "needs_clarification", "clarification_options", "reply_text",
        "schedule_items", "exams",
    ],
}


def _build_telegram_context(
    conn: Any,
    chat_id: int,
    link_code: str,
    now_ist: datetime,
) -> dict[str, Any]:
    """Assemble compact context packet (IST time, timetable snapshot, upcoming items, recent chat)."""
    today_ist = now_ist.date()
    horizon_end = today_ist + timedelta(days=21)

    snap = conn.execute(
        "SELECT college_hours, weekly_timetable, subjects FROM user_context_snapshots WHERE link_code = %s LIMIT 1",
        (link_code,),
    ).fetchone()

    college_hours = (snap or {}).get("college_hours") or {"start": "09:00", "end": "16:00"}
    weekly_timetable = (snap or {}).get("weekly_timetable") or []
    subjects = (snap or {}).get("subjects") or []

    dl_rows = conn.execute(
        """
        SELECT id, title, due_date::text AS date, start_time, end_time, time_label,
               COALESCE(item_type, 'task') AS item_type, COALESCE(cancelled, FALSE) AS cancelled
        FROM study_deadlines
        WHERE link_code = %s AND COALESCE(cancelled, FALSE) = FALSE
          AND due_date >= %s AND due_date <= %s
        ORDER BY due_date ASC
        LIMIT 30
        """,
        (link_code, today_ist.isoformat(), horizon_end.isoformat()),
    ).fetchall()

    sched_rows = conn.execute(
        "SELECT id, day_key, category, time_label, title FROM study_schedule_items WHERE link_code = %s LIMIT 40",
        (link_code,),
    ).fetchall()

    chat_rows = conn.execute(
        """
        SELECT role, content FROM telegram_chat_history
        WHERE chat_id = %s
        ORDER BY id DESC
        LIMIT 6
        """,
        (chat_id,),
    ).fetchall()
    recent_chat = [{"role": r["role"], "content": r["content"]} for r in reversed(chat_rows)]

    return {
        "today_ist": {
            "date": today_ist.isoformat(),
            "weekday": now_ist.strftime("%A"),
            "time": now_ist.strftime("%H:%M"),
        },
        "college_hours": college_hours,
        "weekly_timetable": weekly_timetable if weekly_timetable else sched_rows,
        "subjects": subjects,
        "upcoming_items": dl_rows,
        "recent_chat": recent_chat,
    }


def _save_chat_turn(conn: Any, chat_id: int | None, user_text: str, assistant_text: str) -> None:
    """Persist user/assistant messages and trim per chat_id to the latest 12 rows."""
    if chat_id is None:
        return
    if user_text:
        conn.execute(
            "INSERT INTO telegram_chat_history (chat_id, role, content) VALUES (%s, %s, %s)",
            (chat_id, "user", user_text[:800]),
        )
    if assistant_text:
        conn.execute(
            "INSERT INTO telegram_chat_history (chat_id, role, content) VALUES (%s, %s, %s)",
            (chat_id, "assistant", assistant_text[:800]),
        )
    conn.execute(
        """
        DELETE FROM telegram_chat_history
        WHERE chat_id = %s
          AND id NOT IN (
              SELECT id FROM telegram_chat_history
              WHERE chat_id = %s
              ORDER BY id DESC
              LIMIT 12
          )
        """,
        (chat_id, chat_id),
    )


@app.post("/api/telegram")
def telegram_webhook(
    payload: dict[str, Any],
    x_telegram_bot_api_secret_token: str | None = Header(default=None),
) -> dict[str, bool]:
    """Handle Telegram pairing, /today, inline callbacks, and context-aware AI scheduling."""
    expected_secret = os.environ.get("TELEGRAM_WEBHOOK_SECRET", "").strip()
    if expected_secret:
        if not x_telegram_bot_api_secret_token or not hmac.compare_digest(
            x_telegram_bot_api_secret_token, expected_secret
        ):
            raise HTTPException(status_code=403, detail="Invalid Telegram webhook secret.")

    # 0. Handle inline keyboard button taps (callback_query: slot:<item_id>:<HH:MM>:<HH:MM>)
    cb = payload.get("callback_query")
    if isinstance(cb, dict):
        cb_id = str(cb.get("id") or "")
        cb_data = str(cb.get("data") or "").strip()
        cb_msg = cb.get("message") or {}
        cb_chat_id = (cb_msg.get("chat") or {}).get("id")
        cb_msg_id = cb_msg.get("message_id")

        slot_m = re.fullmatch(r"slot:([^:]+):(\d{2}:\d{2}):(\d{2}:\d{2})", cb_data)
        fix_m = re.fullmatch(r"fixgap:(\d+)", cb_data)
        if slot_m and cb_chat_id is not None:
            item_id, s_time, e_time = slot_m.groups()
            db = get_pool()
            updated_row = None
            with db.connection() as conn:
                link_row = conn.execute(
                    "SELECT link_code FROM telegram_links WHERE chat_id = %s",
                    (cb_chat_id,),
                ).fetchone()
                if link_row:
                    updated_row = conn.execute(
                        """
                        UPDATE study_deadlines
                        SET start_time = %s, end_time = %s, has_explicit_time = TRUE, time_label = %s
                        WHERE id = %s AND link_code = %s
                        RETURNING title, due_date::text AS due_date
                        """,
                        (s_time, e_time, f"{s_time}–{e_time}", item_id, link_row["link_code"]),
                    ).fetchone()
                    conn.commit()
            _answer_callback_query(cb_id, f"Set to {s_time}–{e_time}")
            if updated_row:
                _edit_telegram_message(
                    cb_chat_id,
                    cb_msg_id,
                    f"✅ Confirmed *{updated_row['title']}* on *{updated_row['due_date']}* at `{s_time}–{e_time}`.",
                )
        elif fix_m and cb_chat_id is not None:
            log_id = int(fix_m.group(1))
            db = get_pool()
            now_ist_cb = datetime.now(IST)
            today_iso = now_ist_cb.date().isoformat()
            scheduled_info = None
            with db.connection() as conn:
                link_row = conn.execute(
                    "SELECT link_code FROM telegram_links WHERE chat_id = %s",
                    (cb_chat_id,),
                ).fetchone()
                if link_row:
                    l_code = link_row["link_code"]
                    log_row = conn.execute(
                        "SELECT subject, topic FROM confidence_logs WHERE id = %s AND link_code = %s",
                        (log_id, l_code),
                    ).fetchone()
                    if log_row:
                        snap = conn.execute(
                            "SELECT college_hours FROM user_context_snapshots WHERE link_code = %s LIMIT 1",
                            (l_code,),
                        ).fetchone()
                        c_end = ((snap or {}).get("college_hours") or {}).get("end") or "16:00"
                        c_end_m = _hhmm_to_mins(c_end) or (16 * 60)
                        now_m = now_ist_cb.hour * 60 + now_ist_cb.minute + 15
                        start_m = max(c_end_m + 30, now_m, 17 * 60)
                        start_m = min(start_m, 22 * 60)
                        end_m = start_m + 30
                        s_t = f"{start_m // 60:02d}:{start_m % 60:02d}"
                        e_t = f"{end_m // 60:02d}:{end_m % 60:02d}"
                        study_title = f"Fix Gap: {log_row['topic']}"[:120]
                        conn.execute(
                            """
                            INSERT INTO study_deadlines (
                                id, title, subject_id, due_date, time_label, type, weight, completed, link_code,
                                item_type, start_time, end_time, has_explicit_time, source_type
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            """,
                            (
                                f"dl_fix_{uuid4().hex[:8]}",
                                study_title,
                                None,
                                today_iso,
                                f"{s_t}–{e_t}",
                                "STUDY",
                                log_row["subject"],
                                False,
                                l_code,
                                "event",
                                s_t,
                                e_t,
                                True,
                                "confidence_fix",
                            ),
                        )
                        conn.commit()
                        scheduled_info = (log_row["topic"], log_row["subject"], today_iso, s_t, e_t)
            _answer_callback_query(cb_id, "Scheduled 30m study fix!")
            if scheduled_info:
                tp, sb, dt, st, et = scheduled_info
                _edit_telegram_message(
                    cb_chat_id,
                    cb_msg_id,
                    f"✅ Scheduled 30m fix tonight for *{tp}* ({sb}) on *{dt}* at `{st}–{et}`.",
                )
        else:
            _answer_callback_query(cb_id, "Done")
        return {"ok": True}

    message = payload.get("message") or payload.get("edited_message") or {}
    text = (message.get("text") or "").strip()
    caption = (message.get("caption") or "").strip()
    document = message.get("document")
    photos = message.get("photo")
    chat_id = (message.get("chat") or {}).get("id")

    now_ist = datetime.now(IST)
    today_ist = now_ist.date()

    # 1. Handle /start <CODE> or /connect <CODE> pairing
    pair_match = re.match(r"^/(?:start|connect)(?:@\w+)?\s+([A-Za-z0-9_-]{4,32})$", text, re.IGNORECASE)
    if pair_match and chat_id is not None:
        link_code = pair_match.group(1).strip().upper()
        db = get_pool()
        with db.connection() as conn:
            conn.execute(
                """
                INSERT INTO telegram_links (chat_id, link_code)
                VALUES (%s, %s)
                ON CONFLICT (chat_id) DO UPDATE SET
                    link_code = EXCLUDED.link_code,
                    linked_at = NOW()
                """,
                (chat_id, link_code),
            )
            conn.commit()
        send_telegram_reply(
            chat_id,
            "✅ Connected to your StudyOS profile! Forward any deadline, exam schedule, or timetable PDF/photo here and it will sync only to your dashboard.",
        )
        return {"ok": True}

    # 2. Handle plain /start (no code)
    if text.lower().startswith("/start"):
        send_telegram_reply(
            chat_id,
            "👋 Welcome to StudyOS! Click 'Connect Telegram' on your StudyOS dashboard to get your personal pairing link or /connect code.",
        )
        return {"ok": True}

    # Ignore other slash commands except /today
    if text.startswith("/") and not text.lower().startswith("/today"):
        return {"ok": True}

    # 3. Require a linked StudyOS profile for /today, messages, and file uploads
    db = get_pool()
    user_link_code: str | None = None
    if chat_id is not None:
        with db.connection() as conn:
            link_row = conn.execute(
                "SELECT link_code FROM telegram_links WHERE chat_id = %s",
                (chat_id,),
            ).fetchone()
            if link_row:
                user_link_code = link_row["link_code"]

    if not user_link_code:
        send_telegram_reply(
            chat_id,
            "⚠️ Your Telegram isn't connected to a StudyOS profile yet. Click 'Connect Telegram' on your dashboard and send your /connect code first.",
        )
        return {"ok": True}

    # 4. /today command (scoped to user_link_code)
    if text.lower().startswith("/today"):
        day_key = now_ist.strftime("%a").lower()[:3]
        day_name = now_ist.strftime("%A, %b %d")

        with db.connection() as conn:
            classes = conn.execute(
                """
                SELECT title, time_label FROM study_schedule_items
                WHERE day_key = %s AND link_code = %s
                ORDER BY time_label ASC
                """,
                (day_key, user_link_code),
            ).fetchall()

            deadlines = conn.execute(
                """
                SELECT title, due_date::text AS due_date
                FROM study_deadlines
                WHERE completed = FALSE AND due_date >= %s AND link_code = %s
                ORDER BY due_date ASC
                LIMIT 3
                """,
                (today_ist.isoformat(), user_link_code),
            ).fetchall()

            weakest = conn.execute(
                """
                SELECT t.name, t.score, s.code
                FROM study_topics t
                LEFT JOIN study_subjects s ON s.id = t.subject_id
                ORDER BY t.score ASC
                LIMIT 1
                """
            ).fetchone()

        lines = [f"📅 *StudyOS Today ({day_name})*", ""]

        lines.append("*Today's Classes:*")
        if classes:
            for c in classes:
                lines.append(f"• `{c['time_label']}` — {c['title']}")
        else:
            lines.append("• No synced classes scheduled today")

        lines.append("")
        lines.append("*Next Deadlines:*")
        if deadlines:
            for d in deadlines:
                lines.append(f"• `{d['due_date']}` — {d['title']}")
        else:
            lines.append("• No upcoming deadlines")

        lines.append("")
        lines.append("*Weakest Topic to Revise:*")
        if weakest:
            code_prefix = f"{weakest['code']} • " if weakest.get("code") else ""
            lines.append(f"• {code_prefix}*{weakest['name']}* ({weakest['score']}%)")
        else:
            lines.append("• No topics synced yet")

        send_telegram_reply(chat_id, "\n".join(lines))
        return {"ok": True}

    # 3. Determine if media (PDF/Photo) or text message
    file_bytes: bytes | None = None
    mime_type: str | None = None

    if isinstance(document, dict) and document.get("file_id"):
        try:
            file_bytes = _download_telegram_file(document["file_id"])
            mime_type = document.get("mime_type") or "application/pdf"
        except Exception as e:
            print("TELEGRAM FILE ERROR:", repr(e))
            send_telegram_reply(chat_id, f"⚠️ Could not download file: {str(e)[:80]}")
            return {"ok": True}
    elif isinstance(photos, list) and photos:
        try:
            file_id = photos[-1]["file_id"]
            file_bytes = _download_telegram_file(file_id)
            mime_type = "image/jpeg"
        except Exception as e:
            print("TELEGRAM PHOTO ERROR:", repr(e))
            send_telegram_reply(chat_id, f"⚠️ Could not download photo: {str(e)[:80]}")
            return {"ok": True}

    combined_text = text or caption
    if file_bytes and mime_type == "application/pdf":
        pdf_text = extract_pdf_text(file_bytes)
        if len(pdf_text.strip()) >= 30:
            combined_text = f"{combined_text}\n\n{pdf_text}".strip() if combined_text else pdf_text
            file_bytes = None
            mime_type = None

    if not file_bytes and not combined_text:
        return {"ok": True}

    # 4. Assemble dynamic context packet and call context-aware AI planner
    schedule_items: list[dict[str, Any]] = []
    exams: list[dict[str, Any]] = []
    provider_label = "Groq"
    parsed_obj: dict[str, Any] | None = None

    with db.connection() as conn:
        context_packet = _build_telegram_context(conn, chat_id, user_link_code, now_ist) if chat_id is not None else {}

    try:
        prompt = (
            "You are StudyOS, a context-aware academic schedule assistant. "
            "Use the provided CONTEXT JSON to interpret the user's message or document accurately.\n\n"
            f"CONTEXT JSON:\n{json.dumps(context_packet, ensure_ascii=False)}\n\n"
            "REASONING RULES:\n"
            "1. Resolve relative dates, 'next lab', 'after lunch', or 'that test' using today_ist, weekly_timetable, upcoming_items, and recent_chat.\n"
            "2. Distinguish events (test, class test, exam, quiz, mid-sem, end-sem, viva, practical, presentation, seminar, workshop, club) -> item_type='event' "
            "from tasks/submissions (assignment, journal, homework, form, upload) -> item_type='task'.\n"
            "3. When an event has NO explicit time in the message, check weekly_timetable for that weekday:\n"
            "   - If ONE matching subject/type block exists (prefer lab/practical for practicals/vivas, lecture for tests/exams), use its start_time/end_time, set has_explicit_time=true, and explain in inferred_from.\n"
            "   - If MULTIPLE plausible blocks exist (e.g., lecture and lab for the same subject), set needs_clarification=true, provide up to 3 clarification_options ({label, start_time, end_time}), and use college_hours as initial fallback.\n"
            "   - If NO matching block exists, set start_time=null, end_time=null, has_explicit_time=false (inherits college_hours).\n"
            "4. Untimed tasks default to 23:59 (has_explicit_time=false) unless tied to a class.\n"
            "5. Choose action carefully: 'create' (new single item or bulk schedule_items/exams), 'update' (reschedule/change time of an existing upcoming_items entry by target_id), "
            "'cancel' (cancel an occurrence by target_id on date), 'delete' (remove by target_id), 'query' (answer schedule questions in reply_text without DB writes), "
            "or 'log_confidence' (when user expresses confusion, difficulty, or confidence about a lecture/topic, e.g. 'didn't understand three-phase AC in today's lecture' or 'nailed matrices').\n"
            "6. For action='log_confidence', infer subject (check weekly_timetable for today's classes if user says 'today's lecture' or 'last class'), topic (in title), "
            "confidence (integer 1=totally lost, 2=shaky, 3=okay, 4=good, 5=solid), and short note.\n"
            "Return ONLY a valid JSON matching the schema."
        )
        if combined_text:
            prompt += f"\n\nUSER INPUT:\n{combined_text[:15000]}"

        parsed, provider_label = call_ai_json(
            prompt,
            file_bytes=file_bytes,
            mime_type=mime_type,
            response_schema=STUDYOS_ACTION_SCHEMA if not file_bytes else None,
        )
        if isinstance(parsed, dict):
            parsed_obj = parsed
            if isinstance(parsed.get("schedule_items"), list):
                schedule_items = parsed["schedule_items"]
            if isinstance(parsed.get("exams"), list):
                exams = parsed["exams"]
    except Exception as e:
        print("AI PARSE ERROR:", repr(e))
        if not file_bytes and combined_text:
            fb = smart_fallback_deadline(combined_text, today_ist)
            parsed_obj = {
                "action": "create",
                "target_id": None,
                "title": fb["title"],
                "subject": fb["subject"],
                "item_type": fb["item_type"],
                "date": fb["due_date"],
                "start_time": fb["start_time"],
                "end_time": fb["end_time"],
                "has_explicit_time": fb["has_explicit_time"],
                "inferred_from": None,
                "needs_clarification": False,
                "clarification_options": [],
                "reply_text": None,
                "schedule_items": [],
                "exams": [],
            }
            provider_label = "Smart Date Parser (AI unavailable)"
        else:
            err_reply = f"⚠️ Could not parse uploaded file ({str(e)[:120]})"
            send_telegram_reply(chat_id, err_reply)
            return {"ok": True}

    saved_classes = 0
    saved_exams: list[tuple[str, str, str, str]] = []
    duplicate_exams: list[tuple[str, str]] = []
    clarification_markup: dict[str, Any] | None = None
    bot_reply_text: str | None = None

    action = str((parsed_obj or {}).get("action") or "create").strip().lower()
    target_id = (parsed_obj or {}).get("target_id")

    with db.connection() as conn:
        # Handle natural-language confidence logging
        if action == "log_confidence":
            conf_subj = str((parsed_obj or {}).get("subject") or "General").strip()
            conf_topic = str((parsed_obj or {}).get("title") or combined_text or "Topic").strip()[:120]
            try:
                conf_val = max(1, min(5, int((parsed_obj or {}).get("confidence") or 2)))
            except (TypeError, ValueError):
                conf_val = 2
            conf_note = str((parsed_obj or {}).get("note") or combined_text or "").strip()[:300]

            log_row = conn.execute(
                """
                INSERT INTO confidence_logs (link_code, subject, topic, confidence, note, source)
                VALUES (%s, %s, %s, %s, %s, 'telegram')
                RETURNING id
                """,
                (user_link_code, conf_subj, conf_topic, conf_val, conf_note),
            ).fetchone()
            log_id = log_row["id"] if log_row else None

            if conf_val <= 2:
                bot_reply_text = (
                    f"📌 Logged low confidence ({conf_val}/5) for *{conf_topic}* ({conf_subj}). Flagged in your Gap Finder."
                )
                if log_id is not None:
                    clarification_markup = {
                        "inline_keyboard": [
                            [
                                {
                                    "text": "Schedule 30m Fix Tonight",
                                    "callback_data": f"fixgap:{log_id}",
                                }
                            ]
                        ]
                    }
            else:
                bot_reply_text = f"✅ Logged confidence ({conf_val}/5) for *{conf_topic}* ({conf_subj})."

            _save_chat_turn(conn, chat_id, combined_text, bot_reply_text)
            conn.commit()
            send_telegram_reply(chat_id, bot_reply_text, reply_markup=clarification_markup)
            return {"ok": True}

        # Handle query without modifying DB
        if action == "query" and not schedule_items and not exams:
            bot_reply_text = str((parsed_obj or {}).get("reply_text") or "📅 Nothing matching found in your schedule.")
            _save_chat_turn(conn, chat_id, combined_text, bot_reply_text)
            conn.commit()
            send_telegram_reply(chat_id, bot_reply_text)
            return {"ok": True}

        # Handle update / delete / cancel on existing target_id
        if action == "delete" and target_id:
            conn.execute("DELETE FROM study_deadlines WHERE id = %s AND link_code = %s", (target_id, user_link_code))
            conn.execute("DELETE FROM study_schedule_items WHERE id = %s AND link_code = %s", (target_id, user_link_code))
            bot_reply_text = str((parsed_obj or {}).get("reply_text") or f"🗑️ Removed `{target_id}` from StudyOS.")
            _save_chat_turn(conn, chat_id, combined_text, bot_reply_text)
            conn.commit()
            send_telegram_reply(chat_id, bot_reply_text)
            return {"ok": True}

        if action == "cancel" and target_id:
            cancel_date = str((parsed_obj or {}).get("date") or today_ist.isoformat())
            res_dl = conn.execute(
                "UPDATE study_deadlines SET cancelled = TRUE WHERE id = %s AND link_code = %s RETURNING title",
                (target_id, user_link_code),
            ).fetchone()
            if not res_dl:
                sched_row = conn.execute(
                    "SELECT title, excluded_dates FROM study_schedule_items WHERE id = %s AND link_code = %s",
                    (target_id, user_link_code),
                ).fetchone()
                if sched_row:
                    ex_dates = list(sched_row.get("excluded_dates") or [])
                    if cancel_date not in ex_dates:
                        ex_dates.append(cancel_date)
                    conn.execute(
                        "UPDATE study_schedule_items SET excluded_dates = %s WHERE id = %s AND link_code = %s",
                        (Jsonb(ex_dates), target_id, user_link_code),
                    )
            bot_reply_text = str((parsed_obj or {}).get("reply_text") or f"🚫 Cancelled on {cancel_date}.")
            _save_chat_turn(conn, chat_id, combined_text, bot_reply_text)
            conn.commit()
            send_telegram_reply(chat_id, bot_reply_text)
            return {"ok": True}

        if action == "update" and target_id:
            u_date = (parsed_obj or {}).get("date")
            u_start = (parsed_obj or {}).get("start_time")
            u_end = (parsed_obj or {}).get("end_time")
            u_has_time = bool((parsed_obj or {}).get("has_explicit_time") and u_start)
            u_title = (parsed_obj or {}).get("title")
            existing_target = conn.execute(
                "SELECT title, due_date::text AS due_date, start_time, end_time, has_explicit_time, item_type "
                "FROM study_deadlines WHERE id = %s AND link_code = %s",
                (target_id, user_link_code),
            ).fetchone()
            if existing_target:
                new_title = str(u_title or existing_target["title"])[:120]
                new_date = u_date if (isinstance(u_date, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", u_date)) else existing_target["due_date"]
                new_start = u_start if (isinstance(u_start, str) and re.fullmatch(r"\d{2}:\d{2}", u_start)) else existing_target["start_time"]
                new_end = u_end if (isinstance(u_end, str) and re.fullmatch(r"\d{2}:\d{2}", u_end)) else existing_target["end_time"]
                new_has_time = u_has_time or bool(new_start)
                new_label = f"{new_start}–{new_end}" if (new_has_time and new_start and new_end) else (new_start or existing_target.get("time_label") or "During College")
                conn.execute(
                    """
                    UPDATE study_deadlines
                    SET title = %s, due_date = %s, start_time = %s, end_time = %s, has_explicit_time = %s, time_label = %s
                    WHERE id = %s AND link_code = %s
                    """,
                    (new_title, new_date, new_start, new_end, new_has_time, new_label, target_id, user_link_code),
                )
                inferred = (parsed_obj or {}).get("inferred_from")
                inf_note = f" — {inferred}" if inferred else ""
                bot_reply_text = str(
                    (parsed_obj or {}).get("reply_text")
                    or f"✏️ Updated *{new_title}* to *{new_date}* ({new_label}){inf_note}."
                )
                _save_chat_turn(conn, chat_id, combined_text, bot_reply_text)
                conn.commit()
                send_telegram_reply(chat_id, bot_reply_text)
                return {"ok": True}

        # Convert single-item create response into exams list if exams is empty
        if not exams and parsed_obj and parsed_obj.get("title") and parsed_obj.get("date"):
            exams = [
                {
                    "title": parsed_obj.get("title"),
                    "subject": parsed_obj.get("subject") or "General",
                    "due_date": parsed_obj.get("date"),
                    "item_type": parsed_obj.get("item_type") or "task",
                    "start_time": parsed_obj.get("start_time"),
                    "end_time": parsed_obj.get("end_time"),
                    "has_explicit_time": parsed_obj.get("has_explicit_time", False),
                    "inferred_from": parsed_obj.get("inferred_from"),
                    "needs_clarification": parsed_obj.get("needs_clarification", False),
                    "clarification_options": parsed_obj.get("clarification_options") or [],
                }
            ]

        for item in schedule_items:
            if not isinstance(item, dict):
                continue
            s_title = str(item.get("title") or "").strip()
            day_raw = str(item.get("day") or "").strip().lower()
            day_key = DAY_NAME_TO_KEY.get(day_raw)
            start_t = str(item.get("start_time") or "").strip()
            end_t = str(item.get("end_time") or "").strip()
            if not s_title or not day_key or not start_t or not end_t:
                continue

            conn.execute(
                """
                INSERT INTO study_schedule_items (id, day_key, category, time_label, title, subject_id, meta, link_code)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    f"sched_tg_{uuid4().hex[:8]}",
                    day_key,
                    "lecture",
                    f"{start_t}–{end_t}",
                    s_title[:80],
                    None,
                    f"Imported via {provider_label}",
                    user_link_code,
                ),
            )
            saved_classes += 1

        for ex in exams:
            if not isinstance(ex, dict):
                continue
            e_title = str(ex.get("title") or "").strip()[:120]
            e_subj = str(ex.get("subject") or "").strip()
            e_date = str(ex.get("due_date") or "").strip()
            if not e_title or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", e_date):
                continue

            existing_dl = conn.execute(
                """
                SELECT id FROM study_deadlines
                WHERE link_code = %s AND LOWER(title) = LOWER(%s) AND due_date = %s AND COALESCE(cancelled, FALSE) = FALSE
                LIMIT 1
                """,
                (user_link_code, e_title, e_date),
            ).fetchone()
            if existing_dl:
                duplicate_exams.append((e_title, e_date))
                continue

            subj_clean = "" if e_subj.lower() in {"general", "telegram"} else e_subj
            resolved_subj = _resolve_subject_id(conn, subj_clean)
            item_type = _classify_item_type(e_title, ex.get("item_type"))
            raw_start = ex.get("start_time")
            raw_end = ex.get("end_time")
            start_time = str(raw_start).strip() if isinstance(raw_start, str) and re.fullmatch(r"\d{2}:\d{2}", raw_start.strip()) else None
            end_time = str(raw_end).strip() if isinstance(raw_end, str) and re.fullmatch(r"\d{2}:\d{2}", raw_end.strip()) else None
            has_explicit_time = bool(ex.get("has_explicit_time") and start_time)
            if not has_explicit_time:
                start_time = None
                end_time = None
                time_label = "During College" if item_type == "event" else "11:59 PM"
            else:
                time_label = f"{start_time}–{end_time}" if end_time else start_time

            new_dl_id = f"dl_tg_{uuid4().hex[:8]}"
            type_label = "Exam" if item_type == "event" else "Task"
            conn.execute(
                """
                INSERT INTO study_deadlines (
                    id, title, subject_id, due_date, time_label, type, weight, completed, link_code,
                    item_type, start_time, end_time, has_explicit_time
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    new_dl_id,
                    e_title,
                    resolved_subj,
                    e_date,
                    time_label,
                    type_label,
                    subj_clean or "Telegram",
                    False,
                    user_link_code,
                    item_type,
                    start_time,
                    end_time,
                    has_explicit_time,
                ),
            )
            saved_exams.append((e_title, subj_clean or "General", e_date, time_label))

            # Build inline keyboard if ambiguous slots need clarification
            if ex.get("needs_clarification") and isinstance(ex.get("clarification_options"), list):
                opts = [
                    o for o in ex["clarification_options"][:3]
                    if isinstance(o, dict) and o.get("label") and o.get("start_time") and o.get("end_time")
                ]
                if len(opts) >= 2:
                    clarification_markup = {
                        "inline_keyboard": [
                            [
                                {
                                    "text": f"{o['label']} ({o['start_time']}–{o['end_time']})",
                                    "callback_data": f"slot:{new_dl_id}:{o['start_time']}:{o['end_time']}",
                                }
                            ]
                            for o in opts
                        ]
                    }

        if duplicate_exams and saved_classes == 0 and len(saved_exams) == 0:
            dup_t, dup_d = duplicate_exams[0]
            bot_reply_text = f"ℹ️ Already in StudyOS: {dup_t} ({dup_d})"
        elif file_bytes or saved_classes > 0 or len(saved_exams) > 1:
            bot_reply_text = (
                f"✅ Imported {saved_classes} classes and {len(saved_exams)} items into StudyOS!\n"
                f"_Parsed via {provider_label}_"
            )
        elif len(saved_exams) == 1:
            t, s, d, tl = saved_exams[0]
            inferred_note = str((parsed_obj or {}).get("inferred_from") or "").strip()
            inf_line = f" — {inferred_note}" if inferred_note else ""
            hint = " Reply 'change to 2 PM' if different." if inferred_note else ""
            bot_reply_text = (
                f"✅ Scheduled *{t}* on *{d}, {tl}*{inf_line}.{hint}\n"
                f"_Parsed via {provider_label}_"
            )
        else:
            bot_reply_text = "ℹ️ No classes or deadlines found in that message."

        _save_chat_turn(conn, chat_id, combined_text, bot_reply_text)
        conn.commit()

    send_telegram_reply(chat_id, bot_reply_text, reply_markup=clarification_markup)

    return {"ok": True}


@app.post("/api/parse-timetable")
@app.post("/api/import-timetable")
async def parse_timetable(
    request: Request,
    file: UploadFile | None = File(default=None),
) -> dict[str, Any]:
    """Extract class/lecture schedule items and exams from a timetable PDF, image, or pasted text."""
    today_ist = datetime.now(IST).date()
    prompt = (
        f"Today: {today_ist.isoformat()} ({today_ist.strftime('%A')}). "
        "Extract classes and exams/tasks concisely in JSON. "
        'JSON format: {"schedule_items": [{"title": "short course name", "day": "Monday", "start_time": "09:00", "end_time": "10:00"}], '
        '"exams": [{"title": "short title", "subject": "course", "due_date": "YYYY-MM-DD", "item_type": "event or task", "start_time": null, "end_time": null, "has_explicit_time": false}]}. '
        "Use [] if empty."
    )

    file_bytes: bytes | None = None
    mime_type: str | None = None
    content_type_header = (request.headers.get("content-type") or "").lower()

    if "application/json" in content_type_header:
        body = await request.json()
        pasted_text = str((body or {}).get("text") or "").strip()
        if not pasted_text:
            raise HTTPException(status_code=400, detail="Schedule text is empty.")
        prompt += f"\n\nSCHEDULE TEXT:\n{pasted_text[:15000]}"
    else:
        if file is None:
            raise HTTPException(status_code=400, detail="No timetable file or text provided.")
        file_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
        if not file_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")
        if len(file_bytes) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Uploaded file exceeds 10 MB limit.")

        mime_type = (file.content_type or "").strip().lower()
        if not mime_type or mime_type == "application/octet-stream":
            filename = (file.filename or "").lower()
            if filename.endswith(".pdf"):
                mime_type = "application/pdf"
            elif filename.endswith(".png"):
                mime_type = "image/png"
            elif filename.endswith(".webp"):
                mime_type = "image/webp"
            elif filename.endswith((".jpg", ".jpeg")):
                mime_type = "image/jpeg"

        if mime_type not in ALLOWED_MIME_TYPES:
            raise HTTPException(
                status_code=415,
                detail="Unsupported file type. Upload a PDF, PNG, JPG, or WEBP file.",
            )

        if mime_type == "application/pdf":
            pdf_text = extract_pdf_text(file_bytes)
            if len(pdf_text.strip()) >= 30:
                prompt += f"\n\nPDF TEXT:\n{pdf_text[:15000]}"
                file_bytes = None
                mime_type = None

    try:
        extracted, provider_used = call_ai_json(
            prompt,
            file_bytes=file_bytes,
            mime_type=mime_type,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"AI timetable parsing failed ({exc})",
        ) from exc

    if isinstance(extracted, list):
        raw_schedule = extracted
        raw_exams: list[Any] = []
    elif isinstance(extracted, dict):
        raw_schedule = extracted.get("schedule_items") or []
        raw_exams = extracted.get("exams") or []
    else:
        raise HTTPException(status_code=502, detail="Unexpected Gemini response format.")

    imported_items: list[dict[str, Any]] = []
    imported_exams: list[dict[str, Any]] = []

    for entry in raw_schedule:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "").strip()
        day_raw = str(entry.get("day") or "").strip().lower()
        day_key = DAY_NAME_TO_KEY.get(day_raw)
        start_time = str(entry.get("start_time") or "").strip()
        end_time = str(entry.get("end_time") or "").strip()

        if not title or not day_key or not start_time or not end_time:
            continue

        time_label = f"{start_time}–{end_time}"
        item_id = f"sched_ai_{uuid4().hex[:8]}"
        imported_items.append(
            {
                "id": item_id,
                "day_key": day_key,
                "category": "lecture",
                "time_label": time_label,
                "title": title[:80],
                "subject_id": None,
                "meta": f"Imported via {provider_used}",
            }
        )

    for ex in raw_exams:
        if not isinstance(ex, dict):
            continue
        ex_title = str(ex.get("title") or "").strip()
        ex_subj = str(ex.get("subject") or "").strip()
        ex_due = _normalize_due_date(str(ex.get("due_date") or ex.get("date") or ""), today_ist)
        if not ex_title or not ex_due:
            continue
        ex_item_type = _classify_item_type(ex_title, ex.get("item_type"))
        raw_s = ex.get("start_time")
        raw_e = ex.get("end_time")
        ex_start = str(raw_s).strip() if isinstance(raw_s, str) and re.fullmatch(r"\d{2}:\d{2}", raw_s.strip()) else None
        ex_end = str(raw_e).strip() if isinstance(raw_e, str) and re.fullmatch(r"\d{2}:\d{2}", raw_e.strip()) else None
        ex_has_time = bool(ex.get("has_explicit_time") and ex_start)
        if not ex_has_time:
            ex_start = None
            ex_end = None
            ex_time_label = "During College" if ex_item_type == "event" else "11:59 PM"
        else:
            ex_time_label = f"{ex_start}–{ex_end}" if ex_end else ex_start
        imported_exams.append(
            {
                "id": f"dl_ai_{uuid4().hex[:8]}",
                "title": ex_title[:120],
                "subject_id": None,
                "due_date": str(ex_due),
                "time_label": ex_time_label,
                "type": "Exam" if ex_item_type == "event" else "Task",
                "weight": ex_subj or "Timetable Import",
                "completed": False,
                "item_type": ex_item_type,
                "start_time": ex_start,
                "end_time": ex_end,
                "has_explicit_time": ex_has_time,
            }
        )

    if pool is not None:
        with pool.connection() as conn:
            for item in imported_items:
                conn.execute(
                    """
                    INSERT INTO study_schedule_items (id, day_key, category, time_label, title, subject_id, meta)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        item["id"],
                        item["day_key"],
                        item["category"],
                        item["time_label"],
                        item["title"],
                        item["subject_id"],
                        item["meta"],
                    ),
                )
            for ex_item in imported_exams:
                conn.execute(
                    """
                    INSERT INTO study_deadlines (id, title, subject_id, due_date, time_label, type, weight, completed)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        ex_item["id"],
                        ex_item["title"],
                        ex_item["subject_id"],
                        ex_item["due_date"],
                        ex_item["time_label"],
                        ex_item["type"],
                        ex_item["weight"],
                        ex_item["completed"],
                    ),
                )
            conn.commit()

    return {
        "status": "imported",
        "provider": provider_used,
        "count": len(imported_items) + len(imported_exams),
        "items": imported_items,
        "schedule_items": imported_items,
        "exams": imported_exams,
    }


def _hhmm_to_mins(hhmm: str | None) -> int | None:
    """Convert HH:MM 24-hour string into minutes from midnight."""
    if not hhmm:
        return None
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", str(hhmm).strip())
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def _parse_time_range_mins(range_str: str | None) -> tuple[int | None, int | None]:
    """Parse '09:00–10:00' or '09:00-10:00' into (start_mins, end_mins)."""
    if not range_str:
        return None, None
    parts = re.split(r"[–-]", str(range_str).replace(" ", ""))
    s_m = _hhmm_to_mins(parts[0]) if parts else None
    e_m = _hhmm_to_mins(parts[1]) if len(parts) > 1 else None
    if s_m is not None and e_m is None:
        e_m = min(23 * 60 + 59, s_m + 60)
    return s_m, e_m


CANONICAL_CATEGORIES = ("CLASS", "EXAM", "STUDY", "DUE", "CLUB", "PERSONAL")

_CATEGORY_SYNONYMS: dict[str, str] = {
    "CLASS": "CLASS",
    "LECTURE": "CLASS",
    "LAB": "CLASS",
    "PRACTICAL": "CLASS",
    "TUTORIAL": "CLASS",
    "PERIOD": "CLASS",
    "COURSE": "CLASS",
    "EXAM": "EXAM",
    "TEST": "EXAM",
    "QUIZ": "EXAM",
    "VIVA": "EXAM",
    "PRESENTATION": "EXAM",
    "ASSESSMENT": "EXAM",
    "MIDSEM": "EXAM",
    "ENDSEM": "EXAM",
    "STUDY": "STUDY",
    "REVISION": "STUDY",
    "PREP": "STUDY",
    "SELF_STUDY": "STUDY",
    "SELF-STUDY": "STUDY",
    "FOCUS": "STUDY",
    "DUE": "DUE",
    "TASK": "DUE",
    "ASSIGNMENT": "DUE",
    "HOMEWORK": "DUE",
    "SUBMISSION": "DUE",
    "DEADLINE": "DUE",
    "CLUB": "CLUB",
    "EXTRACURRICULAR": "CLUB",
    "SPORT": "CLUB",
    "SPORTS": "CLUB",
    "CLUBS": "CLUB",
    "WORKSHOP": "CLUB",
    "EVENT": "CLUB",
    "REHEARSAL": "CLUB",
    "HACKATHON": "CLUB",
    "PERSONAL": "PERSONAL",
    "LEISURE": "PERSONAL",
    "HOBBY": "PERSONAL",
    "GYM": "PERSONAL",
    "WORKOUT": "PERSONAL",
    "MOVIE": "PERSONAL",
    "ERRAND": "PERSONAL",
    "SOCIAL": "PERSONAL",
    "HEALTH": "PERSONAL",
}


def normalize_category(raw_category: Any, default: str = "PERSONAL") -> str:
    """Normalize any category alias into the 6 canonical StudyOS categories."""
    token = str(raw_category or "").strip().upper().replace(" ", "_")
    if not token:
        return default
    return _CATEGORY_SYNONYMS.get(token, default)


_COLLEGE_CONTAINER_RE = re.compile(r"\bcollege\s*(time|hours)\b", re.IGNORECASE)
_EXTRACURRICULAR_KEYWORDS_RE = re.compile(
    r"\b(badminton|football|cricket|basketball|tennis|swim(?:ming)?|gym|workout|movie|cinema|film|sport|sports|club|drama|rehearsal|music|dance|match|outing|dinner|lunch|party|hangout|gaming|personal|leisure)\b",
    re.IGNORECASE,
)
_ACADEMIC_KEYWORDS_RE = re.compile(
    r"\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|practical|presentation|lab|lecture|class)\b",
    re.IGNORECASE,
)
_NON_ACADEMIC_CATEGORIES = {"club", "extracurricular", "sport", "personal", "leisure", "study"}
_ACADEMIC_CATEGORIES = {"class", "lecture", "lab", "practical", "exam", "test", "quiz", "viva", "presentation", "event"}


def _is_college_container(item: dict[str, Any]) -> bool:
    if item.get("is_container") or item.get("isContainer"):
        return True
    return bool(_COLLEGE_CONTAINER_RE.search(str(item.get("title") or "")))


def _infer_schedule_category(title: str, raw_cat: Any = None) -> str:
    cat = str(raw_cat or "").strip().lower()
    if _EXTRACURRICULAR_KEYWORDS_RE.search(title or "") and not _ACADEMIC_KEYWORDS_RE.search(title or ""):
        return "extracurricular"
    if cat in {"extracurricular", "club", "sport", "personal", "leisure"}:
        return "extracurricular"
    if cat in _ACADEMIC_CATEGORIES:
        return cat
    return cat or "lecture"


def find_conflicts(
    new_items: list[dict[str, Any]],
    existing_items: list[dict[str, Any]],
    holiday_dates: set[str] | list[str] | None = None,
) -> list[dict[str, Any]]:
    """Detect time overlaps with smart College Time container rules."""
    conflicts: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str]] = set()
    holidays = set(holiday_dates or [])

    for a in new_items:
        if a.get("cancelled"):
            continue
        a_date = str(a.get("date") or a.get("due_date") or "").strip()
        a_start = _hhmm_to_mins(a.get("start_time"))
        a_end = _hhmm_to_mins(a.get("end_time"))
        if not a_date or a_start is None:
            continue
        if a_end is None or a_end <= a_start:
            a_end = min(23 * 60 + 59, a_start + 60)

        a_id = str(a.get("id") or a.get("title") or "")
        a_ack = bool(a.get("conflict_acknowledged"))
        a_is_container = _is_college_container(a)
        a_cat = _infer_schedule_category(str(a.get("title") or ""), a.get("category") or a.get("type"))
        a_is_non_academic = a_cat in _NON_ACADEMIC_CATEGORIES

        for b in existing_items:
            if b.get("cancelled"):
                continue
            b_id = str(b.get("id") or b.get("title") or "")
            if a_id == b_id:
                continue
            b_date = str(b.get("date") or b.get("due_date") or "").strip()
            if b_date != a_date:
                continue
            b_start = _hhmm_to_mins(b.get("start_time"))
            b_end = _hhmm_to_mins(b.get("end_time"))
            if b_start is None:
                b_start, b_end = _parse_time_range_mins(b.get("time_label"))
            if b_start is None:
                continue
            if b_end is None or b_end <= b_start:
                b_end = min(23 * 60 + 59, b_start + 60)

            b_is_container = _is_college_container(b)
            b_cat = _infer_schedule_category(str(b.get("title") or ""), b.get("category") or b.get("type"))
            b_is_non_academic = b_cat in _NON_ACADEMIC_CATEGORIES

            # Rule A/B/C for College Time container overlaps
            if a_is_container or b_is_container:
                if a_date in holidays:
                    continue
                other_is_non_academic = a_is_non_academic if b_is_container else b_is_non_academic
                if not other_is_non_academic:
                    continue

            b_ack = bool(b.get("conflict_acknowledged"))
            if a_ack and b_ack:
                continue

            if a_start < b_end and b_start < a_end:
                pair = tuple(sorted((a_id, b_id)))
                if pair in seen_pairs:
                    continue
                seen_pairs.add(pair)
                b_title_low = str(b.get("title") or "").strip().lower()
                if a_is_container or b_is_container:
                    kind = "college"
                elif b_title_low == "self-study window":
                    kind = "soft"
                else:
                    kind = "hard"
                conflicts.append(
                    {
                        "kind": kind,
                        "date": a_date,
                        "new_id": a_id,
                        "new_title": a.get("title"),
                        "new_time": f"{a.get('start_time')}–{a.get('end_time') or ''}".strip("–"),
                        "conflict_id": b_id,
                        "conflict_title": b.get("title"),
                        "conflict_time": b.get("time_label") or f"{b.get('start_time')}–{b.get('end_time') or ''}".strip("–"),
                        "summary": f"Overlaps {b.get('title')} ({b.get('time_label') or ''})".strip(),
                    }
                )
    return conflicts


class ClassifyItemRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=160)
    start_time: str | None = None
    end_time: str | None = None
    known_subjects: list[str] = Field(default_factory=list)
    learned_examples: dict[str, str] = Field(default_factory=dict)


CLASSIFY_ITEM_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "category": {
            "type": "string",
            "enum": ["CLASS", "EXAM", "STUDY", "DUE", "CLUB", "PERSONAL"],
        },
        "item_type": {"type": "string", "enum": ["event", "task"]},
        "confidence": {"type": "number"},
        "reason": {"type": "string"},
    },
    "required": ["category", "item_type", "confidence", "reason"],
}


def _local_classify_item(
    title: str,
    known_subjects: list[str],
    learned_examples: dict[str, str],
) -> dict[str, Any] | None:
    """Fast 0ms local classifier using learned user corrections and known subjects."""
    norm = re.sub(r"\s+", " ", title.strip().lower())
    for k, v in (learned_examples or {}).items():
        if re.sub(r"\s+", " ", str(k).strip().lower()) == norm:
            cat = normalize_category(v)
            return {
                "category": cat,
                "item_type": "task" if cat == "DUE" else "event",
                "confidence": 1.0,
                "reason": "Learned from your past correction",
            }
    if re.search(r"\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|practical|presentation)\b", norm):
        return {"category": "EXAM", "item_type": "event", "confidence": 0.9, "reason": "Assessment keyword"}
    if re.search(r"\b(assignment|submission|submit|journal|homework|hw|deadline|due)\b", norm):
        return {"category": "DUE", "item_type": "task", "confidence": 0.9, "reason": "Submission keyword"}
    if re.search(r"\b(self[\s-]?study|revision|revise|prep|practice|focus\s+block)\b", norm):
        return {"category": "STUDY", "item_type": "event", "confidence": 0.9, "reason": "Study/revision keyword"}
    if re.search(r"\b(badminton|football|cricket|basketball|tennis|swim(?:ming)?|club|drama|rehearsal|music|dance|hackathon|workshop|match|sport|sports)\b", norm):
        return {"category": "CLUB", "item_type": "event", "confidence": 0.92, "reason": "Club/sport/extracurricular keyword"}
    if re.search(r"\b(movie|cinema|film|gym|workout|outing|dinner|lunch|party|hangout|errand|doctor|dentist|rest|nap|personal)\b", norm):
        return {"category": "PERSONAL", "item_type": "event", "confidence": 0.92, "reason": "Personal/leisure keyword"}
    for subj in known_subjects or []:
        s_norm = str(subj or "").strip().lower()
        if s_norm and (s_norm in norm or norm in s_norm):
            return {
                "category": "CLASS",
                "item_type": "event",
                "confidence": 0.88,
                "reason": f"Matches subject: {subj}",
            }
    return None


@app.post("/api/classify-item")
def classify_item(payload: ClassifyItemRequest):
    """Context-aware 3-layer micro-classifier returning canonical StudyOS category."""
    title = payload.title.strip()
    local_hit = _local_classify_item(title, payload.known_subjects, payload.learned_examples)
    if local_hit and local_hit["confidence"] >= 0.88:
        return local_hit

    subjects_str = ", ".join(payload.known_subjects[:20]) if payload.known_subjects else "none"
    examples_str = (
        "; ".join(f"{k} -> {normalize_category(v)}" for k, v in list(payload.learned_examples.items())[:15])
        if payload.learned_examples
        else "none"
    )
    prompt = (
        "Classify this student calendar item into EXACTLY one canonical category and return JSON only.\n"
        f"Title: {title}\n"
        f"Time: {payload.start_time or 'none'} - {payload.end_time or 'none'}\n"
        f"Known student subjects: {subjects_str}\n"
        f"User learned examples: {examples_str}\n\n"
        "Categories:\n"
        "- CLASS: lectures, labs, tutorials, college periods matching a known subject or academic department\n"
        "- EXAM: tests, quizzes, midsems, endsems, vivas, presentations, practical exams\n"
        "- STUDY: self-study, revision, exam prep, practice blocks\n"
        "- DUE: assignments, lab journals, submissions, homework tasks\n"
        "- CLUB: extracurriculars, sports, clubs, rehearsals, hackathons, workshops\n"
        "- PERSONAL: movies, outings, gym, appointments, errands, rest, social plans\n\n"
        "Never force unknown activities into CLASS; use PERSONAL when unsure.\n"
        'Return JSON: {"category":"...","item_type":"event"|"task","confidence":0.0-1.0,"reason":"short reason"}'
    )
    try:
        parsed, provider = call_ai_json(
            prompt,
            json_schema=CLASSIFY_ITEM_SCHEMA,
            schema_name="studyos_classify_item",
        )
        cat = normalize_category(parsed.get("category"), default="PERSONAL")
        item_type = str(parsed.get("item_type") or ("task" if cat == "DUE" else "event")).lower()
        if item_type not in {"event", "task"}:
            item_type = "task" if cat == "DUE" else "event"
        return {
            "category": cat,
            "item_type": item_type,
            "confidence": float(parsed.get("confidence", 0.8)),
            "reason": str(parsed.get("reason") or f"Classified by {provider}")[:120],
        }
    except Exception:
        if local_hit:
            return local_hit
        return {
            "category": "PERSONAL",
            "item_type": "event",
            "confidence": 0.4,
            "reason": "Defaulted to PERSONAL (AI unavailable)",
        }


OMNI_PARSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "detected_types": {
            "type": "array",
            "items": {"type": "string", "enum": ["timetable", "attendance", "scores", "event", "task"]},
        },
        "timetable": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "day": {"type": "string"},
                    "start_time": {"type": "string"},
                    "end_time": {"type": "string"},
                    "title": {"type": "string"},
                    "subject": {"type": "string"},
                    "room": {"type": ["string", "null"]},
                    "category": {"type": "string"},
                },
                "required": ["day", "start_time", "end_time", "title", "subject", "room", "category"],
            },
        },
        "attendance": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "subject": {"type": "string"},
                    "attended": {"type": "integer"},
                    "total": {"type": "integer"},
                    "percentage": {"type": "number"},
                },
                "required": ["subject", "attended", "total", "percentage"],
            },
        },
        "scores": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "subject": {"type": "string"},
                    "topic": {"type": "string"},
                    "score": {"type": "number"},
                    "max_score": {"type": "number"},
                    "percentage": {"type": "number"},
                },
                "required": ["subject", "topic", "score", "max_score", "percentage"],
            },
        },
        "events": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "title": {"type": "string"},
                    "subject": {"type": "string"},
                    "category": {"type": "string", "enum": ["CLUB", "EVENT", "EXAM"]},
                    "date": {"type": "string"},
                    "start_time": {"type": ["string", "null"]},
                    "end_time": {"type": ["string", "null"]},
                    "has_explicit_time": {"type": "boolean"},
                    "venue": {"type": ["string", "null"]},
                    "organizer": {"type": ["string", "null"]},
                    "registration_url": {"type": ["string", "null"]},
                    "notes": {"type": ["string", "null"]},
                },
                "required": [
                    "title", "subject", "category", "date", "start_time", "end_time",
                    "has_explicit_time", "venue", "organizer", "registration_url", "notes",
                ],
            },
        },
        "tasks": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "title": {"type": "string"},
                    "subject": {"type": "string"},
                    "due_date": {"type": "string"},
                    "start_time": {"type": ["string", "null"]},
                    "end_time": {"type": ["string", "null"]},
                },
                "required": ["title", "subject", "due_date", "start_time", "end_time"],
            },
        },
        "summary": {"type": "string"},
    },
    "required": ["detected_types", "timetable", "attendance", "scores", "events", "tasks", "summary"],
}


@app.post("/api/acknowledge-conflict")
def acknowledge_conflict(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Mark one or more StudyOS items as conflict_acknowledged=TRUE."""
    clean_code = str(payload.get("code") or payload.get("link_code") or "").strip().upper()
    ids = payload.get("ids") if isinstance(payload.get("ids"), list) else []
    single_id = payload.get("id")
    if single_id:
        ids = [*ids, single_id]
    clean_ids = [str(i).strip() for i in ids if str(i).strip()]
    if not clean_ids:
        return {"status": "ok", "updated": 0}

    db = get_pool()
    updated = 0
    with db.connection() as conn:
        for item_id in clean_ids:
            if clean_code:
                r1 = conn.execute(
                    "UPDATE study_deadlines SET conflict_acknowledged = TRUE WHERE id = %s AND link_code = %s",
                    (item_id, clean_code),
                )
                r2 = conn.execute(
                    "UPDATE study_schedule_items SET conflict_acknowledged = TRUE WHERE id = %s AND link_code = %s",
                    (item_id, clean_code),
                )
            else:
                r1 = conn.execute(
                    "UPDATE study_deadlines SET conflict_acknowledged = TRUE WHERE id = %s",
                    (item_id,),
                )
                r2 = conn.execute(
                    "UPDATE study_schedule_items SET conflict_acknowledged = TRUE WHERE id = %s",
                    (item_id,),
                )
            updated += (r1.rowcount or 0) + (r2.rowcount or 0)
        conn.commit()
    return {"status": "acknowledged", "updated": updated}


@app.post("/api/omni-parse")
async def omni_parse(
    request: Request,
    file: UploadFile | None = File(default=None),
) -> dict[str, Any]:
    """Universal Omni-Parser for college portals, attendance, scores, posters, PDFs, and notices."""
    today_ist = datetime.now(IST).date()
    content_type_header = (request.headers.get("content-type") or "").lower()

    file_bytes: bytes | None = None
    mime_type: str | None = None
    link_code = ""
    source_url = ""
    raw_text = ""
    html_tables = ""

    if "application/json" in content_type_header:
        body = await request.json()
        body = body if isinstance(body, dict) else {}
        link_code = str(body.get("link_code") or body.get("code") or "").strip().upper()
        source_url = str(body.get("source_url") or "").strip()
        raw_text = str(body.get("text") or "").strip()
        html_tables = str(body.get("html_tables") or "").strip()
        img_b64 = str(body.get("image_base64") or "").strip()
        if img_b64:
            if "," in img_b64 and img_b64.startswith("data:"):
                header_part, img_b64 = img_b64.split(",", 1)
                mime_type = header_part.split(";")[0].replace("data:", "").strip() or "image/jpeg"
            else:
                mime_type = str(body.get("mime_type") or "image/jpeg").strip().lower()
            try:
                file_bytes = base64.b64decode(img_b64)
            except Exception as exc:
                raise HTTPException(status_code=400, detail="Invalid base64 image payload.") from exc
    else:
        form = await request.form()
        link_code = str(form.get("link_code") or form.get("code") or "").strip().upper()
        source_url = str(form.get("source_url") or "").strip()
        raw_text = str(form.get("text") or "").strip()
        upload_obj = file if file is not None else form.get("file")
        if upload_obj is not None and hasattr(upload_obj, "read"):
            file_bytes = await upload_obj.read(MAX_UPLOAD_BYTES + 1)
            if len(file_bytes) > MAX_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail="Uploaded file exceeds 10 MB limit.")
            mime_type = (getattr(upload_obj, "content_type", None) or "").strip().lower()
            if not mime_type or mime_type == "application/octet-stream":
                fname = (getattr(upload_obj, "filename", None) or "").lower()
                if fname.endswith(".pdf"):
                    mime_type = "application/pdf"
                elif fname.endswith(".png"):
                    mime_type = "image/png"
                elif fname.endswith(".webp"):
                    mime_type = "image/webp"
                else:
                    mime_type = "image/jpeg"

    if file_bytes and mime_type == "application/pdf":
        pdf_text = extract_pdf_text(file_bytes)
        if len(pdf_text.strip()) >= 30:
            raw_text = f"{raw_text}\n\n{pdf_text}".strip() if raw_text else pdf_text
            file_bytes = None
            mime_type = None

    if not file_bytes and not raw_text and not html_tables:
        raise HTTPException(status_code=400, detail="No text, HTML tables, image, or PDF provided.")

    prompt = (
        f"Today's date in IST is {today_ist.isoformat()} ({today_ist.strftime('%A')}). "
        "You are StudyOS Omni-Parser. Auto-detect ALL applicable data types from this college portal, notice, PDF, or workshop/hackathon poster "
        "and return ONLY a valid JSON object matching the schema:\n"
        '{"detected_types": ["timetable"|"attendance"|"scores"|"event"|"task"], '
        '"timetable": [{"day": "Monday", "start_time": "09:00", "end_time": "10:00", "title": "...", "subject": "...", "room": null, "category": "lecture"}], '
        '"attendance": [{"subject": "...", "attended": 18, "total": 20, "percentage": 90.0}], '
        '"scores": [{"subject": "...", "topic": "...", "score": 18, "max_score": 25, "percentage": 72}], '
        '"events": [{"title": "...", "subject": "...", "category": "CLUB"|"EVENT"|"EXAM", "date": "YYYY-MM-DD", "start_time": "10:00", "end_time": "12:00", "has_explicit_time": true, "venue": null, "organizer": null, "registration_url": null, "notes": null}], '
        '"tasks": [{"title": "...", "subject": "...", "due_date": "YYYY-MM-DD", "start_time": null, "end_time": null}], '
        '"summary": "concise 1-line summary"}.\n'
        "Anchor yearless poster dates (like '24 Jan' or 'This Saturday') to today's IST date. Use [] for empty categories."
    )
    if source_url:
        prompt += f"\nSOURCE URL: {source_url}"
    if html_tables:
        prompt += f"\n\nHTML TABLES:\n{html_tables[:8000]}"
    if raw_text:
        prompt += f"\n\nPAGE / POSTER TEXT:\n{raw_text[:12000]}"

    try:
        parsed, provider_used = call_ai_json(
            prompt,
            file_bytes=file_bytes,
            mime_type=mime_type,
            response_schema=OMNI_PARSE_SCHEMA if not file_bytes else None,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Omni-Parse AI failed ({exc})") from exc

    if not isinstance(parsed, dict):
        raise HTTPException(status_code=502, detail="Unexpected Omni-Parse AI output.")

    detected_types = parsed.get("detected_types") if isinstance(parsed.get("detected_types"), list) else []
    timetable = parsed.get("timetable") if isinstance(parsed.get("timetable"), list) else []
    attendance = parsed.get("attendance") if isinstance(parsed.get("attendance"), list) else []
    scores = parsed.get("scores") if isinstance(parsed.get("scores"), list) else []
    events = parsed.get("events") if isinstance(parsed.get("events"), list) else []
    tasks = parsed.get("tasks") if isinstance(parsed.get("tasks"), list) else []
    summary = str(parsed.get("summary") or "Scanned content").strip()

    normalized_events: list[dict[str, Any]] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        ev_title = str(ev.get("title") or "").strip()[:120]
        ev_date = _normalize_due_date(str(ev.get("date") or ev.get("due_date") or ""), today_ist)
        if not ev_title or not ev_date:
            continue
        raw_s = ev.get("start_time")
        raw_e = ev.get("end_time")
        s_t = str(raw_s).strip() if isinstance(raw_s, str) and re.fullmatch(r"\d{2}:\d{2}", raw_s.strip()) else None
        e_t = str(raw_e).strip() if isinstance(raw_e, str) and re.fullmatch(r"\d{2}:\d{2}", raw_e.strip()) else None
        has_time = bool(ev.get("has_explicit_time") and s_t)
        if has_time and not e_t:
            e_t = _add_one_hour_24h(s_t)
        normalized_events.append(
            {
                "id": f"dl_ext_{uuid4().hex[:8]}",
                "title": ev_title,
                "subject": str(ev.get("subject") or "").strip(),
                "category": str(ev.get("category") or "EVENT").upper(),
                "date": ev_date,
                "due_date": ev_date,
                "start_time": s_t if has_time else None,
                "end_time": e_t if has_time else None,
                "has_explicit_time": has_time,
                "time_label": f"{s_t}–{e_t}" if (has_time and s_t and e_t) else "During College",
                "venue": ev.get("venue"),
                "organizer": ev.get("organizer"),
                "registration_url": ev.get("registration_url") or source_url or None,
                "notes": ev.get("notes"),
                "item_type": "event",
                "source_type": "extension",
            }
        )

    conflicts: list[dict[str, Any]] = []
    if link_code and pool is not None:
        with pool.connection() as conn:
            linked = conn.execute(
                "SELECT 1 FROM telegram_links WHERE link_code = %s LIMIT 1",
                (link_code,),
            ).fetchone()
            if linked:
                # Build existing items for conflict check
                existing_items: list[dict[str, Any]] = []
                dl_rows = conn.execute(
                    "SELECT id, title, due_date::text AS due_date, start_time, end_time, time_label, "
                    "COALESCE(cancelled, FALSE) AS cancelled, COALESCE(conflict_acknowledged, FALSE) AS conflict_acknowledged "
                    "FROM study_deadlines WHERE link_code = %s",
                    (link_code,),
                ).fetchall()
                existing_items.extend(dl_rows)

                snap = conn.execute(
                    "SELECT weekly_timetable FROM user_context_snapshots WHERE link_code = %s LIMIT 1",
                    (link_code,),
                ).fetchone()
                wt = (snap or {}).get("weekly_timetable") or []
                for ev in normalized_events:
                    ev_dt = date.fromisoformat(ev["date"])
                    wk = ev_dt.strftime("%a").lower()[:3]
                    for w_item in wt:
                        if isinstance(w_item, dict) and str(w_item.get("day") or "").lower()[:3] == wk:
                            existing_items.append(
                                {
                                    "id": w_item.get("id") or f"wt_{w_item.get('title')}",
                                    "title": w_item.get("title"),
                                    "due_date": ev["date"],
                                    "start_time": w_item.get("start_time"),
                                    "end_time": w_item.get("end_time"),
                                    "time_label": f"{w_item.get('start_time')}–{w_item.get('end_time')}",
                                }
                            )

                conflicts = find_conflicts(normalized_events, existing_items)
                conflict_by_new: dict[str, list[str]] = {}
                for c in conflicts:
                    conflict_by_new.setdefault(c["new_id"], []).append(c["summary"])

                for ev in normalized_events:
                    c_summaries = conflict_by_new.get(ev["id"], [])
                    has_c = bool(c_summaries)
                    ev["has_conflict"] = has_c
                    ev["conflict_acknowledged"] = False
                    ev["conflict_summary"] = "; ".join(c_summaries) if has_c else None
                    conn.execute(
                        """
                        INSERT INTO study_deadlines (
                            id, title, subject_id, due_date, time_label, type, weight, completed, link_code,
                            item_type, start_time, end_time, has_explicit_time,
                            has_conflict, conflict_acknowledged, conflict_summary, venue, source_type, registration_url
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            ev["id"],
                            ev["title"],
                            None,
                            ev["date"],
                            ev["time_label"],
                            ev["category"],
                            ev["subject"] or "Extension",
                            False,
                            link_code,
                            "event",
                            ev["start_time"],
                            ev["end_time"],
                            ev["has_explicit_time"],
                            has_c,
                            False,
                            ev["conflict_summary"],
                            ev["venue"],
                            "extension",
                            ev["registration_url"],
                        ),
                    )

                for att in attendance:
                    if not isinstance(att, dict):
                        continue
                    subj_name = str(att.get("subject") or "").strip()
                    if not subj_name:
                        continue
                    attended_val = int(att.get("attended") or 0)
                    total_val = int(att.get("total") or 0)
                    pct_val = float(att.get("percentage") or (round(attended_val * 100.0 / total_val, 1) if total_val > 0 else 0.0))
                    conn.execute("DELETE FROM study_attendance WHERE link_code = %s AND LOWER(subject) = LOWER(%s)", (link_code, subj_name))
                    conn.execute(
                        "INSERT INTO study_attendance (link_code, subject, attended, total, percentage) VALUES (%s, %s, %s, %s, %s)",
                        (link_code, subj_name, attended_val, total_val, pct_val),
                    )

                for t_item in tasks:
                    if not isinstance(t_item, dict):
                        continue
                    t_title = str(t_item.get("title") or "").strip()[:120]
                    t_due = _normalize_due_date(str(t_item.get("due_date") or ""), today_ist)
                    if not t_title or not t_due:
                        continue
                    conn.execute(
                        """
                        INSERT INTO study_deadlines (
                            id, title, subject_id, due_date, time_label, type, weight, completed, link_code,
                            item_type, source_type
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            f"dl_ext_{uuid4().hex[:8]}",
                            t_title,
                            None,
                            t_due,
                            "11:59 PM",
                            "Task",
                            str(t_item.get("subject") or "Extension"),
                            False,
                            link_code,
                            "task",
                            "extension",
                        ),
                    )
                conn.commit()

    return {
        "detected_types": detected_types,
        "timetable": timetable,
        "attendance": attendance,
        "scores": scores,
        "events": normalized_events,
        "tasks": tasks,
        "conflicts": conflicts,
        "provider": provider_used,
        "summary": summary,
    }


GAP_ANALYSIS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "subjects": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"},
                    "code": {"type": "string"},
                    "average_score": {"type": "number"},
                },
                "required": ["id", "name", "code", "average_score"],
            },
        },
        "topics": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "id": {"type": "string"},
                    "subject": {"type": "string"},
                    "unit": {"type": "string"},
                    "name": {"type": "string"},
                    "mastery": {"type": "integer"},
                    "status": {"type": "string", "enum": ["critical", "weak", "moderate", "strong"]},
                    "gap_reason": {"type": "string"},
                    "estimated_hours": {"type": "number"},
                    "prerequisites": {"type": "array", "items": {"type": "string"}},
                },
                "required": [
                    "id", "subject", "unit", "name", "mastery",
                    "status", "gap_reason", "estimated_hours", "prerequisites",
                ],
            },
        },
        "edges": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "from_topic": {"type": "string"},
                    "to_topic": {"type": "string"},
                    "relation": {"type": "string", "enum": ["prerequisite", "builds_on"]},
                },
                "required": ["from_topic", "to_topic", "relation"],
            },
        },
    },
    "required": ["subjects", "topics", "edges"],
}


def _extract_upload_or_b64(
    upload_obj: Any,
    b64_str: str | None = None,
    mime_hint: str | None = None,
) -> tuple[bytes | None, str | None, str]:
    """Read uploaded file or base64 image; if digital PDF, return extracted layout text."""
    file_bytes: bytes | None = None
    mime_type: str | None = None
    extracted_text = ""

    if upload_obj is not None and hasattr(upload_obj, "read"):
        import asyncio
        # caller reads asynchronously before passing bytes if needed
        pass

    if b64_str:
        raw_b64 = b64_str.strip()
        if "," in raw_b64 and raw_b64.startswith("data:"):
            hdr, raw_b64 = raw_b64.split(",", 1)
            mime_type = hdr.split(";")[0].replace("data:", "").strip() or "image/jpeg"
        else:
            mime_type = (mime_hint or "image/jpeg").strip().lower()
        file_bytes = base64.b64decode(raw_b64)
        if mime_type == "application/pdf":
            pdf_t = extract_pdf_text(file_bytes, layout=True)
            if len(pdf_t.strip()) >= 30:
                extracted_text = pdf_t
                file_bytes = None
                mime_type = None

    return file_bytes, mime_type, extracted_text


@app.post("/api/analyze-gaps")
async def analyze_gaps(request: Request) -> dict[str, Any]:
    """Analyze uploaded or pasted grades and/or syllabus into subjects, topics, and prerequisite edges."""
    content_type_header = (request.headers.get("content-type") or "").lower()
    grades_text = ""
    syllabus_text = ""
    existing_topics: list[Any] = []
    image_bytes: bytes | None = None
    image_mime: str | None = None

    async def _read_upload(up: Any) -> tuple[bytes | None, str | None, str]:
        if up is None or not hasattr(up, "read"):
            return None, None, ""
        fb = await up.read(MAX_UPLOAD_BYTES + 1)
        if not fb:
            return None, None, ""
        if len(fb) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Uploaded file exceeds 10 MB limit.")
        mt = (getattr(up, "content_type", None) or "").strip().lower()
        fname = (getattr(up, "filename", None) or "").lower()
        if not mt or mt == "application/octet-stream":
            if fname.endswith(".pdf"):
                mt = "application/pdf"
            elif fname.endswith(".png"):
                mt = "image/png"
            elif fname.endswith(".webp"):
                mt = "image/webp"
            else:
                mt = "image/jpeg"
        if mt == "application/pdf":
            txt = extract_pdf_text(fb, layout=True)
            if len(txt.strip()) >= 30:
                return None, None, txt
        return fb, mt, ""

    if "application/json" in content_type_header:
        body = await request.json()
        body = body if isinstance(body, dict) else {}
        grades_text = str(body.get("grades_text") or "").strip()
        syllabus_text = str(body.get("syllabus_text") or "").strip()
        existing_topics = body.get("existing_topics") if isinstance(body.get("existing_topics"), list) else []
        for b64_key, mime_key, label in [
            ("grades_image_base64", "grades_mime_type", "GRADES"),
            ("syllabus_image_base64", "syllabus_mime_type", "SYLLABUS"),
        ]:
            if body.get(b64_key):
                fb, mt, txt = _extract_upload_or_b64(None, body.get(b64_key), body.get(mime_key))
                if txt:
                    if label == "GRADES":
                        grades_text = f"{grades_text}\n{txt}".strip()
                    else:
                        syllabus_text = f"{syllabus_text}\n{txt}".strip()
                elif fb and image_bytes is None:
                    image_bytes, image_mime = fb, mt
    else:
        form = await request.form()
        grades_text = str(form.get("grades_text") or "").strip()
        syllabus_text = str(form.get("syllabus_text") or "").strip()
        raw_existing = form.get("existing_topics_json")
        if raw_existing:
            try:
                parsed_ex = json.loads(str(raw_existing))
                if isinstance(parsed_ex, list):
                    existing_topics = parsed_ex
            except Exception:
                pass
        g_fb, g_mt, g_txt = await _read_upload(form.get("grades_file"))
        s_fb, s_mt, s_txt = await _read_upload(form.get("syllabus_file"))
        if g_txt:
            grades_text = f"{grades_text}\n{g_txt}".strip()
        if s_txt:
            syllabus_text = f"{syllabus_text}\n{s_txt}".strip()
        if g_fb:
            image_bytes, image_mime = g_fb, g_mt
        elif s_fb:
            image_bytes, image_mime = s_fb, s_mt

    if not grades_text and not syllabus_text and not image_bytes:
        raise HTTPException(status_code=400, detail="Provide grades, syllabus, or a file to analyze.")

    prompt = (
        "You are StudyOS Academic Gap Analyzer. Analyze the provided test grades/scores and/or subject syllabus "
        "and return ONLY a valid JSON object matching the schema:\n"
        '{"subjects": [{"id": "subj_...", "name": "...", "code": "...", "average_score": 65}], '
        '"topics": [{"id": "topic_...", "subject": "...", "unit": "Unit 1", "name": "...", "mastery": 50, '
        '"status": "critical|weak|moderate|strong", "gap_reason": "...", "estimated_hours": 2.0, "prerequisites": ["..."]}], '
        '"edges": [{"from_topic": "...", "to_topic": "...", "relation": "prerequisite|builds_on"}]}.\n'
        "RULES:\n"
        "1. status: critical (<45), weak (45-64), moderate (65-74), strong (75+).\n"
        "2. If ONLY a syllabus is provided (no grades), initialize topics at mastery=50 (moderate) with gap_reason='Baseline from syllabus'.\n"
        "3. If ONLY grades are provided, map scores onto EXISTING TOPICS if provided.\n"
        "4. If grades are given only at unit/subject level (e.g. 'Unit 3: 35%'), propagate that score to matching syllabus subtopics and set gap_reason='Inferred from Unit 3 score'.\n"
        "5. Build realistic prerequisite edges between foundational and advanced topics."
    )
    if existing_topics:
        prompt += f"\n\nEXISTING TOPICS:\n{json.dumps(existing_topics[:60], ensure_ascii=False)}"
    if grades_text:
        prompt += f"\n\nTEST GRADES / SCORES:\n{grades_text[:10000]}"
    if syllabus_text:
        prompt += f"\n\nSYLLABUS:\n{syllabus_text[:10000]}"

    try:
        parsed, provider_used = call_ai_json(
            prompt,
            file_bytes=image_bytes,
            mime_type=image_mime,
            response_schema=GAP_ANALYSIS_SCHEMA if not image_bytes else None,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gap analysis failed ({exc})") from exc

    if not isinstance(parsed, dict):
        raise HTTPException(status_code=502, detail="Unexpected Gap Analysis AI format.")

    return {
        "subjects": parsed.get("subjects") or [],
        "topics": parsed.get("topics") or [],
        "edges": parsed.get("edges") or [],
        "provider": provider_used,
    }


PREP_PLAN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "prep_blocks": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "date": {"type": "string"},
                    "start_time": {"type": "string"},
                    "end_time": {"type": "string"},
                    "subject": {"type": "string"},
                    "topic": {"type": "string"},
                    "focus_type": {"type": "string", "enum": ["learn", "repair_gap", "practice", "revision"]},
                    "priority": {"type": "integer"},
                    "reason": {"type": "string"},
                },
                "required": ["date", "start_time", "end_time", "subject", "topic", "focus_type", "priority", "reason"],
            },
        },
        "summary": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "total_hours": {"type": "number"},
                "gaps_targeted": {"type": "integer"},
                "unscheduled_warnings": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["total_hours", "gaps_targeted", "unscheduled_warnings"],
        },
    },
    "required": ["prep_blocks", "summary"],
}


def _fallback_prep_plan(
    exams: list[dict[str, Any]],
    topics: list[dict[str, Any]],
    free_windows: list[dict[str, Any]],
    reserve_final_24h: bool,
) -> dict[str, Any]:
    """Deterministic prerequisite-and-leverage-first prep scheduler fallback."""
    sorted_topics = sorted(
        topics or [{"name": "Core Revision", "subject": "General", "mastery": 50, "leverageScore": 50}],
        key=lambda t: (-float(t.get("leverageScore") or (100 - float(t.get("mastery") or 50))), float(t.get("mastery") or 50)),
    )
    blocks: list[dict[str, Any]] = []
    warnings: list[str] = []
    total_mins = 0
    gaps_targeted = sum(1 for t in sorted_topics if float(t.get("mastery") or 50) < 65)

    exam_dates = {str(ex.get("due_date") or ex.get("date") or ""): ex for ex in exams}
    t_idx = 0

    for win in free_windows:
        if t_idx >= len(sorted_topics) * 2:
            break
        w_date = str(win.get("date") or "")
        s_m = _hhmm_to_mins(win.get("start_time"))
        e_m = _hhmm_to_mins(win.get("end_time"))
        if not w_date or s_m is None or e_m is None or e_m - s_m < 45:
            continue

        # Check if within final 24h before an exam
        is_final_24h = False
        if reserve_final_24h:
            try:
                cur_d = date.fromisoformat(w_date)
                next_d = (cur_d + timedelta(days=1)).isoformat()
                if next_d in exam_dates or w_date in exam_dates:
                    is_final_24h = True
            except ValueError:
                pass

        topic = sorted_topics[t_idx % len(sorted_topics)]
        t_idx += 1
        mastery = float(topic.get("mastery") or topic.get("score") or 50)
        slot_dur = 90 if (mastery < 50 and e_m - s_m >= 90) else 60
        end_slot = min(e_m, s_m + slot_dur)
        focus = "revision" if is_final_24h else ("repair_gap" if mastery < 50 else ("practice" if mastery < 75 else "revision"))

        blocks.append(
            {
                "date": w_date,
                "start_time": f"{s_m // 60:02d}:{s_m % 60:02d}",
                "end_time": f"{end_slot // 60:02d}:{end_slot % 60:02d}",
                "subject": str(topic.get("subject") or "General"),
                "topic": str(topic.get("name") or "Topic"),
                "focus_type": focus,
                "priority": 1 if mastery < 50 else 2,
                "reason": "Final 24h active recall" if is_final_24h else f"Leverage {topic.get('leverageScore', 50)} ({int(mastery)}% mastery)",
            }
        )
        total_mins += end_slot - s_m

    if not blocks:
        warnings.append("No open free windows found before exam dates.")

    return {
        "prep_blocks": blocks,
        "summary": {
            "total_hours": round(total_mins / 60.0, 1),
            "gaps_targeted": gaps_targeted,
            "unscheduled_warnings": warnings,
        },
        "provider": "Deterministic Scheduler",
    }


@app.post("/api/generate-prep-plan")
def generate_prep_plan(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Generate a multi-day prerequisite-aware exam preparation schedule."""
    exams = payload.get("exams") if isinstance(payload.get("exams"), list) else []
    topics = payload.get("topics") if isinstance(payload.get("topics"), list) else []
    free_windows = payload.get("free_windows") if isinstance(payload.get("free_windows"), list) else []
    syllabus_text = str(payload.get("syllabus_text") or "").strip()
    daily_cap_weekday = float(payload.get("daily_cap_weekday") or 3)
    daily_cap_weekend = float(payload.get("daily_cap_weekend") or 6)
    reserve_final_24h = payload.get("reserve_final_24h", True) is not False
    today_ist = str(payload.get("today_ist") or datetime.now(IST).date().isoformat())

    prompt = (
        f"Today's IST date: {today_ist}. Return ONLY a valid JSON object matching the PREP_PLAN schema.\n"
        f"EXAMS: {json.dumps(exams[:12], ensure_ascii=False)}\n"
        f"TOPICS (ranked with mastery, prerequisites, leverageScore, downstreamCount): {json.dumps(topics[:40], ensure_ascii=False)}\n"
        f"FREE CALENDAR WINDOWS: {json.dumps(free_windows[:45], ensure_ascii=False)}\n"
        f"CONSTRAINTS: weekday_cap={daily_cap_weekday}h/day, weekend_cap={daily_cap_weekend}h/day, reserve_final_24h={reserve_final_24h}.\n"
        "RULES:\n"
        "1. Schedule weak prerequisites and high leverageScore topics FIRST.\n"
        "2. Give more time to mastery < 50% (repair_gap), moderate time to 50-74% (practice), brief recall to 75%+ (revision).\n"
        "3. Use ONLY times inside FREE CALENDAR WINDOWS (never overlap classes or events).\n"
        "4. If reserve_final_24h is true, place Active Recall / revision blocks in the 24h before each exam."
    )
    if syllabus_text:
        prompt += f"\nSYLLABUS NOTES:\n{syllabus_text[:5000]}"

    try:
        parsed, provider_used = call_ai_json(prompt, response_schema=PREP_PLAN_SCHEMA)
        if isinstance(parsed, dict) and isinstance(parsed.get("prep_blocks"), list):
            return {
                "prep_blocks": parsed["prep_blocks"],
                "summary": parsed.get("summary") or {"total_hours": 0, "gaps_targeted": 0, "unscheduled_warnings": []},
                "provider": provider_used,
            }
    except Exception as exc:
        print("PREP PLAN AI FALLBACK:", repr(exc))

    return _fallback_prep_plan(exams, topics, free_windows, reserve_final_24h)


TOPIC_FLOWCHART_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "nodes": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "id": {"type": "string"},
                    "step_type": {"type": "string", "enum": ["prereq", "concept", "formula", "example", "pitfall", "checkpoint"]},
                    "title": {"type": "string"},
                    "summary": {"type": "string"},
                    "action_items": {"type": "array", "items": {"type": "string"}},
                    "est_minutes": {"type": "integer"},
                    "self_check_question": {"type": ["string", "null"]},
                },
                "required": ["id", "step_type", "title", "summary", "action_items", "est_minutes", "self_check_question"],
            },
        },
        "edges": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "from": {"type": "string"},
                    "to": {"type": "string"},
                    "label": {"type": "string"},
                },
                "required": ["from", "to", "label"],
            },
        },
        "mermaid_code": {"type": "string"},
    },
    "required": ["nodes", "edges", "mermaid_code"],
}


@app.post("/api/topic-flowchart")
def generate_topic_flowchart(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Generate an actionable 5-7 step study flowchart tailored to a topic and mastery level."""
    subject = str(payload.get("subject") or "Subject").strip()
    topic = str(payload.get("topic") or "Topic").strip()
    mastery = int(payload.get("mastery") if payload.get("mastery") is not None else 50)
    gap_reason = str(payload.get("gap_reason") or "").strip()
    prerequisites = payload.get("prerequisites") if isinstance(payload.get("prerequisites"), list) else []
    focus_type = str(payload.get("focus_type") or "learn").strip()

    prompt = (
        f"Create a tailored 5-to-7 step study flowchart in JSON for:\n"
        f"Subject: {subject}\nTopic: {topic}\nCurrent Mastery: {mastery}%\n"
        f"Gap Reason: {gap_reason or 'General study'}\nPrerequisites: {json.dumps(prerequisites)}\nFocus Mode: {focus_type}\n\n"
        "Return ONLY valid JSON with keys: nodes, edges, mermaid_code.\n"
        "Each node: {id, step_type ('prereq'|'concept'|'formula'|'example'|'pitfall'|'checkpoint'), "
        "title, summary, action_items (2-3 concrete bullets), est_minutes (integer 5-25), self_check_question (string on checkpoint or null)}.\n"
        "Include a Mermaid v13 compatible 'flowchart TD' string in mermaid_code."
    )

    try:
        parsed, provider_used = call_ai_json(prompt, response_schema=TOPIC_FLOWCHART_SCHEMA)
        if isinstance(parsed, dict) and isinstance(parsed.get("nodes"), list):
            return {
                "nodes": parsed["nodes"],
                "edges": parsed.get("edges") or [],
                "mermaid_code": parsed.get("mermaid_code") or "flowchart TD\n  A[Start] --> B[Review]",
                "provider": provider_used,
            }
    except Exception as exc:
        print("FLOWCHART AI FALLBACK:", repr(exc))

    # Clean deterministic fallback if AI keys are not configured
    prereq_label = prerequisites[0] if prerequisites else f"{subject} Foundations"
    nodes = [
        {
            "id": "n1",
            "step_type": "prereq",
            "title": f"Verify Prerequisite: {prereq_label}",
            "summary": f"Confirm core definitions needed before tackling {topic}.",
            "action_items": [f"Skim key definitions in {prereq_label}", "Solve 1 warm-up example"],
            "est_minutes": 10,
            "self_check_question": None,
        },
        {
            "id": "n2",
            "step_type": "concept",
            "title": f"Core Concept: {topic}",
            "summary": f"Build mental model for {topic} ({mastery}% current mastery).",
            "action_items": ["Read core theorem/mechanism", "Write a 3-line summary in your own words"],
            "est_minutes": 15,
            "self_check_question": None,
        },
        {
            "id": "n3",
            "step_type": "formula",
            "title": "Key Rules & Formulas",
            "summary": f"Isolate the exact equations/syntax used in {topic}.",
            "action_items": ["List boundary conditions", "Highlight units/edge cases"],
            "est_minutes": 10,
            "self_check_question": None,
        },
        {
            "id": "n4",
            "step_type": "example",
            "title": "Worked Problem Walkthrough",
            "summary": "Trace 2 exam-style problems step by step without peeking at the solution.",
            "action_items": ["Attempt problem 1 timed (10m)", "Compare intermediate steps"],
            "est_minutes": 15,
            "self_check_question": None,
        },
        {
            "id": "n5",
            "step_type": "checkpoint",
            "title": "Active Recall Checkpoint",
            "summary": "Test yourself before closing the session.",
            "action_items": [f"Explain {topic} aloud in 60 seconds", "Solve 1 unseen variation"],
            "est_minutes": 10,
            "self_check_question": f"What is the most common mistake when applying {topic}, and how do you verify your final answer?",
        },
    ]
    edges = [
        {"from": "n1", "to": "n2", "label": "ready"},
        {"from": "n2", "to": "n3", "label": "next"},
        {"from": "n3", "to": "n4", "label": "apply"},
        {"from": "n4", "to": "n5", "label": "verify"},
    ]
    mermaid = "flowchart TD\n  n1[Prerequisite] --> n2[Core Concept]\n  n2 --> n3[Key Rules]\n  n3 --> n4[Worked Example]\n  n4 --> n5[Checkpoint]"
    return {"nodes": nodes, "edges": edges, "mermaid_code": mermaid, "provider": "Local Template"}
