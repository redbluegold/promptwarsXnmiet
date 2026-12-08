"""StudyOS — FastAPI + Neon Postgres serverless API."""

from __future__ import annotations

import base64
import json
import os
import re
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
GEMINI_MODEL = "gemini-2.5-flash"
IST = timezone(timedelta(hours=5, minutes=30))

pool: ConnectionPool | None = None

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


app = FastAPI(title="StudyOS API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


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


def call_gemini_json(prompt: str, inline_part: dict[str, str] | None = None) -> Any:
    """Call Gemini REST API with minimal payload, 404 model fallback, and exact error surfacing."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise ValueError("GEMINI_API_KEY is missing")

    suffix = (
        "\n\nReturn ONLY a raw valid JSON array with no markdown or extra text."
        if "JSON array" in prompt
        else "\n\nReturn ONLY a raw valid JSON object with no markdown or extra text."
    )
    parts: list[dict[str, Any]] = []
    if inline_part is not None:
        parts.append({"inline_data": inline_part})
    parts.append({"text": prompt + suffix})

    body = {"contents": [{"parts": parts}]}
    headers = {"Content-Type": "application/json"}
    params = {"key": api_key}

    url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    resp = httpx.post(url, params=params, headers=headers, json=body, timeout=15.0)

    if resp.status_code == 404:
        models_resp = httpx.get(
            "https://generativelanguage.googleapis.com/v1beta/models",
            params=params,
            timeout=10.0,
        )
        if models_resp.status_code >= 400:
            raise RuntimeError(f"HTTP {models_resp.status_code}: {models_resp.text[:140]}")
        models = models_resp.json().get("models", [])

        excluded = ("image", "tts", "audio", "embedding")
        fallback_name: str | None = None
        any_gen_name: str | None = None
        for m in models:
            methods = m.get("supportedGenerationMethods") or []
            name = str(m.get("name") or "")
            lower_name = name.lower()
            if "generateContent" in methods and name and not any(bad in lower_name for bad in excluded):
                if "flash" in lower_name and fallback_name is None:
                    fallback_name = name
                if any_gen_name is None:
                    any_gen_name = name

        chosen_model = fallback_name or any_gen_name
        if not chosen_model:
            raise ValueError("No Gemini model supporting generateContent was found")

        retry_url = f"https://generativelanguage.googleapis.com/v1beta/{chosen_model}:generateContent"
        resp = httpx.post(retry_url, params=params, headers=headers, json=body, timeout=15.0)

    if resp.status_code >= 400:
        raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:140]}")

    data = resp.json()
    raw_text = data["candidates"][0]["content"]["parts"][0]["text"]
    return _parse_gemini_json(raw_text)


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health_check() -> dict[str, Any]:
    """Verify FastAPI service and optional Neon Postgres connectivity."""
    if pool is None:
        return {"status": "ok", "database": "unconfigured"}
    with pool.connection() as conn:
        conn.execute("SELECT 1")
    return {"status": "ok", "database": "connected"}


@app.get("/api/state")
def get_state() -> dict[str, Any]:
    """Fetch all StudyOS records stored in Neon Postgres."""
    db = get_pool()
    with db.connection() as conn:
        subjects = conn.execute("SELECT * FROM study_subjects ORDER BY code").fetchall()
        topics = conn.execute("SELECT * FROM study_topics ORDER BY name").fetchall()
        deadlines = conn.execute(
            "SELECT id, title, subject_id, due_date::text AS due_date, time_label, type, weight, completed "
            "FROM study_deadlines ORDER BY due_date ASC"
        ).fetchall()
        schedule_items = conn.execute("SELECT * FROM study_schedule_items").fetchall()
        pref_rows = conn.execute("SELECT key, value FROM study_preferences").fetchall()

    preferences = {row["key"]: row["value"] for row in pref_rows}
    return {
        "subjects": subjects,
        "topics": topics,
        "deadlines": deadlines,
        "scheduleItems": schedule_items,
        "preferences": preferences,
    }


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
            "Return ONLY a valid JSON array where each element has exact keys: "
            '"subject" (string), "topic" (string), "score" (integer 0-100), and "days_to_exam" (integer >= 1, default 7). '
            "If marks are a fraction like 18/25, convert to percentage 0-100. If no scores exist, return [].\n\n"
            f"WEBPAGE TEXT:\n{payload.raw_text.strip()[:15000]}"
        )
        try:
            extracted = call_gemini_json(prompt)
            if isinstance(extracted, list):
                for entry in extracted:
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


def send_telegram_reply(chat_id: int | None, text: str) -> None:
    """Send a Markdown reply back to a Telegram chat, failing silently if unconfigured."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token or chat_id is None:
        return
    try:
        httpx.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={"chat_id": chat_id, "text": text, "parse_mode": "Markdown"},
            timeout=5.0,
        )
    except Exception:
        pass


