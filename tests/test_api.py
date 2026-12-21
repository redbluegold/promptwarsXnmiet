"""Automated API tests for StudyOS FastAPI backend."""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any

from fastapi.testclient import TestClient

import api.index as app_module


class _FakeResult:
    def __init__(self, rows: list[dict[str, Any]] | None = None):
        self._rows = rows or []
        self.rowcount = len(self._rows)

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

        if q.startswith("DELETE FROM CONFIDENCE_LOGS"):
            if params:
                code = str(params[0])
                self.store["confidence_logs"] = [c for c in self.store["confidence_logs"] if c.get("link_code") != code]
            else:
                self.store["confidence_logs"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM STUDY_ATTENDANCE"):
            if params and "LOWER(SUBJECT)" in q:
                code, subj = str(params[0]), str(params[1]).lower()
                self.store["attendance"] = [
                    a for a in self.store["attendance"]
                    if not (a.get("link_code") == code and a.get("subject", "").lower() == subj)
                ]
            elif params:
                code = str(params[0])
                self.store["attendance"] = [a for a in self.store["attendance"] if a.get("link_code") != code]
            else:
                self.store["attendance"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM TELEGRAM_CHAT_HISTORY"):
            self.store["chat_history"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM USER_CONTEXT_SNAPSHOTS"):
            if params:
                code = str(params[0])
                self.store["snapshots"] = [s for s in self.store["snapshots"] if s.get("link_code") != code]
            else:
                self.store["snapshots"].clear()
            return _FakeResult()
        if q.startswith("DELETE FROM STUDY_DEADLINES"):
            if "WHERE ID =" in q and len(params) == 2:
                did, code = str(params[0]), str(params[1])
                self.store["deadlines"] = [d for d in self.store["deadlines"] if not (d["id"] == did and d.get("link_code") == code)]
            elif params:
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

        if "FROM CONFIDENCE_LOGS" in q and q.startswith("SELECT"):
            if "WHERE ID =" in q and len(params) == 2:
                lid, code = int(params[0]), str(params[1])
                matches = [c for c in self.store["confidence_logs"] if c["id"] == lid and c.get("link_code") == code]
                return _FakeResult(matches[:1])
            if params:
                code = str(params[0])
                return _FakeResult([c for c in self.store["confidence_logs"] if c.get("link_code") == code])
            return _FakeResult(self.store["confidence_logs"])

        if "FROM STUDY_ATTENDANCE" in q and q.startswith("SELECT"):
            if params:
                code = str(params[0])
                return _FakeResult([a for a in self.store["attendance"] if a.get("link_code") == code])
            return _FakeResult(self.store["attendance"])

        if "FROM USER_CONTEXT_SNAPSHOTS" in q and q.startswith("SELECT"):
            if params:
                code = str(params[0])
                matches = [s for s in self.store["snapshots"] if s.get("link_code") == code]
                return _FakeResult(matches[:1])
            return _FakeResult(self.store["snapshots"])

        if "FROM TELEGRAM_CHAT_HISTORY" in q and q.startswith("SELECT"):
            if params:
                cid = params[0]
                matches = [c for c in self.store["chat_history"] if c["chat_id"] == cid]
                return _FakeResult(list(reversed(matches))[:6])
            return _FakeResult(self.store["chat_history"])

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
            if "LOWER(TITLE)" in q and len(params) == 3:
                code, title_val, due_val = str(params[0]), str(params[1]).lower(), str(params[2])
                matches = [
                    d
                    for d in self.store["deadlines"]
                    if d.get("link_code") == code
                    and str(d.get("title", "")).lower() == title_val
                    and str(d.get("due_date", "")) == due_val
                ]
                return _FakeResult(matches[:1])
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

        if q.startswith("INSERT INTO CONFIDENCE_LOGS"):
            code, subj, topic, conf, note = params[:5]
            row = {
                "id": len(self.store["confidence_logs"]) + 1,
                "link_code": code,
                "subject": subj,
                "topic": topic,
                "confidence": conf,
                "note": note,
                "source": "telegram",
            }
            self.store["confidence_logs"].append(row)
            return _FakeResult([row])

        if q.startswith("INSERT INTO STUDY_ATTENDANCE"):
            code, subj, att, tot, pct = params[:5]
            row = {"link_code": code, "subject": subj, "attended": att, "total": tot, "percentage": pct}
            self.store["attendance"].append(row)
            return _FakeResult([row])

        if q.startswith("INSERT INTO USER_CONTEXT_SNAPSHOTS"):
            code, ch, wt, subj = params[:4]
            self.store["snapshots"] = [s for s in self.store["snapshots"] if s.get("link_code") != code]
            row = {
                "link_code": code,
                "college_hours": getattr(ch, "obj", ch),
                "weekly_timetable": getattr(wt, "obj", wt),
                "subjects": getattr(subj, "obj", subj),
            }
            self.store["snapshots"].append(row)
            return _FakeResult([row])

        if q.startswith("INSERT INTO TELEGRAM_CHAT_HISTORY"):
            cid, role, content = params[:3]
            row = {"id": len(self.store["chat_history"]) + 1, "chat_id": cid, "role": role, "content": content}
            self.store["chat_history"].append(row)
            return _FakeResult([row])

        if q.startswith("UPDATE STUDY_DEADLINES"):
            if "CONFLICT_ACKNOWLEDGED = TRUE" in q:
                did = str(params[0])
                matched = [d for d in self.store["deadlines"] if d["id"] == did]
                for d in matched:
                    d["conflict_acknowledged"] = True
                return _FakeResult(matched)
            if "SET START_TIME =" in q and len(params) == 5:
                st, et, tl, did, code = params[0], params[1], params[2], params[3], params[4]
                for d in self.store["deadlines"]:
                    if d["id"] == did and d.get("link_code") == code:
                        d["start_time"] = st
                        d["end_time"] = et
                        d["has_explicit_time"] = True
                        d["time_label"] = tl
                        return _FakeResult([d])
                return _FakeResult([])
            if "SET TITLE =" in q and len(params) == 8:
                nt, nd, ns, ne, nht, ntl, did, code = params
                for d in self.store["deadlines"]:
                    if d["id"] == did and d.get("link_code") == code:
                        d["title"] = nt
                        d["due_date"] = nd
                        d["start_time"] = ns
                        d["end_time"] = ne
                        d["has_explicit_time"] = nht
                        d["time_label"] = ntl
                        return _FakeResult([d])
                return _FakeResult([])

        if q.startswith("INSERT INTO TELEGRAM_LINKS"):
            cid, code = params[:2]
            self.store["telegram_links"] = [l for l in self.store["telegram_links"] if l["chat_id"] != cid]
            row = {"chat_id": cid, "link_code": code}
            self.store["telegram_links"].append(row)
            return _FakeResult([row])

        if q.startswith("INSERT INTO STUDY_DEADLINES"):
            did, title, sid, due_date, time_label, dtype, weight, completed = params[:8]
            link_code = params[8] if len(params) > 8 else None
            item_type = params[9] if len(params) > 9 else "task"
            start_time = params[10] if len(params) > 10 else None
            end_time = params[11] if len(params) > 11 else None
            has_explicit_time = params[12] if len(params) > 12 else False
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
                "item_type": item_type,
                "start_time": start_time,
                "end_time": end_time,
                "has_explicit_time": has_explicit_time,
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
            "snapshots": [],
            "chat_history": [],
            "attendance": [],
            "confidence_logs": [],
        }

    @contextmanager
    def connection(self):
        yield _FakeConn(self.store)


client = TestClient(app_module.app)


def test_health_unconfigured_and_connected(monkeypatch):
    monkeypatch.setattr(app_module, "pool", None)
    resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["database"] == "unconfigured"
    assert body["version"] == "ai-v3"
    assert set(["has_groq_key", "has_gemini_key", "has_pypdf"]).issubset(body.keys())

    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)
    resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["database"] == "connected"
    assert body["version"] == "ai-v3"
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
        "call_ai_json",
        lambda *_args, **_kwargs: (
            {
                "schedule_items": [],
                "exams": [
                    {
                        "title": "Electrical Class Test",
                        "subject": "Electrical Engineering",
                        "due_date": "2026-12-18",
                    }
                ],
            },
            "Groq",
        ),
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

    # Duplicate submission does not insert a second row
    dup_resp = client.post(
        "/api/telegram",
        json={
            "message": {
                "chat": {"id": 123},
                "text": "electrical mam is going to conduct a class test on 18th december",
            }
        },
    )
    assert dup_resp.status_code == 200
    assert len(fake_pool.store["deadlines"]) == 1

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


def test_smart_fallback_deadline_dates_and_subjects():
    anchor = app_module.date(2026, 12, 21)
    res1 = app_module.smart_fallback_deadline("Maths quiz on 25th Dec", anchor)
    assert res1["due_date"] == "2026-12-25"
    assert res1["subject"] == "Maths"
    assert res1["item_type"] == "event"
    assert res1["has_explicit_time"] is False

    res2 = app_module.smart_fallback_deadline("BEE lab submission tomorrow", anchor)
    assert res2["due_date"] == "2026-12-22"
    assert res2["subject"] == "Electrical"
    assert res2["item_type"] == "task"

    res3 = app_module.smart_fallback_deadline("Physics Viva at 2pm on 24th Dec", anchor)
    assert res3["due_date"] == "2026-12-24"
    assert res3["item_type"] == "event"
    assert res3["has_explicit_time"] is True
    assert res3["start_time"] == "14:00"
    assert res3["end_time"] == "15:00"

    res4 = app_module.smart_fallback_deadline("Chemistry Seminar morning on 26th Dec", anchor)
    assert res4["item_type"] == "event"
    assert res4["start_time"] == "09:00"
    assert res4["end_time"] == "12:00"


def test_parse_timetable_accepts_pasted_text(monkeypatch):
    monkeypatch.setattr(app_module, "pool", None)
    monkeypatch.setattr(
        app_module,
        "call_ai_json",
        lambda *_args, **_kwargs: (
            {
                "schedule_items": [
                    {
                        "title": "Maths",
                        "day": "Monday",
                        "start_time": "09:00",
                        "end_time": "10:00",
                    }
                ],
                "exams": [],
            },
            "Groq",
        ),
    )

    resp = client.post("/api/parse-timetable", json={"text": "Mon 9:00-10:00 Maths"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["provider"] == "Groq"
    assert body["count"] == 1
    assert body["schedule_items"][0]["title"] == "Maths"


def test_sync_context_and_callback_query(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)
    monkeypatch.setattr(app_module, "send_telegram_reply", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(app_module, "_answer_callback_query", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(app_module, "_edit_telegram_message", lambda *_args, **_kwargs: None)

    # Unlinked code should be ignored
    ignored = client.post(
        "/api/sync-context",
        json={"code": "STUDY-NEW1", "college_hours": {"start": "09:00", "end": "16:00"}, "weekly_timetable": [], "subjects": []},
    )
    assert ignored.status_code == 200
    assert ignored.json()["status"] == "ignored"

    # Link chat and sync context
    client.post("/api/telegram", json={"message": {"chat": {"id": 555}, "text": "/connect STUDY-NEW1"}})
    synced = client.post(
        "/api/sync-context",
        json={
            "code": "STUDY-NEW1",
            "college_hours": {"start": "09:00", "end": "16:00"},
            "weekly_timetable": [{"day": "thu", "start_time": "11:00", "end_time": "12:00", "title": "Chemistry", "category": "lecture"}],
            "subjects": ["Chemistry"],
        },
    )
    assert synced.status_code == 200
    assert synced.json()["status"] == "synced"
    assert len(fake_pool.store["snapshots"]) == 1

    # Seed a deadline and test inline callback slot selection
    fake_pool.store["deadlines"].append(
        {
            "id": "dl_tg_cb1",
            "title": "Chemistry Exam",
            "subject_id": None,
            "due_date": "2026-12-24",
            "time_label": "During College",
            "type": "Exam",
            "weight": "Chemistry",
            "completed": False,
            "link_code": "STUDY-NEW1",
            "item_type": "event",
            "start_time": None,
            "end_time": None,
            "has_explicit_time": False,
        }
    )
    cb_resp = client.post(
        "/api/telegram",
        json={
            "callback_query": {
                "id": "cb1",
                "data": "slot:dl_tg_cb1:11:00:12:00",
                "message": {"chat": {"id": 555}, "message_id": 99},
            }
        },
    )
    assert cb_resp.status_code == 200
    assert fake_pool.store["deadlines"][0]["start_time"] == "11:00"
    assert fake_pool.store["deadlines"][0]["end_time"] == "12:00"
    assert fake_pool.store["deadlines"][0]["has_explicit_time"] is True


def test_omni_parse_conflicts_and_acknowledge(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)
    monkeypatch.setattr(app_module, "send_telegram_reply", lambda *_args, **_kwargs: None)

    client.post("/api/telegram", json={"message": {"chat": {"id": 777}, "text": "/connect STUDY-OMNI"}})
    client.post(
        "/api/sync-context",
        json={
            "code": "STUDY-OMNI",
            "college_hours": {"start": "09:00", "end": "16:00"},
            "weekly_timetable": [
                {"id": "cls_1", "day": "thu", "start_time": "10:00", "end_time": "11:00", "title": "Maths Lecture", "category": "lecture"}
            ],
            "subjects": ["Maths"],
        },
    )

    monkeypatch.setattr(
        app_module,
        "call_ai_json",
        lambda *_args, **_kwargs: (
            {
                "detected_types": ["event", "attendance"],
                "timetable": [],
                "attendance": [{"subject": "Maths", "attended": 18, "total": 20, "percentage": 90.0}],
                "scores": [],
                "events": [
                    {
                        "title": "AI Workshop",
                        "subject": "AI Club",
                        "category": "CLUB",
                        "date": "2026-12-24",
                        "start_time": "10:00",
                        "end_time": "12:00",
                        "has_explicit_time": True,
                        "venue": "Auditorium",
                        "organizer": "AI Club",
                        "registration_url": None,
                        "notes": None,
                    }
                ],
                "tasks": [],
                "summary": "AI Workshop & Maths Attendance",
            },
            "Groq",
        ),
    )

    res = client.post(
        "/api/omni-parse",
        json={"text": "AI Workshop Dec 24 10-12", "link_code": "STUDY-OMNI"},
    )
    assert res.status_code == 200
    body = res.json()
    assert len(body["conflicts"]) == 1
    assert body["conflicts"][0]["kind"] == "hard"
    assert len(fake_pool.store["attendance"]) == 1

    state = client.get("/api/state?code=STUDY-OMNI").json()
    assert len(state["attendance"]) == 1

    ev_id = body["events"][0]["id"]
    ack = client.post("/api/acknowledge-conflict", json={"code": "STUDY-OMNI", "ids": [ev_id]})
    assert ack.status_code == 200


def test_analyze_gaps_prep_plan_flowchart_and_confidence(monkeypatch):
    fake_pool = _FakePool()
    monkeypatch.setattr(app_module, "pool", fake_pool)
    monkeypatch.setattr(app_module, "send_telegram_reply", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(app_module, "_answer_callback_query", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(app_module, "_edit_telegram_message", lambda *_args, **_kwargs: None)

    # 1. analyze-gaps
    monkeypatch.setattr(
        app_module,
        "call_ai_json",
        lambda *_args, **_kwargs: (
            {
                "subjects": [{"id": "subj_c", "name": "C Programming", "code": "CS101", "average_score": 40}],
                "topics": [
                    {
                        "id": "topic_ptr",
                        "subject": "C Programming",
                        "unit": "Unit 3",
                        "name": "Pointers",
                        "mastery": 30,
                        "status": "critical",
                        "gap_reason": "Inferred from Unit 3 score",
                        "estimated_hours": 3.0,
                        "prerequisites": [],
                    }
                ],
                "edges": [],
            },
            "Groq",
        ),
    )
    gap_res = client.post("/api/analyze-gaps", json={"grades_text": "Unit 3: 30%", "syllabus_text": "Unit 3: Pointers"})
    assert gap_res.status_code == 200
    assert gap_res.json()["topics"][0]["name"] == "Pointers"

    # 2. generate-prep-plan (with deterministic fallback)
    monkeypatch.setattr(app_module, "call_ai_json", lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("offline")))
    prep_res = client.post(
        "/api/generate-prep-plan",
        json={
            "exams": [{"title": "C Exam", "due_date": "2026-12-26"}],
            "topics": [{"name": "Pointers", "subject": "C Programming", "mastery": 30, "leverageScore": 140}],
            "free_windows": [{"date": "2026-12-22", "start_time": "18:00", "end_time": "21:00"}],
        },
    )
    assert prep_res.status_code == 200
    assert len(prep_res.json()["prep_blocks"]) >= 1

    # 3. topic-flowchart (with deterministic fallback)
    fc_res = client.post("/api/topic-flowchart", json={"subject": "C Programming", "topic": "Pointers", "mastery": 30})
    assert fc_res.status_code == 200
    assert len(fc_res.json()["nodes"]) >= 5

    # 4. Telegram log_confidence + fixgap callback
    client.post("/api/telegram", json={"message": {"chat": {"id": 888}, "text": "/connect STUDY-CONF"}})
    monkeypatch.setattr(
        app_module,
        "call_ai_json",
        lambda *_args, **_kwargs: (
            {
                "action": "log_confidence",
                "target_id": None,
                "title": "Three-Phase AC",
                "subject": "Basic Electrical",
                "item_type": None,
                "date": None,
                "start_time": None,
                "end_time": None,
                "has_explicit_time": False,
                "confidence": 2,
                "note": "Confused in today's lecture",
                "inferred_from": None,
                "needs_clarification": False,
                "clarification_options": [],
                "reply_text": None,
                "schedule_items": [],
                "exams": [],
            },
            "Groq",
        ),
    )
    conf_res = client.post(
        "/api/telegram",
        json={"message": {"chat": {"id": 888}, "text": "didn't understand three-phase AC in today's lecture"}},
    )
    assert conf_res.status_code == 200
    assert len(fake_pool.store["confidence_logs"]) == 1
    log_id = fake_pool.store["confidence_logs"][0]["id"]

    fix_res = client.post(
        "/api/telegram",
        json={"callback_query": {"id": "cb_fix", "data": f"fixgap:{log_id}", "message": {"chat": {"id": 888}, "message_id": 12}}},
    )
    assert fix_res.status_code == 200
    assert any("Fix Gap: Three-Phase AC" in d["title"] for d in fake_pool.store["deadlines"])
