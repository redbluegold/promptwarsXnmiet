"""Automated API tests for StudyOS FastAPI backend."""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any

from fastapi.testclient import TestClient

import api.index as app_module


class _FakeResult:
    def __init__(self, rows: list[dict[str, Any]] | None = None):
        self._rows = rows or []

    def fetchall(self) -> list[dict[str, Any]]:
        return list(self._rows)

    def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None


class _FakeConn:
    def __init__(self, store: dict[str, list[dict[str, Any]]]):
        self.store = store
        self.committed = False

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> _FakeResult:
        q = " ".join(sql.split()).upper()

        if q == "SELECT 1":
            return _FakeResult([{"?column?": 1}])

        if q.startswith("DELETE FROM STUDY_DEADLINES"):
            if params:
                code = str(params[0])
                self.store["deadlines"] = [d for d in self.store["deadlines"] if d.get("link_code") != code]
            else:
                self.store["deadlines"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM STUDY_SCHEDULE_ITEMS"):
            if params:
                code = str(params[0])
                self.store["schedule_items"] = [s for s in self.store["schedule_items"] if s.get("link_code") != code]
            else:
                self.store["schedule_items"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM TELEGRAM_LINKS"):
            if params:
                code = str(params[0])
                self.store["telegram_links"] = [l for l in self.store["telegram_links"] if l.get("link_code") != code]
            else:
                self.store["telegram_links"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM STUDY_TOPICS"):
            self.store["topics"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM STUDY_SUBJECTS"):
            self.store["subjects"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM STUDY_PREFERENCES"):
            self.store["preferences"].clear()
            return _FakeResult()

        if "FROM STUDY_SUBJECTS" in q and q.startswith("SELECT"):
            if params:
                target = str(params[0]).lower()
                matches = [
                    s
                    for s in self.store["subjects"]
                    if s["id"].lower() == target
                    or s["code"].lower() == target
                    or s["short_name"].lower() == target
                    or s["name"].lower() == target
                ]
                return _FakeResult(matches[:1])
            return _FakeResult(self.store["subjects"])

        if "FROM STUDY_TOPICS" in q and q.startswith("SELECT"):
            if len(params) == 2:
                sid, name = params[0], str(params[1]).lower()
                matches = [
                    t
                    for t in self.store["topics"]
                    if t["subject_id"] == sid and t["name"].lower() == name
                ]
                return _FakeResult(matches[:1])
            return _FakeResult(self.store["topics"])

        if "FROM TELEGRAM_LINKS" in q and q.startswith("SELECT"):
            if "WHERE LINK_CODE" in q and params:
                code = str(params[0])
                matches = [l for l in self.store["telegram_links"] if l["link_code"] == code]
                return _FakeResult(matches[:1])
            if "WHERE CHAT_ID" in q and params:
                cid = params[0]
                matches = [l for l in self.store["telegram_links"] if l["chat_id"] == cid]
                return _FakeResult(matches[:1])
            return _FakeResult(self.store["telegram_links"])

        if "FROM STUDY_DEADLINES" in q and q.startswith("SELECT"):
            if "WHERE LINK_CODE" in q and params:
                code = str(params[0])
                return _FakeResult([d for d in self.store["deadlines"] if d.get("link_code") == code])
            return _FakeResult(self.store["deadlines"])

        if "FROM STUDY_SCHEDULE_ITEMS" in q and q.startswith("SELECT"):
            if "WHERE LINK_CODE" in q and params:
                code = str(params[0])
                return _FakeResult([s for s in self.store["schedule_items"] if s.get("link_code") == code])
            return _FakeResult(self.store["schedule_items"])

        if "FROM STUDY_PREFERENCES" in q and q.startswith("SELECT"):
            return _FakeResult(self.store["preferences"])

        if q.startswith("INSERT INTO STUDY_SUBJECTS"):
            sid, code, name, short_name = params[:4]
            if not any(s["id"] == sid for s in self.store["subjects"]):
                self.store["subjects"].append(
                    {
                        "id": sid,
                        "code": code,
                        "name": name,
                        "short_name": short_name,
                        "credits": 3,
                        "color": "#38BDF8",
                    }
                )
            return _FakeResult([self.store["subjects"][-1]])

        if q.startswith("INSERT INTO STUDY_TOPICS"):
            tid, sid, name, score, days_to_exam, summary = params[:6]
            row = {
                "id": tid,
                "subject_id": sid,
                "name": name,
                "score": score,
                "prerequisites": [],
                "days_to_exam": days_to_exam,
                "est_hours": 2.0,
                "summary": summary,
            }
            self.store["topics"] = [t for t in self.store["topics"] if t["id"] != tid]
            self.store["topics"].append(row)
            return _FakeResult([row])

        if q.startswith("INSERT INTO TELEGRAM_LINKS"):
            cid, code = params[:2]
            self.store["telegram_links"] = [l for l in self.store["telegram_links"] if l["chat_id"] != cid]
            row = {"chat_id": cid, "link_code": code}
            self.store["telegram_links"].append(row)
            return _FakeResult([row])

        if q.startswith("INSERT INTO STUDY_DEADLINES"):
            did, title, sid, due_date, time_label, dtype, weight, completed = params[:8]
            link_code = params[8] if len(params) > 8 else None
            row = {
                "id": did,
                "title": title,
                "subject_id": sid,
                "due_date": str(due_date),
                "time_label": time_label,
                "type": dtype,
                "weight": weight,
                "completed": completed,
                "link_code": link_code,
            }
            self.store["deadlines"].append(row)
            return _FakeResult([row])

        return _FakeResult()

    def commit(self) -> None:
        self.committed = True


class _FakePool:
    def __init__(self):
        self.store: dict[str, list[dict[str, Any]]] = {
            "subjects": [],
            "topics": [],
            "deadlines": [],
            "schedule_items": [],
            "preferences": [],
            "telegram_links": [],
        }

    @contextmanager
    def connection(self):
        yield _FakeConn(self.store)


client = TestClient(app_module.app)


def test_health_unconfigured_and_connected(monkeypatch):
    monkeypatch.setattr(app_module, "pool", None)
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "database": "unconfigured"}

    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "database": "connected"}
    assert resp.headers["x-content-type-options"] == "nosniff"


def test_state_returns_empty_arrays_on_blank_db(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)

    resp = client.get("/api/state")
    assert resp.status_code == 200
    assert resp.json() == {
        "linked": False,
        "subjects": [],
        "topics": [],
        "deadlines": [],
        "schedule_items": [],
        "scheduleItems": [],
        "preferences": {},
    }


def test_sync_scores_and_reset(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)

    resp = client.post(
        "/api/sync-scores",
        json={
            "scores": [
                {
                    "subject": "Linear Algebra",
                    "topic": "Matrices & Determinants",
                    "score": 42,
                    "days_to_exam": 3,
                }
            ]
        },
    )
    assert resp.status_code == 200
    assert resp.json() == {"status": "synced", "count": 1}

    state = client.get("/api/state?code=STUDY-1234").json()
    assert state["linked"] is False
    assert len(state["subjects"]) == 1
    assert len(state["topics"]) == 1
    assert state["topics"][0]["score"] == 42

    reset_resp = client.post("/api/reset")
    assert reset_resp.status_code == 200
    assert reset_resp.json() == {"status": "reset"}

    after = client.get("/api/state").json()
    assert after["subjects"] == []
    assert after["topics"] == []


def test_sync_scores_rejects_invalid_score(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)

    resp = client.post(
        "/api/sync-scores",
        json={"scores": [{"subject": "Math", "topic": "Limits", "score": 150}]},
    )
    assert resp.status_code == 422


def test_telegram_start_and_gemini_deadline(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)
    monkeypatch.setattr(app_module, "send_telegram_reply", lambda *_args, **_kwargs: None)

    start_resp = client.post(
        "/api/telegram",
        json={"message": {"chat": {"id": 123}, "text": "/start"}},
    )
    assert start_resp.status_code == 200
    assert start_resp.json() == {"ok": True}
    assert len(fake_pool.store["deadlines"]) == 0
    assert len(fake_pool.store["telegram_links"]) == 0

    monkeypatch.setattr(
        app_module,
        "call_gemini_json",
        lambda *_args, **_kwargs: {
            "schedule_items": [],
            "exams": [
                {
                    "title": "Electrical Class Test",
                    "subject": "Electrical Engineering",
                    "due_date": "2026-12-18",
                }
            ],
        },
    )

    # Unlinked chat must not save deadlines
    unlinked_resp = client.post(
        "/api/telegram",
        json={
            "message": {
                "chat": {"id": 123},
                "text": "electrical mam is going to conduct a class test on 18th december",
            }
        },
    )
    assert unlinked_resp.status_code == 200
    assert len(fake_pool.store["deadlines"]) == 0

    # Pair chat 123 with STUDY-9999
    pair_resp = client.post(
        "/api/telegram",
        json={"message": {"chat": {"id": 123}, "text": "/connect STUDY-9999"}},
    )
    assert pair_resp.status_code == 200
    assert len(fake_pool.store["telegram_links"]) == 1

    # Linked chat saves deadline scoped to STUDY-9999
    msg_resp = client.post(
        "/api/telegram",
        json={
            "message": {
                "chat": {"id": 123},
                "text": "electrical mam is going to conduct a class test on 18th december",
            }
        },
    )
    assert msg_resp.status_code == 200
    assert msg_resp.json() == {"ok": True}
    assert len(fake_pool.store["deadlines"]) == 1
    assert fake_pool.store["deadlines"][0]["title"] == "Electrical Class Test"
    assert fake_pool.store["deadlines"][0]["link_code"] == "STUDY-9999"

    # Scoped /api/state checks
    assert client.get("/api/state").json()["deadlines"] == []
    assert client.get("/api/state?code=OTHER-0000").json()["linked"] is False
    scoped_state = client.get("/api/state?code=STUDY-9999").json()
    assert scoped_state["linked"] is True
    assert len(scoped_state["deadlines"]) == 1

    # Scoped reset clears only STUDY-9999
    assert client.post("/api/reset", json={"code": "STUDY-9999"}).status_code == 200
    assert client.get("/api/state?code=STUDY-9999").json()["linked"] is False
    assert len(fake_pool.store["deadlines"]) == 0


def test_parse_timetable_rejects_unsupported_and_empty_files():
    empty_resp = client.post(
        "/api/parse-timetable",
        files={"file": ("empty.pdf", b"", "application/pdf")},
    )
    assert empty_resp.status_code == 400

    bad_type = client.post(
        "/api/parse-timetable",
        files={"file": ("script.txt", b"hello", "text/plain")},
    )
    assert bad_type.status_code == 415