def _basic_parse_telegram_deadline(text: str, today_ist: date) -> tuple[str, str | None, str]:
    """Fallback regex/pipe parser when Gemini is unavailable or fails."""
    default_due = (today_ist + timedelta(days=3)).isoformat()
    due_date = default_due
    subject_hint: str | None = None
    title = text

    stripped = re.sub(r"^deadline\s*:\s*", "", text, flags=re.IGNORECASE).strip()
    if "|" in stripped:
        parts = [p.strip() for p in stripped.split("|") if p.strip()]
        if parts:
            title = parts[0]
        if len(parts) >= 2:
            date_in_part = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", parts[1])
            if date_in_part and len(parts) == 2:
                due_date = date_in_part.group(1)
            else:
                subject_hint = parts[1]
        if len(parts) >= 3:
            date_match = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", parts[2])
            if date_match:
                due_date = date_match.group(1)
    else:
        date_match = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", stripped)
        if date_match:
            due_date = date_match.group(1)
            cleaned_title = re.sub(r"\b\d{4}-\d{2}-\d{2}\b", "", stripped).strip(" -|:,")
            if cleaned_title:
                title = cleaned_title
        else:
            title = stripped

    return (title[:120] or "Telegram Task"), subject_hint, due_date


@app.post("/api/telegram")
def telegram_webhook(payload: dict[str, Any]) -> dict[str, bool]:
    """Handle /today summary command or parse forwarded messages into study_deadlines."""
    message = payload.get("message") or payload.get("edited_message") or {}
    text = (message.get("text") or "").strip()
    chat_id = (message.get("chat") or {}).get("id")

    if not text:
        return {"ok": True}

    now_ist = datetime.now(IST)
    today_ist = now_ist.date()

    # 1. /today command
    if text.lower().startswith("/today"):
        day_key = now_ist.strftime("%a").lower()[:3]
        day_name = now_ist.strftime("%A, %b %d")

        db = get_pool()
        with db.connection() as conn:
            classes = conn.execute(
                """
                SELECT title, time_label FROM study_schedule_items
                WHERE day_key = %s
                ORDER BY time_label ASC
                """,
                (day_key,),
            ).fetchall()

            deadlines = conn.execute(
                """
                SELECT title, due_date::text AS due_date
                FROM study_deadlines
                WHERE completed = FALSE AND due_date >= %s
                ORDER BY due_date ASC
                LIMIT 3
                """,
                (today_ist.isoformat(),),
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

    # 2. Handle /start and ignore any other slash bot commands
    if text.lower().startswith("/start"):
        send_telegram_reply(
            chat_id,
            "👋 StudyOS Bot connected! Forward any deadline or send /today.",
        )
        return {"ok": True}

    if text.startswith("/"):
        return {"ok": True}

    # 3. Parse messy group-chat / forwarded message with Gemini (fallback to basic parser)
    title: str | None = None
    subject_hint: str | None = None
    due_date: str | None = None
    fallback_note: str | None = None

    try:
        prompt = (
            f"Today's date in IST is {today_ist.isoformat()} ({now_ist.strftime('%A')}). "
            "Extract the academic deadline/event from this student message and return ONLY strict JSON "
            'with exact keys "title", "subject", and "due_date":\n'
            '- "title": short 2-5 word title (e.g., "Electrical Class Test").\n'
            '- "subject": inferred course name (e.g., "Electrical Engineering", "AI Lab", "Maths").\n'
            '- "due_date": exact date in "YYYY-MM-DD" format resolved relative to today\'s IST date.\n\n'
            f"MESSAGE:\n{text}"
        )
        parsed = call_gemini_json(prompt)
        if isinstance(parsed, list) and parsed:
            parsed = parsed[0]
        if isinstance(parsed, dict):
            raw_title = str(parsed.get("title") or "").strip()
            raw_subj = str(parsed.get("subject") or "").strip()
            raw_date = str(parsed.get("due_date") or "").strip()
            if raw_title:
                title = raw_title[:120]
            if raw_subj and raw_subj.lower() not in {"general", "telegram"}:
                subject_hint = raw_subj
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_date):
                due_date = raw_date
    except Exception as e:
        print("GEMINI ERROR:", repr(e))
        fallback_note = f"⚠️ Fallback ({type(e).__name__}: {str(e)[:80]})"

    if not title or not due_date:
        fb_title, fb_subj, fb_date = _basic_parse_telegram_deadline(text, today_ist)
        title = title or fb_title
        subject_hint = subject_hint or fb_subj
        due_date = due_date or fb_date

    db = get_pool()
    with db.connection() as conn:
        resolved_subject_id: str | None = None
        if subject_hint:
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
            resolved_subject_id = row["id"] if row else None

        conn.execute(
            """
            INSERT INTO study_deadlines (id, title, subject_id, due_date, time_label, type, weight, completed)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                f"dl_tg_{uuid4().hex[:8]}",
                title,
                resolved_subject_id,
                due_date,
                "11:59 PM",
                "Telegram",
                "Telegram",
                False,
            ),
        )
        conn.commit()

    subject_display = subject_hint or "General"
    reply_msg = f"✅ Saved to StudyOS:\n*{title}* ({subject_display})\nDue: {due_date}"
    if fallback_note:
        reply_msg = f"{reply_msg}\n{fallback_note}"
    send_telegram_reply(chat_id, reply_msg)

    return {"ok": True}


@app.post("/api/parse-timetable")
async def parse_timetable(file: UploadFile = File(...)) -> dict[str, Any]:
    """Extract class/lecture schedule items from an uploaded timetable PDF or image via Gemini."""
    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    mime_type = (file.content_type or "").strip().lower()
    if not mime_type or mime_type == "application/octet-stream":
        filename = (file.filename or "").lower()
        if filename.endswith(".pdf"):
            mime_type = "application/pdf"
        elif filename.endswith(".png"):
            mime_type = "image/png"
        elif filename.endswith(".webp"):
            mime_type = "image/webp"
        else:
            mime_type = "image/jpeg"

    prompt = (
        "Extract every class, lecture, lab, or tutorial session from this timetable. "
        "Return ONLY a valid JSON array where each object has exact keys: "
        '"title" (string), "day" (full weekday name like "Monday"), '
        '"start_time" (24h HH:MM like "09:00"), and "end_time" (24h HH:MM like "10:00"). '
        "If no schedule items are found, return []."
    )

    try:
        encoded_b64 = base64.b64encode(file_bytes).decode("ascii")
        extracted = call_gemini_json(
            prompt,
            inline_part={"mime_type": mime_type, "data": encoded_b64},
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Gemini timetable parsing failed: {exc}",
        ) from exc

    if not isinstance(extracted, list):
        raise HTTPException(status_code=502, detail="Unexpected Gemini response format.")

    db = get_pool()
    imported_items: list[dict[str, Any]] = []

    with db.connection() as conn:
        for entry in extracted:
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
            row = conn.execute(
                """
                INSERT INTO study_schedule_items (id, day_key, category, time_label, title, subject_id, meta)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING *
                """,
                (
                    item_id,
                    day_key,
                    "lecture",
                    time_label,
                    title[:80],
                    None,
                    "Imported via Gemini",
                ),
            ).fetchone()
            imported_items.append(row)

        conn.commit()

    return {
        "status": "imported",
        "count": len(imported_items),
        "items": imported_items,
    }
