"""StudyOS — FastAPI + Neon Postgres serverless API."""

from __future__ import annotations

import os
import re
from contextlib import asynccontextmanager
from datetime import date, timedelta
from typing import Any
from uuid import uuid4

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "").strip()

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
    scores: list[ScoreSyncItem]


def _slugify(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", value.strip().lower()).strip("_")
    return cleaned[:40] or "item"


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
    """Upsert synced topic mastery scores (and missing subjects) into Neon Postgres."""
    db = get_pool()
    synced_count = 0

    with db.connection() as conn:
        for item in payload.scores:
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


@app.post("/api/telegram")
def telegram_webhook(payload: dict[str, Any]) -> dict[str, bool]:
    """Parse forwarded Telegram messages into study_deadlines entries."""
    message = payload.get("message") or payload.get("edited_message") or {}
    text = (message.get("text") or "").strip()
    if not text or text.startswith("/"):
        return {"ok": True}

    default_due = (date.today() + timedelta(days=3)).isoformat()
    due_date = default_due
    subject_id: str | None = None
    title = text

    # Format 1: "Deadline: <title> | <subject> | <YYYY-MM-DD>"
    stripped = re.sub(r"^deadline\s*:\s*", "", text, flags=re.IGNORECASE).strip()
    if "|" in stripped:
        parts = [p.strip() for p in stripped.split("|") if p.strip()]
        if parts:
            title = parts[0]
        if len(parts) >= 2:
            subject_hint = parts[1]
            date_in_part = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", parts[1])
            if date_in_part and len(parts) == 2:
                due_date = date_in_part.group(1)
            else:
                subject_id = subject_hint
        if len(parts) >= 3:
            date_match = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", parts[2])
            if date_match:
                due_date = date_match.group(1)
    else:
        # Format 2: Any text containing a YYYY-MM-DD date
        date_match = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", stripped)
        if date_match:
            due_date = date_match.group(1)
            cleaned_title = re.sub(r"\b\d{4}-\d{2}-\d{2}\b", "", stripped).strip(" -|:,")
            if cleaned_title:
                title = cleaned_title
        else:
            title = stripped

    title = title[:120] or "Telegram Task"

    db = get_pool()
    with db.connection() as conn:
        resolved_subject_id: str | None = None
        if subject_id:
            row = conn.execute(
                """
                SELECT id FROM study_subjects
                WHERE LOWER(id) = LOWER(%s)
                   OR LOWER(code) = LOWER(%s)
                   OR LOWER(short_name) = LOWER(%s)
                   OR LOWER(name) = LOWER(%s)
                LIMIT 1
                """,
                (subject_id, subject_id, subject_id, subject_id),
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

    return {"ok": True}
