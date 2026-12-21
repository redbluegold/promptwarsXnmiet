/**
 * StudyOS — Application Controller
 * Pure Vanilla JS powering Hero personalization, Weekly/Monthly/Deadlines views,
 * "+ Add" Manual Entry Modal, Smart Planner Engine (Auto-Plan & 72h Cram Mode),
 * vis-network Knowledge Graph, Mermaid.js Study Flow, Gap Finder, and Subject Comparison.
 */

(function () {
  "use strict";

  const BASE_DATA = window.STUDY_DATA;
  if (!BASE_DATA) {
    console.error("StudyOS: STUDY_DATA missing. Ensure data.js loads before app.js.");
    return;
  }

  // ---------------------------------------------------------------------------
  // Per-User Local Storage Engine
  // ---------------------------------------------------------------------------
  const USERS_KEY = "studyos_users";
  const ACTIVE_USER_KEY = "studyos_active_user";

  const STORAGE_KEYS = {
    name: "name",
    program: "program",
    overviewMode: "overviewMode",
    categories: "categories",
    completedDeadlines: "completedDeadlines",
    graphFilters: "graphFilters",
    flowSubject: "flowSubject",
    compareLeft: "compareLeft",
    compareRight: "compareRight",
    customEntries: "__customEntries__",
    autoPlannedBlocks: "autoPlannedBlocks",
    cramMode: "cramMode"
  };

  function readRawStorage(key, fallback = null) {
    try {
      const val = localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch {
      return fallback;
    }
  }

  function writeRawStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore storage quota or privacy mode errors
    }
  }

  function removeRawStorage(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }

  function readUsers() {
    try {
      const raw = readRawStorage(USERS_KEY, "[]");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeUsers(users) {
    writeRawStorage(USERS_KEY, JSON.stringify(users));
  }

  function createBlankUserData(user) {
    return {
      deadlines: [],
      schedule_items: [],
      subjects: [],
      topics: [],
      syncedIds: [],
      syncedAttendance: [],
      edges: [],
      flowcharts: {},
      activeTimer: null,
      processedConfidenceIds: [],
      telegramLinkCode: "",
      telegramConnected: false,
      preferences: {
        name: user ? user.name : BASE_DATA.student.defaultName,
        program: user && user.branch && user.semester
          ? `${user.branch} • ${user.semester}`
          : BASE_DATA.student.program,
        overviewMode: "weekly",
        categories: ["lecture", "deadline", "study", "extracurricular"],
        completedDeadlines: [],
        graphFilters: [],
        flowSubject: "",
        compareLeft: "",
        compareRight: "",
        autoPlannedBlocks: [],
        cramMode: false,
        holidayDates: [],
        attendance: {},
        collegeHours: { start: "09:00", end: "16:00" }
      }
    };
  }

  function getUserDataKey(userId) {
    return `studyos_data_${userId}`;
  }

  function loadUserData(userId, userObj = null) {
    if (!userId) return createBlankUserData(userObj);
    try {
      const raw = readRawStorage(getUserDataKey(userId), null);
      if (!raw) return createBlankUserData(userObj);
      const parsed = JSON.parse(raw);
      const base = createBlankUserData(userObj);
      return {
        deadlines: Array.isArray(parsed.deadlines) ? parsed.deadlines : [],
        schedule_items: Array.isArray(parsed.schedule_items) ? parsed.schedule_items : [],
        subjects: Array.isArray(parsed.subjects) ? parsed.subjects : [],
        topics: Array.isArray(parsed.topics) ? parsed.topics : [],
        syncedIds: Array.isArray(parsed.syncedIds) ? parsed.syncedIds : [],
        syncedAttendance: Array.isArray(parsed.syncedAttendance) ? parsed.syncedAttendance : [],
        edges: Array.isArray(parsed.edges) ? parsed.edges : [],
        flowcharts: parsed.flowcharts && typeof parsed.flowcharts === "object" ? parsed.flowcharts : {},
        activeTimer: parsed.activeTimer && typeof parsed.activeTimer === "object" ? parsed.activeTimer : null,
        processedConfidenceIds: Array.isArray(parsed.processedConfidenceIds) ? parsed.processedConfidenceIds : [],
        telegramLinkCode: typeof parsed.telegramLinkCode === "string" ? parsed.telegramLinkCode : "",
        telegramConnected: parsed.telegramConnected === true,
        preferences: { ...base.preferences, ...(parsed.preferences || {}) }
      };
    } catch {
      return createBlankUserData(userObj);
    }
  }

  let contextSyncTimer = null;

  function scheduleContextSync() {
    if (
      !activeUserId ||
      !currentUserData ||
      currentUserData.telegramConnected !== true ||
      !currentUserData.telegramLinkCode
    ) {
      return;
    }
    if (contextSyncTimer) clearTimeout(contextSyncTimer);
    contextSyncTimer = setTimeout(async () => {
      try {
        const collegeHours = (currentUserData.preferences && currentUserData.preferences.collegeHours) || {
          start: "09:00",
          end: "16:00"
        };
        const weeklyTimetable = (currentUserData.schedule_items || []).map((item) => {
          const r = parseTimeRangeToMins(item.time || item.time_label);
          return {
            id: item.id || "",
            day: item.dayKey || item.day_key || "mon",
            start_time: r.startMins !== null ? formatMinutes24(r.startMins) : collegeHours.start,
            end_time: r.endMins !== null ? formatMinutes24(r.endMins) : collegeHours.end,
            title: item.title || "",
            category: item.category || "lecture",
            subject: item.meta || ""
          };
        });
        const subjects = (currentUserData.subjects || []).map((s) => s.name || s.shortName || s.code);

        await fetch("/api/sync-context", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: currentUserData.telegramLinkCode,
            college_hours: collegeHours,
            weekly_timetable: weeklyTimetable,
            subjects
          })
        });
      } catch {
        // Offline / best-effort context snapshot sync
      }
    }, 800);
  }

  function saveUserData(userId, data, options = {}) {
    if (!userId) return;
    writeRawStorage(getUserDataKey(userId), JSON.stringify(data));
    if (!options.skipContextSync) {
      scheduleContextSync();
    }
  }

  let activeUserId = readRawStorage(ACTIVE_USER_KEY, "") || "";
  let activeUser = readUsers().find((u) => u.id === activeUserId) || null;
  if (!activeUser) activeUserId = "";
  let currentUserData = loadUserData(activeUserId, activeUser);

  function readStorage(key, fallback) {
    if (!activeUserId) return fallback;
    const prefs = currentUserData.preferences || {};
    if (Object.prototype.hasOwnProperty.call(prefs, key)) {
      const val = prefs[key];
      if (val === null || val === undefined) return fallback;
      return typeof val === "string" ? val : JSON.stringify(val);
    }
    return fallback;
  }

  function writeStorage(key, value) {
    if (!activeUserId) return;
    if (key === STORAGE_KEYS.customEntries) {
      currentUserData.subjects = customEntries.subjects;
      currentUserData.topics = customEntries.topics;
      currentUserData.deadlines = customEntries.deadlines;
      currentUserData.schedule_items = customEntries.scheduleItems;
      saveUserData(activeUserId, currentUserData);
      return;
    }
    let parsedVal = value;
    if (typeof value === "string" && (value.startsWith("[") || value.startsWith("{") || value === "true" || value === "false")) {
      try {
        parsedVal = JSON.parse(value);
      } catch {
        parsedVal = value;
      }
    }
    currentUserData.preferences[key] = parsedVal;
    saveUserData(activeUserId, currentUserData);
  }

  function readJsonStorage(key, fallback) {
    if (!activeUserId) return fallback;
    const prefs = currentUserData.preferences || {};
    if (Object.prototype.hasOwnProperty.call(prefs, key)) {
      return prefs[key] !== undefined ? prefs[key] : fallback;
    }
    return fallback;
  }

  // ---------------------------------------------------------------------------
  // Reactive Per-User Data Layer (Isolated per studyos_data_<userId>)
  // ---------------------------------------------------------------------------
  let customEntries = {
    subjects: currentUserData.subjects,
    topics: currentUserData.topics,
    deadlines: currentUserData.deadlines,
    scheduleItems: currentUserData.schedule_items
  };

  let activeSubjects = [];
  let activeTopics = [];
  let activeDeadlines = [];
  let activeWeeklyDays = [];
  let activeExtracurriculars = [];
  let subjectById = new Map();
  let topicById = new Map();
  let graphItemById = new Map();

  function normalizeSubject(s) {
    return {
      id: s.id,
      code: s.code,
      name: s.name,
      shortName: s.short_name || s.shortName || s.name,
      credits: s.credits ?? 3,
      color: s.color || "#38BDF8"
    };
  }

  function normalizeTopic(t) {
    return {
      id: t.id,
      subjectId: t.subject_id || t.subjectId,
      name: t.name,
      score: Number(t.score),
      prerequisites: Array.isArray(t.prerequisites) ? t.prerequisites : [],
      daysToExam: t.days_to_exam ?? t.daysToExam ?? null,
      estHours: t.est_hours ?? t.estHours ?? 2.0,
      summary: t.summary || ""
    };
  }

  function inferItemTypeFromTitle(title, typeHint) {
    const text = String(title || "");
    if (
      /\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|presentation|practical|seminar|workshop|club|meeting)\b/i.test(
        text
      )
    ) {
      return "event";
    }
    if (
      /\b(assignment|submission|submit|journal|homework|hw|form|upload|record)\b/i.test(text)
    ) {
      return "task";
    }
    if (typeHint && String(typeHint).toLowerCase() === "exam") return "event";
    return "task";
  }

  function normalizeDeadline(d) {
    const rawStart = d.start_time || d.startTime || null;
    const rawEnd = d.end_time || d.endTime || null;
    const hasExplicitTime = Boolean(
      (d.has_explicit_time ?? d.hasExplicitTime) && rawStart
    );
    let itemType = d.item_type || d.itemType || inferItemTypeFromTitle(d.title, d.type);
    // Retroactively classify existing untimed test/exam/viva/presentation/practical items as events
    if (
      !hasExplicitTime &&
      /\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|presentation|practical)\b/i.test(
        String(d.title || "")
      )
    ) {
      itemType = "event";
    }
    return {
      id: d.id,
      title: d.title,
      subjectId: d.subject_id ?? d.subjectId ?? null,
      dueDate: d.due_date || d.dueDate,
      time: d.time_label || d.time || (itemType === "event" ? "During College" : "11:59 PM"),
      type: d.type || (itemType === "event" ? "Exam" : "Task"),
      weight: d.weight || d.type || "",
      completed: Boolean(d.completed),
      itemType,
      startTime: hasExplicitTime ? rawStart : null,
      endTime: hasExplicitTime ? rawEnd : null,
      hasExplicitTime,
      badgeLabel: d.badge_label || d.badgeLabel || null,
      conflictAcknowledged: Boolean(d.conflict_acknowledged ?? d.conflictAcknowledged),
      hasConflict: Boolean(d.has_conflict ?? d.hasConflict),
      conflictSummary: d.conflict_summary || d.conflictSummary || null,
      venue: d.venue || null,
      sourceType: d.source_type || d.sourceType || "manual",
      registrationUrl: d.registration_url || d.registrationUrl || null
    };
  }

  function rebuildActiveData() {
    const mergedSubjects = [];
    const subjIndex = new Map();

    function upsertSubjectEntry(raw) {
      const s = normalizeSubject(raw);
      const existingIdx = mergedSubjects.findIndex(
        (m) =>
          m.id === s.id ||
          m.code.toLowerCase() === s.code.toLowerCase() ||
          m.name.toLowerCase() === s.name.toLowerCase()
      );
      if (existingIdx >= 0) {
        subjIndex.set(s.id, mergedSubjects[existingIdx].id);
      } else {
        mergedSubjects.push(s);
        subjIndex.set(s.id, s.id);
      }
    }

    customEntries.subjects.forEach(upsertSubjectEntry);
    activeSubjects = mergedSubjects;

    const mergedTopics = [];

    function upsertTopicEntry(raw) {
      const t = normalizeTopic(raw);
      const resolvedSubjId = subjIndex.get(t.subjectId) || t.subjectId;
      t.subjectId = resolvedSubjId;

      const existingIdx = mergedTopics.findIndex(
        (m) =>
          m.id === t.id ||
          (m.subjectId === t.subjectId && m.name.toLowerCase() === t.name.toLowerCase())
      );

      if (existingIdx >= 0) {
        mergedTopics[existingIdx] = {
          ...mergedTopics[existingIdx],
          score: t.score,
          daysToExam: t.daysToExam ?? mergedTopics[existingIdx].daysToExam,
          summary: t.summary || mergedTopics[existingIdx].summary
        };
      } else {
        mergedTopics.push(t);
      }
    }

    customEntries.topics.forEach(upsertTopicEntry);
    activeTopics = mergedTopics;

    const deadlineMap = new Map();
    for (const d of customEntries.deadlines) {
      const norm = normalizeDeadline(d);
      if (norm.subjectId && subjIndex.has(norm.subjectId)) {
        norm.subjectId = subjIndex.get(norm.subjectId);
      }
      deadlineMap.set(norm.id, norm);
    }
    activeDeadlines = Array.from(deadlineMap.values());

    activeExtracurriculars = [];

    const extraSchedule = customEntries.scheduleItems.map((item, idx) => {
      if (!item.id) {
        item.id = `sched_local_${idx}_${slugifyId("item", item.title || "block")}`;
      }
      return {
        id: item.id,
        dayKey: item.day_key || item.dayKey,
        dateIso: item.date_iso || item.dateIso || null,
        excludedDates: Array.isArray(item.excludedDates) ? item.excludedDates : [],
        category: item.category,
        time: item.time_label || item.time,
        title: item.title,
        subjectId: item.subject_id ?? item.subjectId ?? null,
        meta: item.meta || "",
        badgeLabel: item.badge_label || item.badgeLabel || null,
        conflictAcknowledged: Boolean(item.conflict_acknowledged ?? item.conflictAcknowledged),
        hasConflict: Boolean(item.has_conflict ?? item.hasConflict)
      };
    });

    const emptyWeekDays = [
      { key: "mon", label: "Mon" },
      { key: "tue", label: "Tue" },
      { key: "wed", label: "Wed" },
      { key: "thu", label: "Thu" },
      { key: "fri", label: "Fri" },
      { key: "sat", label: "Sat" },
      { key: "sun", label: "Sun" }
    ];

    activeWeeklyDays = emptyWeekDays.map((day) => {
      const dayItems = extraSchedule.filter((item) => item.dayKey === day.key);
      return {
        ...day,
        items: dayItems
      };
    });

    subjectById = new Map(activeSubjects.map((s) => [s.id, s]));
    topicById = new Map(activeTopics.map((t) => [t.id, t]));
    graphItemById = new Map(
      activeTopics.map((t) => [t.id, { ...t, isExtracurricular: false }])
    );
  }

  rebuildActiveData();

  // ---------------------------------------------------------------------------
  // Date & Domain Helpers
  // ---------------------------------------------------------------------------
  const now = new Date();
  const TODAY = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  function parseLocalDate(isoStr) {
    const [y, m, d] = isoStr.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function formatIsoDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function daysBetweenToday(isoStr) {
    const target = parseLocalDate(isoStr);
    const msPerDay = 1000 * 60 * 60 * 24;
    return Math.round((target - TODAY) / msPerDay);
  }

  function formatDaysLeft(days) {
    if (days < 0) return `${Math.abs(days)}d overdue`;
    if (days === 0) return "Due today";
    if (days === 1) return "1 day left";
    return `${days} days left`;
  }

  function formatShortDate(isoStr) {
    const date = parseLocalDate(isoStr);
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  function getMasteryTier(score) {
    if (score < 65) return "red";
    if (score < 80) return "amber";
    return "green";
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function slugifyId(prefix, label) {
    const clean = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 24);
    return `${prefix}_${clean || "item"}_${Date.now().toString(36).slice(-4)}`;
  }

  function getAncestorPrereqs(nodeId, visited = new Set()) {
    const item = graphItemById.get(nodeId);
    if (!item || !Array.isArray(item.prerequisites)) return visited;
    for (const prereqId of item.prerequisites) {
      if (!visited.has(prereqId)) {
        visited.add(prereqId);
        getAncestorPrereqs(prereqId, visited);
      }
    }
    return visited;
  }

  function computeDiagnosticGaps() {
    const gaps = [];

    for (const topic of activeTopics) {
      const directWeakPrereqs = (topic.prerequisites || [])
        .map((id) => topicById.get(id))
        .filter((p) => p && p.score < 65);

      const ancestorIds = Array.from(getAncestorPrereqs(topic.id));
      const indirectWeakPrereqs = ancestorIds
        .filter((id) => !(topic.prerequisites || []).includes(id))
        .map((id) => topicById.get(id))
        .filter((p) => p && p.score < 65);

      const isSelfWeak = topic.score < 65;
      const hasDirectWeakPrereq = directWeakPrereqs.length > 0;

      if (!isSelfWeak && !hasDirectWeakPrereq) {
        continue;
      }

      const causes = [];
      if (isSelfWeak) {
        causes.push(`Direct mastery gap (${topic.score}% < 65% threshold)`);
      }
      if (directWeakPrereqs.length > 0) {
        const prereqText = directWeakPrereqs
          .sort((a, b) => a.score - b.score)
          .map((p) => `${p.name} (${p.score}%)`)
          .join(", ");
        causes.push(`Weak prerequisite: ${prereqText}`);
      } else if (indirectWeakPrereqs.length > 0) {
        const rootText = indirectWeakPrereqs
          .sort((a, b) => a.score - b.score)
          .map((p) => `${p.name} (${p.score}%)`)
          .join(", ");
        causes.push(`Upstream gap: ${rootText}`);
      }

      const lowestPrereqScore = directWeakPrereqs.length
        ? Math.min(...directWeakPrereqs.map((p) => p.score))
        : 100;

      const severityScore =
        (isSelfWeak ? (70 - topic.score) * 2.2 + 100 : 0) +
        (hasDirectWeakPrereq ? (65 - lowestPrereqScore) * 1.4 + 40 : 0);

      gaps.push({
        topic,
        subject: subjectById.get(topic.subjectId),
        isSelfWeak,
        hasDirectWeakPrereq,
        directWeakPrereqs,
        causeText: causes.join(" • "),
        severityScore
      });
    }

    gaps.sort((a, b) => b.severityScore - a.severityScore || a.topic.score - b.topic.score);
    return gaps;
  }

  // ---------------------------------------------------------------------------
  // Global Interactive State
  // ---------------------------------------------------------------------------
  let visNetwork = null;
  let visNodesDataSet = null;
  let visEdgesDataSet = null;
  let selectedNodeId = null;
  let mermaidRenderCounter = 0;
  let currentWeekOffset = 0;
  let lastZoomPosition = { x: 0, y: 0 };

  const MIN_ZOOM = 0.5;
  const MAX_ZOOM = 2.0;
  const ZOOM_STEP = 0.2;

  let activeCategories = new Set(
    readJsonStorage(STORAGE_KEYS.categories, ["lecture", "deadline", "study", "extracurricular"])
  );

  const completedDeadlineIds = new Set(
    readJsonStorage(STORAGE_KEYS.completedDeadlines, [])
  );

  const defaultGroupKeys = [...activeSubjects.map((s) => s.id), "extracurricular"];
  const activeGraphGroups = new Set(
    readJsonStorage(STORAGE_KEYS.graphFilters, defaultGroupKeys)
  );

  let cramModeEnabled = readJsonStorage(STORAGE_KEYS.cramMode, false) === true;

  // Smart Planner auto-planned blocks: null on first visit -> generate default blocks; [] if user cleared
  const savedAutoBlocks = readStorage(STORAGE_KEYS.autoPlannedBlocks, null);
  let autoPlannedBlocks = savedAutoBlocks !== null ? readJsonStorage(STORAGE_KEYS.autoPlannedBlocks, []) : null;

  // ---------------------------------------------------------------------------
  // Smart Planner Engine (Auto-Plan Week & 72h Cram Mode)
  // ---------------------------------------------------------------------------
  function getDaysToExamForTopic(topic) {
    if (typeof topic.daysToExam === "number" && topic.daysToExam > 0) {
      return topic.daysToExam;
    }

    const matchingDeadlines = activeDeadlines
      .filter((d) => d.subjectId === topic.subjectId && !completedDeadlineIds.has(d.id))
      .map((d) => daysBetweenToday(d.dueDate))
      .filter((diff) => diff >= 0);

    if (matchingDeadlines.length > 0) {
      return Math.max(1, Math.min(...matchingDeadlines));
    }

    return 14;
  }

  /**
   * Parses time strings like "09:00 – 10:00", "05:30 – 06:45", "16:00–17:00", or "10:00 AM"
   * into [startMinutes, endMinutes] from midnight.
   */
  function parseTimeInterval(timeStr) {
    if (!timeStr) return null;
    const cleaned = timeStr.trim();

    // Single time with AM/PM (deadlines) -> 45 min reservation
    const singleMatch = cleaned.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (singleMatch) {
      let h = parseInt(singleMatch[1], 10);
      const m = parseInt(singleMatch[2], 10);
      const meridiem = singleMatch[3].toUpperCase();
      if (meridiem === "PM" && h < 12) h += 12;
      if (meridiem === "AM" && h === 12) h = 0;
      const start = h * 60 + m;
      return [start, start + 45];
    }

    // Range "HH:MM – HH:MM" or "HH:MM-HH:MM"
    const parts = cleaned.split(/[–-]/).map((p) => p.trim());
    if (parts.length !== 2) return null;

    function toMinutes(token, is24Hint) {
      const m = token.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
      if (!m) return null;
      let h = parseInt(m[1], 10);
      const mins = parseInt(m[2], 10);
      if (m[3]) {
        const mer = m[3].toUpperCase();
        if (mer === "PM" && h < 12) h += 12;
        if (mer === "AM" && h === 12) h = 0;
      } else if (!is24Hint && h >= 1 && h <= 7) {
        // Campus timetable convention: 01:00–07:30 without AM/PM are afternoon/evening hours
        h += 12;
      }
      return h * 60 + mins;
    }

    const uses24 = parts.some((p) => {
      const hour = parseInt(p.split(":")[0], 10);
      return hour >= 13;
    });

    const start = toMinutes(parts[0], uses24);
    let end = toMinutes(parts[1], uses24);
    if (start === null || end === null) return null;
    if (end <= start) end += 12 * 60;
    return [start, end];
  }

  function intervalsOverlap(a, b) {
    return a[0] < b[1] && b[0] < a[1];
  }

  function formatMinutes24(mins) {
    const h = String(Math.floor(mins / 60)).padStart(2, "0");
    const m = String(mins % 60).padStart(2, "0");
    return `${h}:${m}`;
  }

  function computeAutoPlanBlocks() {
    const gaps = computeDiagnosticGaps();
    if (!gaps.length) return [];

    // Rank all Gap Finder topics by urgency: (100 - score) / days_to_exam
    const ranked = gaps
      .map((gap) => {
        const daysToExam = getDaysToExamForTopic(gap.topic);
        const urgency = (100 - gap.topic.score) / daysToExam;
        return {
          ...gap,
          daysToExam,
          urgency
        };
      })
      .sort((a, b) => b.urgency - a.urgency);

    // Candidate 45-60 min non-overlapping windows per day
    const candidateWindows = [
      [8 * 60, 8 * 60 + 50],       // 08:00-08:50 (50m)
      [13 * 60, 13 * 60 + 50],     // 13:00-13:50 (50m)
      [14 * 60 + 15, 15 * 60 + 15],// 14:15-15:15 (60m)
      [16 * 60 + 30, 17 * 60 + 25],// 16:30-17:25 (55m)
      [19 * 60, 19 * 60 + 50],     // 19:00-19:50 (50m)
      [20 * 60 + 15, 21 * 60]      // 20:15-21:00 (45m)
    ];

    const monday = getMondayOfWeek(TODAY, 0);
    const dayBusyIntervals = activeWeeklyDays.map((day, idx) => {
      const dateObj = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + idx);
      const isoDate = formatIsoDate(dateObj);
      const intervals = [];

      for (const item of day.items) {
        const iv = parseTimeInterval(item.time);
        if (iv) intervals.push(iv);
      }

      for (const dl of activeDeadlines) {
        if (dl.dueDate === isoDate) {
          const iv = parseTimeInterval(dl.time);
          if (iv) intervals.push(iv);
        }
      }

      return intervals;
    });

    const planned = [];
    const perDayCount = new Array(activeWeeklyDays.length).fill(0);

    // Prefer open days starting from today (or cycling Mon-Sun) without overloading a single day
    const maxBlocks = Math.min(ranked.length, 8);

    for (let i = 0; i < maxBlocks; i++) {
      const entry = ranked[i];
      const topic = entry.topic;

      // Pick day with fewest planned blocks that has a free window
      const dayOrder = activeWeeklyDays
        .map((d, idx) => ({ idx, key: d.key, count: perDayCount[idx] }))
        .sort((a, b) => a.count - b.count || a.idx - b.idx);

      let placed = false;
      for (const candidateDay of dayOrder) {
        const busy = dayBusyIntervals[candidateDay.idx];
        for (const win of candidateWindows) {
          const conflict = busy.some((b) => intervalsOverlap(win, b));
          if (!conflict) {
            busy.push(win);
            perDayCount[candidateDay.idx] += 1;
            planned.push({
              id: `plan_${topic.id}_${candidateDay.key}`,
              dayKey: candidateDay.key,
              category: "study",
              time: `${formatMinutes24(win[0])}–${formatMinutes24(win[1])}`,
              title: `Revise: ${topic.name}`,
              topicId: topic.id,
              subjectId: topic.subjectId,
              urgency: Number(entry.urgency.toFixed(1)),
              daysToExam: entry.daysToExam,
              autoPlanned: true
            });
            placed = true;
            break;
          }
        }
        if (placed) break;
      }
    }

    return planned;
  }

  function getCramTriageContext() {
    const urgentDeadlines = activeDeadlines.filter((dl) => {
      if (completedDeadlineIds.has(dl.id)) return false;
      const diff = daysBetweenToday(dl.dueDate);
      return diff >= 0 && diff <= 3;
    });

    const urgentSubjectIds = new Set(urgentDeadlines.map((d) => d.subjectId).filter(Boolean));

    const cramTopics = computeDiagnosticGaps()
      .filter(
        (g) =>
          urgentSubjectIds.has(g.topic.subjectId) ||
          (typeof g.topic.daysToExam === "number" && g.topic.daysToExam <= 3)
      )
      .map((g) => ({
        ...g,
        daysToExam: getDaysToExamForTopic(g.topic),
        urgency: (100 - g.topic.score) / getDaysToExamForTopic(g.topic)
      }))
      .sort((a, b) => b.urgency - a.urgency);

    const cramTopicIds = new Set(cramTopics.map((t) => t.topic.id));
    return { urgentDeadlines, urgentSubjectIds, cramTopics, cramTopicIds };
  }

  function updatePlannerUI() {
    const statusEl = document.getElementById("planner-status-text");

    const blocksCount = Array.isArray(autoPlannedBlocks) ? autoPlannedBlocks.length : 0;

    if (statusEl) {
      if (blocksCount > 0) {
        const topTitle = autoPlannedBlocks[0].title.replace(/^Revise:\s*/, "");
        statusEl.textContent = `${blocksCount} priority blocks scheduled • Top urgency: ${topTitle}`;
      } else {
        statusEl.textContent = "Ready to optimize weekly focus slots";
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Sticky Navbar & Hero Section
  // ---------------------------------------------------------------------------
  function initStickyNav() {
    const nav = document.getElementById("sticky-nav");
    const navLinks = Array.from(document.querySelectorAll(".nav-link"));

    if (nav && activeUserId) {
      nav.classList.add("visible");
    }

    const sectionIds = ["weekly-overview", "knowledge-graph", "study-flow", "gap-finder", "compare"];
    const observedEls = sectionIds.map((id) => document.getElementById(id)).filter(Boolean);

    if ("IntersectionObserver" in window && observedEls.length) {
      const sectionObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              navLinks.forEach((link) => {
                link.classList.toggle("active", link.dataset.section === entry.target.id);
              });
            }
          }
        },
        { rootMargin: "-35% 0px -50% 0px", threshold: 0.05 }
      );
      observedEls.forEach((el) => sectionObserver.observe(el));
    }
  }

  function refreshHeroStatus() {
    const statusText = document.getElementById("hero-status-text");
    const programEl = document.getElementById("hero-program");
    const nameDisplay = document.getElementById("student-name-display");
    const userAvatar = document.getElementById("active-user-avatar");
    const userNamePill = document.getElementById("active-user-name");
    const popoverDesc = document.getElementById("popover-desc");

    const displayName =
      readStorage(STORAGE_KEYS.name, activeUser ? activeUser.name : BASE_DATA.student.defaultName) ||
      BASE_DATA.student.defaultName;

    if (nameDisplay) nameDisplay.textContent = displayName;
    if (userNamePill) userNamePill.textContent = displayName;
    if (userAvatar) userAvatar.textContent = displayName.trim().charAt(0).toUpperCase() || "S";
    if (programEl) {
      programEl.textContent = readStorage(STORAGE_KEYS.program, BASE_DATA.student.program);
    }
    if (popoverDesc && activeUser) {
      popoverDesc.textContent = `All schedule, score, and deadline data for ${displayName} is stored privately in this browser under studyos_data_${activeUser.id}.`;
    }

    if (!statusText) return;

    const criticalTopicsCount = activeTopics.filter((t) => t.score < 65).length;
    const weekDeadlinesCount = activeDeadlines.filter((d) => {
      if (completedDeadlineIds.has(d.id)) return false;
      const diff = daysBetweenToday(d.dueDate);
      return diff >= 0 && diff <= 7;
    }).length;

    const upcomingFallback =
      weekDeadlinesCount > 0
        ? weekDeadlinesCount
        : activeDeadlines.filter((d) => !completedDeadlineIds.has(d.id) && daysBetweenToday(d.dueDate) >= 0).length;

    statusText.textContent = `${criticalTopicsCount} critical gaps flagged • ${upcomingFallback} deadlines this week`;
  }

  function initHero() {
    const programEl = document.getElementById("hero-program");
    const nameBtn = document.getElementById("student-name-btn");
    const nameDisplay = document.getElementById("student-name-display");
    const nameInput = document.getElementById("student-name-input");

    if (programEl) {
      programEl.textContent = BASE_DATA.student.program;
    }

    const savedName = readStorage(STORAGE_KEYS.name, BASE_DATA.student.defaultName);
    nameDisplay.textContent = savedName;

    function openNameEditor() {
      nameInput.value = nameDisplay.textContent.trim();
      nameBtn.classList.add("hidden");
      nameInput.classList.remove("hidden");
      nameInput.focus();
      nameInput.select();
    }

    function commitNameEditor(save = true) {
      if (save) {
        const nextName = nameInput.value.trim();
        if (nextName) {
          nameDisplay.textContent = nextName;
          writeStorage(STORAGE_KEYS.name, nextName);
        }
      }
      nameInput.classList.add("hidden");
      nameBtn.classList.remove("hidden");
    }

    nameBtn.addEventListener("click", openNameEditor);
    nameInput.addEventListener("blur", () => commitNameEditor(true));
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitNameEditor(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        commitNameEditor(false);
      }
    });

    refreshHeroStatus();
  }

  // ---------------------------------------------------------------------------
  // 2. Weekly Overview (Weekly, Monthly, Direct Deadlines, Smart Planner)
  // ---------------------------------------------------------------------------
  function getSortedDeadlines() {
    return activeDeadlines
      .map((dl) => ({
        ...dl,
        daysLeft: daysBetweenToday(dl.dueDate),
        subject: subjectById.get(dl.subjectId)
      }))
      .sort((a, b) => a.daysLeft - b.daysLeft);
  }

  function toggleDeadlineDone(deadlineId) {
    if (!deadlineId) return;
    if (completedDeadlineIds.has(deadlineId)) {
      completedDeadlineIds.delete(deadlineId);
    } else {
      completedDeadlineIds.add(deadlineId);
    }
    writeStorage(STORAGE_KEYS.completedDeadlines, JSON.stringify(Array.from(completedDeadlineIds)));
    refreshHeroStatus();
    renderWeeklyGrid();
    updatePlannerUI();
  }

  function getMondayOfWeek(baseDate, offsetWeeks = 0) {
    const dayOfWeek = baseDate.getDay();
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    return new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate() + diffToMon + offsetWeeks * 7
    );
  }

  function parseTimeRangeToMins(rangeStr) {
    const clean = String(rangeStr || "").replace(/\s+/g, "");
    const parts = clean.split(/[–-]/);
    const toM = (s) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(s || "");
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const startMins = toM(parts[0]);
    const endMins = toM(parts[1]);
    return {
      startMins,
      endMins: endMins !== null ? endMins : startMins !== null ? startMins + 60 : null
    };
  }

  function getIstNowInfo() {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(new Date());
    const map = {};
    parts.forEach((p) => {
      map[p.type] = p.value;
    });
    const hh = Number(map.hour || 0) % 24;
    const mm = Number(map.minute || 0);
    return {
      isoDate: `${map.year}-${map.month}-${map.day}`,
      mins: hh * 60 + mm,
      label: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
    };
  }

  function getSubjectAttendanceStats(title) {
    const att = (currentUserData.preferences && currentUserData.preferences.attendance) || {};
    const keyPrefix = `${String(title || "").trim().toLowerCase()}::`;
    let present = 0;
    let total = 0;
    Object.entries(att).forEach(([k, val]) => {
      if (!k.startsWith(keyPrefix)) return;
      if (val === "present") {
        present += 1;
        total += 1;
      } else if (val === "absent") {
        total += 1;
      }
    });
    if (total === 0) return null;
    return { present, total, pct: Math.round((present / total) * 100) };
  }

  function buildEnrichedWeeklyDays(offsetWeeks = 0) {
    const monday = getMondayOfWeek(TODAY, offsetWeeks);
    const studyBlocks = Array.isArray(autoPlannedBlocks) ? autoPlannedBlocks : [];
    const defaultCollege = (currentUserData.preferences && currentUserData.preferences.collegeHours) || {
      start: "09:00",
      end: "16:00"
    };
    const holidays = new Set((currentUserData.preferences && currentUserData.preferences.holidayDates) || []);

    return activeWeeklyDays.map((templateDay, idx) => {
      const dateObj = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + idx);
      const isoDate = formatIsoDate(dateObj);
      const dateLabel = dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const isPast = dateObj.getTime() < TODAY.getTime();
      const isToday = dateObj.getTime() === TODAY.getTime();
      const isHoliday = holidays.has(isoDate);

      const rawSchedItems = templateDay.items
        .filter((item) => {
          if (item.dateIso) return item.dateIso === isoDate;
          if (Array.isArray(item.excludedDates) && item.excludedDates.includes(isoDate)) return false;
          return true;
        })
        .map((item) => ({ ...item }));

      const CATEGORY_SYNONYMS = {
        CLASS: "CLASS", LECTURE: "CLASS", LAB: "CLASS", PRACTICAL: "CLASS", TUTORIAL: "CLASS", PERIOD: "CLASS", COURSE: "CLASS",
        EXAM: "EXAM", TEST: "EXAM", QUIZ: "EXAM", VIVA: "EXAM", PRESENTATION: "EXAM", ASSESSMENT: "EXAM", MIDSEM: "EXAM", ENDSEM: "EXAM",
        STUDY: "STUDY", REVISION: "STUDY", PREP: "STUDY", SELF_STUDY: "STUDY", "SELF-STUDY": "STUDY", FOCUS: "STUDY",
        DUE: "DUE", TASK: "DUE", ASSIGNMENT: "DUE", HOMEWORK: "DUE", SUBMISSION: "DUE", DEADLINE: "DUE",
        CLUB: "CLUB", EXTRACURRICULAR: "CLUB", SPORT: "CLUB", SPORTS: "CLUB", CLUBS: "CLUB", WORKSHOP: "CLUB", EVENT: "CLUB", REHEARSAL: "CLUB", HACKATHON: "CLUB",
        PERSONAL: "PERSONAL", LEISURE: "PERSONAL", HOBBY: "PERSONAL", GYM: "PERSONAL", WORKOUT: "PERSONAL", MOVIE: "PERSONAL", ERRAND: "PERSONAL", SOCIAL: "PERSONAL", HEALTH: "PERSONAL"
      };

      const CANONICAL_LABELS = {
        CLASS: "Class / Period",
        EXAM: "Exam / Test",
        STUDY: "Study Block",
        DUE: "Assignment / Due",
        CLUB: "Extracurricular",
        PERSONAL: "Personal / Leisure"
      };

      function normalizeCategory(rawCategory, fallback = "PERSONAL") {
        const token = String(rawCategory || "").trim().toUpperCase().replace(/\s+/g, "_");
        if (!token) return fallback;
        return CATEGORY_SYNONYMS[token] || fallback;
      }

      function canonicalToInternalCategory(canon) {
        const c = normalizeCategory(canon, "PERSONAL");
        if (c === "CLASS") return "lecture";
        if (c === "EXAM") return "exam";
        if (c === "STUDY") return "study";
        if (c === "DUE") return "deadline";
        return "extracurricular";
      }

      function getLearnedCategoriesMap() {
        if (!currentUserData.learnedCategories || typeof currentUserData.learnedCategories !== "object") {
          currentUserData.learnedCategories = {};
        }
        return currentUserData.learnedCategories;
      }

      function normalizeTitleKey(title) {
        return String(title || "").trim().toLowerCase().replace(/\s+/g, " ");
      }

      function classifyLocally(title) {
        const key = normalizeTitleKey(title);
        if (!key) return null;
        const learned = getLearnedCategoriesMap();
        if (learned[key]) {
          const cat = normalizeCategory(learned[key]);
          return { category: cat, reason: "Learned from your correction" };
        }
        if (/\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|practical|presentation)\b/i.test(key)) {
          return { category: "EXAM", reason: "Assessment keyword" };
        }
        if (/\b(assignment|submission|submit|journal|homework|hw|deadline|due)\b/i.test(key)) {
          return { category: "DUE", reason: "Submission keyword" };
        }
        if (/\b(self[\s-]?study|revision|revise|prep|practice|focus\s+block)\b/i.test(key)) {
          return { category: "STUDY", reason: "Study/revision keyword" };
        }
        if (/\b(badminton|football|cricket|basketball|tennis|swim(?:ming)?|club|drama|rehearsal|music|dance|hackathon|workshop|match|sport|sports)\b/i.test(key)) {
          return { category: "CLUB", reason: "Club/sport/extracurricular" };
        }
        if (/\b(movie|cinema|film|gym|workout|outing|dinner|lunch|party|hangout|errand|doctor|dentist|rest|nap|personal)\b/i.test(key)) {
          return { category: "PERSONAL", reason: "Personal/leisure" };
        }
        const knownSubjs = (currentUserData.subjects || []).map((s) => String(s.name || s.shortName || "").trim().toLowerCase()).filter(Boolean);
        for (const s of knownSubjs) {
          if (s && (key.includes(s) || s.includes(key))) {
            return { category: "CLASS", reason: `Matches subject: ${s}` };
          }
        }
        return null;
      }

      const EXTRACURRICULAR_RE = /\b(badminton|football|cricket|basketball|tennis|swim(?:ming)?|gym|workout|movie|cinema|film|sport|sports|club|drama|rehearsal|music|dance|match|outing|dinner|lunch|party|hangout|gaming|personal|leisure)\b/i;
      const ACADEMIC_EVENT_RE = /\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|practical|presentation|lab|lecture|class)\b/i;
      const STUDY_KW_RE = /\b(self[\s-]?study|study|revision|revise|prep|mock\s+test|practice)\b/i;

      function isCollegeContainerTitle(title, itemObj) {
        if (itemObj && (itemObj.is_container || itemObj.isContainer)) return true;
        return /\bcollege\s*(time|hours)\b/i.test(String(title || ""));
      }

      function inferScheduleCategory(item) {
        const key = normalizeTitleKey(item.title);
        const learned = getLearnedCategoriesMap();
        if (key && learned[key]) {
          return canonicalToInternalCategory(learned[key]);
        }
        const rawCat = String(item.badgeLabel || item.badge_label || item.category || "lecture").toLowerCase();
        const title = String(item.title || "");
        if (EXTRACURRICULAR_RE.test(title) && !ACADEMIC_EVENT_RE.test(title)) {
          return "extracurricular";
        }
        if (["extracurricular", "club", "sport", "personal", "leisure"].includes(rawCat)) {
          return "extracurricular";
        }
        if (rawCat === "exam") return "exam";
        if (rawCat === "study" || STUDY_KW_RE.test(title)) return "study";
        return rawCat;
      }

      const collegeBlock = rawSchedItems.find((it) => isCollegeContainerTitle(it.title, it));
      const collegeWindowStr = collegeBlock ? collegeBlock.time : `${defaultCollege.start}–${defaultCollege.end}`;
      const collegeRange = parseTimeRangeToMins(collegeWindowStr);
      const collegeStartMins = collegeRange.startMins ?? 9 * 60;

      const items = rawSchedItems.map((item) => {
        const isCollegeContainer = isCollegeContainerTitle(item.title, item);
        const { startMins, endMins } = parseTimeRangeToMins(item.time);
        const normalizedCat = isCollegeContainer ? item.category : inferScheduleCategory(item);
        return {
          ...item,
          category: normalizedCat,
          isCollegeContainer,
          effectiveStartMins: startMins ?? 9 * 60,
          effectiveEndMins: endMins ?? (startMins !== null ? startMins + 60 : 10 * 60),
          isTimedSlot: !isCollegeContainer && startMins !== null
        };
      });

      for (const block of studyBlocks) {
        if (block.dayKey === templateDay.key) {
          const { startMins, endMins } = parseTimeRangeToMins(block.time);
          items.push({
            ...block,
            effectiveStartMins: startMins ?? 18 * 60,
            effectiveEndMins: endMins ?? 19 * 60,
            isTimedSlot: startMins !== null
          });
        }
      }

      for (const dl of activeDeadlines) {
        if (dl.dueDate !== isoDate) continue;
        const isEvent = dl.itemType === "event";
        const hasTime = Boolean(dl.hasExplicitTime && dl.startTime);
        let displayTime = dl.time || (isEvent ? "During College" : "11:59 PM");
        let effStart = 23 * 60 + 59;
        let effEnd = 23 * 60 + 59;
        let isUntimedCollegeEvent = false;

        if (hasTime) {
          displayTime = dl.endTime ? `${dl.startTime}–${dl.endTime}` : dl.startTime;
          const r = parseTimeRangeToMins(displayTime);
          effStart = r.startMins ?? 9 * 60;
          effEnd = r.endMins ?? effStart + 60;
        } else if (isEvent) {
          displayTime = `During College (${collegeWindowStr})`;
          effStart = collegeStartMins + 1;
          effEnd = collegeRange.endMins ?? 16 * 60;
          isUntimedCollegeEvent = true;
        }

        items.push({
          id: dl.id,
          category: isEvent ? (dl.type === "Club" ? "extracurricular" : "deadline") : "deadline",
          time: displayTime,
          title: dl.title,
          subjectId: dl.subjectId,
          daysLeft: daysBetweenToday(dl.dueDate),
          isDeadline: !isEvent,
          isEvent,
          itemType: dl.itemType,
          type: dl.type,
      badgeLabel: dl.badgeLabel,
      isUntimedCollegeEvent,
      effectiveStartMins: effStart,
      effectiveEndMins: effEnd,
      isTimedSlot: hasTime,
      conflictAcknowledged: Boolean(dl.conflictAcknowledged),
      hasConflict: Boolean(dl.hasConflict),
      conflictSummary: dl.conflictSummary || null
    });
  }

      items.sort((a, b) => a.effectiveStartMins - b.effectiveStartMins);

      const nonAcademicCats = new Set(["extracurricular", "club", "sport", "personal", "leisure", "study"]);
      const collegeContainerItem = items.find((it) => it.isCollegeContainer);

      for (let i = 0; i < items.length; i++) {
        if (!items[i].isTimedSlot) continue;
        // Rule A/B/C: Check overlap with active (non-holiday) College Time container
        if (!isHoliday && collegeContainerItem) {
          const catI = String(items[i].category || "").toLowerCase();
          const isNonAcademic = nonAcademicCats.has(catI) && !items[i].isEvent;
          if (
            isNonAcademic &&
            items[i].effectiveStartMins < collegeContainerItem.effectiveEndMins &&
            collegeContainerItem.effectiveStartMins < items[i].effectiveEndMins
          ) {
            items[i].hasConflict = true;
            items[i].conflictsWithCollege = true;
          }
        }
        for (let j = i + 1; j < items.length; j++) {
          if (!items[j].isTimedSlot) continue;
          if (
            items[i].effectiveStartMins < items[j].effectiveEndMins &&
            items[j].effectiveStartMins < items[i].effectiveEndMins
          ) {
            items[i].hasConflict = true;
            items[j].hasConflict = true;
          }
        }
      }

      return {
        key: templateDay.key,
        label: templateDay.label,
        dateObj,
        isoDate,
        dateLabel,
        isPast,
        isToday,
        isHoliday,
        items
      };
    });
  }

  function getCategoryDotClass(category) {
    if (category === "deadline" || category === "exam") return "dot-red";
    if (category === "study" || category === "submission") return "dot-cyan";
    if (category === "extracurricular") return "dot-violet";
    return "dot-zinc";
  }

  function updateWeekNavHeader(days) {
    const rangeLabel = document.getElementById("week-range-label");
    const todayBtn = document.getElementById("week-today-btn");
    if (rangeLabel && days.length === 7) {
      const start = days[0].dateObj;
      const end = days[6].dateObj;
      const startStr = start.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const endStr = end.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      rangeLabel.textContent = `${startStr} – ${endStr}`;
    }
    if (todayBtn) {
      todayBtn.classList.toggle("is-current-week", currentWeekOffset === 0);
    }
  }

  function detectConflictsForUser(days) {
    const conflicts = [];
    const seenPairs = new Set();
    const nonAcademicCats = new Set(["extracurricular", "club", "sport", "personal", "leisure", "study"]);

    (days || []).forEach((day) => {
      // Rule A: Holiday bypass — ignore College Time conflicts on holidays
      const collegeContainer = day.isHoliday
        ? null
        : day.items.find((it) => it.isCollegeContainer);
      const timed = day.items.filter(
        (it) => !it.isCollegeContainer && !it.isUntimedCollegeEvent && it.isTimedSlot
      );

      for (let i = 0; i < timed.length; i++) {
        const a = timed[i];
        // Rule C: Outside-college / non-academic blocks DO conflict with active College Time
        if (collegeContainer) {
          const catA = String(a.category || "").toLowerCase();
          const isNonAcademic = nonAcademicCats.has(catA) && !a.isEvent;
          if (
            isNonAcademic &&
            a.effectiveStartMins < collegeContainer.effectiveEndMins &&
            collegeContainer.effectiveStartMins < a.effectiveEndMins
          ) {
            if (!(a.conflictAcknowledged && collegeContainer.conflictAcknowledged) && !a.conflictAcknowledged) {
              const idA = String(a.id || a.title);
              const idB = String(collegeContainer.id || collegeContainer.title);
              const pairKey = [day.isoDate, idA, idB].sort().join("|");
              if (!seenPairs.has(pairKey)) {
                seenPairs.add(pairKey);
                conflicts.push({
                  kind: "college",
                  date: day.isoDate,
                  dayKey: day.key,
                  a,
                  b: collegeContainer
                });
              }
            }
          }
        }

        // Rule B: Academic-vs-academic (or any two foreground blocks) conflict with each other
        for (let j = i + 1; j < timed.length; j++) {
          const b = timed[j];
          if (a.effectiveStartMins < b.effectiveEndMins && b.effectiveStartMins < a.effectiveEndMins) {
            if (a.conflictAcknowledged && b.conflictAcknowledged) continue;
            const idA = String(a.id || a.title);
            const idB = String(b.id || b.title);
            const pairKey = [day.isoDate, idA, idB].sort().join("|");
            if (seenPairs.has(pairKey)) continue;
            seenPairs.add(pairKey);

            const isSoft =
              String(a.title || "").trim().toLowerCase() === "self-study window" ||
              String(b.title || "").trim().toLowerCase() === "self-study window";

            conflicts.push({
              kind: isSoft ? "soft" : "hard",
              date: day.isoDate,
              dayKey: day.key,
              a,
              b
            });
          }
        }
      }
    });

    return conflicts;
  }

  function updateConflictsHeaderPill(conflicts) {
    const pillBtn = document.getElementById("conflicts-pill-btn");
    const labelEl = document.getElementById("conflicts-pill-label");
    if (!pillBtn || !labelEl) return;
    const count = conflicts.length;
    pillBtn.classList.toggle("hidden", count === 0);
    labelEl.textContent = count === 1 ? "1 Conflict" : `${count} Conflicts`;
  }

  function renderAttendanceSummary() {
    const card = document.getElementById("attendance-summary-card");
    const listEl = document.getElementById("att-card-list");
    const metaEl = document.getElementById("att-card-meta");
    if (!card || !listEl) return;

    const map = new Map();
    const localAtt = (currentUserData.preferences && currentUserData.preferences.attendance) || {};
    Object.entries(localAtt).forEach(([k, status]) => {
      const subj = k.split("::")[0];
      if (!subj) return;
      if (!map.has(subj)) map.set(subj, { subject: subj, attended: 0, total: 0 });
      const rec = map.get(subj);
      if (status === "present") {
        rec.attended += 1;
        rec.total += 1;
      } else if (status === "absent") {
        rec.total += 1;
      }
    });

    (currentUserData.syncedAttendance || []).forEach((row) => {
      if (!row || !row.subject) return;
      map.set(row.subject.toLowerCase(), {
        subject: row.subject,
        attended: Number(row.attended || 0),
        total: Number(row.total || 0)
      });
    });

    const entries = Array.from(map.values()).filter((e) => e.total > 0);
    if (entries.length === 0) {
      card.classList.add("hidden");
      return;
    }

    card.classList.remove("hidden");
    if (metaEl) metaEl.textContent = `${entries.length} subject(s) tracked`;

    listEl.innerHTML = entries
      .map((e) => {
        const pct = Math.round((e.attended / e.total) * 100);
        const isLow = pct < 75;
        let advice = "On track (75%+)";
        if (isLow) {
          const need = Math.max(1, Math.ceil((0.75 * e.total - e.attended) / 0.25));
          advice = `Need ${need} consecutive class${need === 1 ? "" : "es"} for 75%`;
        } else {
          const canMiss = Math.max(0, Math.floor((e.attended - 0.75 * e.total) / 0.75));
          advice = `Can miss ${canMiss} class${canMiss === 1 ? "" : "es"}`;
        }
        return `
          <div class="att-subject-item">
            <div class="att-subj-top">
              <span>${escapeHtml(e.subject)}</span>
              <span class="att-subj-pct">${e.attended}/${e.total} (${pct}%)</span>
            </div>
            <div class="att-subj-bar">
              <div class="att-subj-fill ${isLow ? "is-low" : ""}" style="width: ${Math.min(100, pct)}%"></div>
            </div>
            <div class="att-subj-advice">${escapeHtml(advice)}</div>
          </div>
        `;
      })
      .join("");
  }

  function assignSideBySideLayout(timedItems) {
    const sorted = [...timedItems].sort((a, b) => a.effectiveStartMins - b.effectiveStartMins);
    const groups = [];
    let currentGroup = [];
    let groupEnd = -1;

    sorted.forEach((item) => {
      if (currentGroup.length === 0 || item.effectiveStartMins < groupEnd) {
        currentGroup.push(item);
        groupEnd = Math.max(groupEnd, item.effectiveEndMins);
      } else {
        groups.push(currentGroup);
        currentGroup = [item];
        groupEnd = item.effectiveEndMins;
      }
    });
    if (currentGroup.length) groups.push(currentGroup);

    groups.forEach((group) => {
      const colEnds = [];
      group.forEach((item) => {
        let placedCol = colEnds.findIndex((endM) => endM <= item.effectiveStartMins);
        if (placedCol === -1) {
          placedCol = colEnds.length;
          colEnds.push(item.effectiveEndMins);
        } else {
          colEnds[placedCol] = item.effectiveEndMins;
        }
        item._colIndex = placedCol;
      });
      const totalCols = Math.max(1, colEnds.length);
      group.forEach((item) => {
        item._totalCols = totalCols;
      });
    });
  }

  function renderWeeklyGrid() {
    const grid = document.getElementById("weekly-grid");
    if (!grid) return;

    const days = buildEnrichedWeeklyDays(currentWeekOffset);
    updateWeekNavHeader(days);
    renderAttendanceSummary();

    const unresolvedConflicts = detectConflictsForUser(days);
    updateConflictsHeaderPill(unresolvedConflicts);

    const { cramTopicIds, urgentSubjectIds } = cramModeEnabled
      ? getCramTriageContext()
      : { cramTopicIds: new Set(), urgentSubjectIds: new Set() };

    const istNow = getIstNowInfo();

    // Determine dynamic hour range [minHour, maxHour] (default 08:00 - 22:00)
    let minHour = 8;
    let maxHour = 22;
    days.forEach((day) => {
      day.items.forEach((item) => {
        if (item.isTimedSlot || item.isCollegeContainer) {
          minHour = Math.min(minHour, Math.floor(item.effectiveStartMins / 60));
          maxHour = Math.max(maxHour, Math.ceil(item.effectiveEndMins / 60));
        }
      });
    });
    minHour = Math.max(0, minHour);
    maxHour = Math.min(24, Math.max(minHour + 8, maxHour));

    const totalHours = maxHour - minHour;
    const totalHeightExpr = `calc(${totalHours} * var(--hour-height))`;
    const startOffsetMins = minHour * 60;

    function buildGutterLabelsHtml(showNowTag) {
      const labels = [];
      for (let h = minHour; h <= maxHour; h++) {
        const topExpr = `calc(${h - minHour} * var(--hour-height))`;
        const firstCls = h === minHour ? " is-first-hour" : "";
        labels.push(
          `<div class="time-gutter-label${firstCls}" style="top: ${topExpr};">${String(h).padStart(2, "0")}:00</div>`
        );
      }
      if (showNowTag && istNow.mins >= startOffsetMins && istNow.mins <= maxHour * 60) {
        const nowHours = (istNow.mins - startOffsetMins) / 60;
        labels.push(
          `<div class="ta-now-gutter-tag" style="top: calc(${nowHours} * var(--hour-height));">${escapeHtml(istNow.label)}</div>`
        );
      }
      return labels.join("");
    }

    const hasTodayInWeek = days.some((d) => d.isToday);

    const headersHtml = days
      .map((day) => {
        const cls = ["ta-day-header"];
        if (day.isPast) cls.push("is-past");
        if (day.isToday) cls.push("is-today");
        if (day.isHoliday) cls.push("is-holiday");
        return `
          <div class="${cls.join(" ")}" data-day-iso="${escapeHtml(day.isoDate)}" data-day-key="${escapeHtml(day.key)}">
            <span class="ta-day-header-left">
              <span class="day-name">${escapeHtml(day.label)}</span>
              ${day.isHoliday ? '<span class="holiday-pill">Off</span>' : ""}
            </span>
            <span class="day-date">${escapeHtml(day.dateLabel)}</span>
            <span class="ta-day-hover-actions">
              <button type="button" class="day-holiday-btn" data-holiday-date="${escapeHtml(day.isoDate)}" title="${day.isHoliday ? "Unmark holiday" : "Mark Day as Holiday"}">${day.isHoliday ? "✓" : "○"}</button>
              <button type="button" class="day-add-btn" data-add-date="${escapeHtml(day.isoDate)}" title="Quick-add event or task">+</button>
            </span>
          </div>
        `;
      })
      .join("");

    let hasAllDayTasks = false;
    const allDayCellsHtml = days
      .map((day) => {
        const untimedTasks = day.items.filter(
          (item) => activeCategories.has(item.category) && item.isDeadline && !item.isTimedSlot
        );
        if (untimedTasks.length > 0) hasAllDayTasks = true;
        const cards = untimedTasks
          .map((item) => {
            const isDone = completedDeadlineIds.has(item.id);
            return `
              <div
                class="schedule-card is-clickable ${isDone ? "deadline-done" : ""}"
                draggable="true"
                data-drag-kind="deadline"
                data-dl-id="${escapeHtml(item.id)}"
                data-day-iso="${escapeHtml(day.isoDate)}"
                data-day-key="${escapeHtml(day.key)}"
                role="button"
                tabindex="0"
              >
                <div class="sched-top-row">
                  <span class="sched-time-group">
                    <span class="status-dot dot-red" aria-hidden="true"></span>
                    <span class="sched-time">${escapeHtml(item.time)}</span>
                  </span>
                  <span class="sched-code-group">
                    <span class="sched-code">${escapeHtml(item.badgeLabel || "DUE")}</span>
                    <button type="button" class="deadline-delete-btn" data-deadline-id="${escapeHtml(item.id)}" title="Delete">×</button>
                  </span>
                </div>
                <label class="sched-title-row">
                  <input type="checkbox" class="deadline-check" data-deadline-id="${escapeHtml(item.id)}" ${isDone ? "checked" : ""} />
                  <span class="sched-title deadline-strike">${escapeHtml(item.title)}</span>
                </label>
              </div>
            `;
          })
          .join("");
        return `<div class="ta-allday-cell" data-day-iso="${escapeHtml(day.isoDate)}" data-day-key="${escapeHtml(day.key)}">${cards}</div>`;
      })
      .join("");

    const hourGridLines = [];
    for (let h = minHour; h < maxHour; h++) {
      const offsetH = h - minHour;
      hourGridLines.push(`<div class="ta-hour-line" style="top: calc(${offsetH} * var(--hour-height));"></div>`);
      hourGridLines.push(`<div class="ta-half-line" style="top: calc(${offsetH + 0.5} * var(--hour-height));"></div>`);
    }
    const gridLinesHtml = hourGridLines.join("");

    const dayBodiesHtml = days
      .map((day) => {
        let visibleItems = day.items.filter(
          (item) => activeCategories.has(item.category) && !(item.isDeadline && !item.isTimedSlot)
        );
        if (cramModeEnabled) {
          visibleItems = visibleItems.filter((item) =>
            item.category === "study" ? item.topicId && cramTopicIds.has(item.topicId) : true
          );
        }

        const timedOnly = visibleItems.filter(
          (it) => !it.isCollegeContainer && !it.isUntimedCollegeEvent
        );
        assignSideBySideLayout(timedOnly);

        const untimedCollegeEvents = visibleItems.filter((it) => it.isUntimedCollegeEvent);
        const regularItems = visibleItems.filter((it) => !it.isUntimedCollegeEvent);
        const collegeContainer = visibleItems.find((it) => it.isCollegeContainer);
        const hideCollegeBandLabel = Boolean(
          collegeContainer &&
          timedOnly.some(
            (it) =>
              it.effectiveStartMins < collegeContainer.effectiveStartMins + 35 &&
              it.effectiveEndMins > collegeContainer.effectiveStartMins
          )
        );

        function buildCardTooltip(item, codeText) {
          const parts = [item.title];
          if (item.time) parts.push(item.time);
          if (codeText) parts.push(codeText);
          if (item.venue) parts.push(item.venue);
          return parts.join(" · ");
        }

        function buildCardHtml(item, inStack = false) {
          const subj = item.subjectId ? subjectById.get(item.subjectId) : null;
          const isTask = Boolean(item.isDeadline && item.id);
          const isEvent = Boolean(item.isEvent && item.id);
          let codeText = "CLASS";
          if (item.badgeLabel) codeText = item.badgeLabel;
          else if (item.autoPlanned) codeText = "PRIO";
          else if (subj) codeText = subj.code;
          else if (isEvent) {
            codeText = /\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|practical)\b/i.test(String(item.title || "")) ? "EXAM" : "EVENT";
          } else if (isTask) codeText = "DUE";
          else if (item.category === "exam") codeText = "EXAM";
          else if (item.category === "study") codeText = "STUDY";
          else if (item.category === "extracurricular") codeText = "CLUB";

          const isDone = isTask && completedDeadlineIds.has(item.id);
          const durationMins = Math.max(30, item.effectiveEndMins - item.effectiveStartMins);
          const startHours = Math.max(0, (item.effectiveStartMins - startOffsetMins) / 60);
          const durHours = durationMins / 60;
          const topExpr = `calc(${startHours} * var(--hour-height))`;
          const heightExpr = `max(24px, calc(${durHours} * var(--hour-height)))`;
          const tallCls = durationMins >= 85 ? "is-tall" : "";
          const tooltipAttr = `title="${escapeHtml(buildCardTooltip(item, codeText))}"`;

          let posStyle = `top: ${topExpr}; height: ${heightExpr}; left: 3px; width: calc(100% - 6px);`;
          if (inStack) {
            posStyle = "";
          } else if (!item.isCollegeContainer && item._totalCols > 1) {
            const pctW = 100 / item._totalCols;
            const pctL = item._colIndex * pctW;
            posStyle = `top: ${topExpr}; height: ${heightExpr}; left: calc(${pctL}% + 2px); width: calc(${pctW}% - 4px);`;
          }

          const unackConflict = item.hasConflict && !item.conflictAcknowledged;
          const ackConflict = item.hasConflict && item.conflictAcknowledged;
          const conflictCls = unackConflict ? "has-unack-conflict" : ackConflict ? "has-ack-conflict" : "";
          const conflictBtn = item.hasConflict
            ? `<button type="button" class="conflict-pill open-conflict-btn" title="Resolve conflict">!</button>`
            : "";

          let attendanceHtml = "";
          if (codeText === "CLASS" && !item.isCollegeContainer) {
            const attStats = getSubjectAttendanceStats(item.title);
            if (attStats) {
              attendanceHtml = `<span class="attendance-chip ${attStats.pct < 75 ? "is-low" : ""}">${attStats.pct}%</span>`;
            }
          }

          if (item.isCollegeContainer) {
            return `
              <div
                class="ta-event-card ${item.id ? "is-clickable" : ""} is-college-container ${conflictCls}"
                style="${posStyle}"
                ${tooltipAttr}
                ${item.id ? `draggable="true" data-drag-kind="schedule" data-sched-id="${escapeHtml(item.id)}" data-day-iso="${escapeHtml(day.isoDate)}" data-day-key="${escapeHtml(day.key)}" role="button" tabindex="0"` : ""}
              >
                ${hideCollegeBandLabel ? "" : `<div class="ta-college-band-label">College</div>`}
              </div>
            `;
          }

          if (inStack) {
            return `
              <div
                class="ta-college-stack-card is-clickable ${conflictCls}"
                ${tooltipAttr}
                draggable="true"
                data-drag-kind="deadline"
                data-dl-id="${escapeHtml(item.id)}"
                data-day-iso="${escapeHtml(day.isoDate)}"
                data-day-key="${escapeHtml(day.key)}"
                role="button"
                tabindex="0"
              >
                <span class="sched-title">${escapeHtml(item.title)}</span>
                <span class="sched-code">${escapeHtml(codeText)}</span>
                <button type="button" class="deadline-delete-btn" data-deadline-id="${escapeHtml(item.id)}" title="Delete">×</button>
              </div>
            `;
          }

          if (isEvent) {
            return `
              <div
                class="ta-event-card is-clickable sched-exam-card ${tallCls} ${conflictCls}"
                style="${posStyle}"
                ${tooltipAttr}
                draggable="true"
                data-drag-kind="deadline"
                data-dl-id="${escapeHtml(item.id)}"
                data-day-iso="${escapeHtml(day.isoDate)}"
                data-day-key="${escapeHtml(day.key)}"
                role="button"
                tabindex="0"
              >
                ${conflictBtn}
                <button type="button" class="deadline-delete-btn" data-deadline-id="${escapeHtml(item.id)}" title="Delete">×</button>
                <div class="sched-title">${escapeHtml(item.title)}</div>
              </div>
            `;
          }

          if (isTask) {
            return `
              <div
                class="ta-event-card is-clickable sched-exam-card ${tallCls} ${isDone ? "deadline-done" : ""} ${conflictCls}"
                style="${posStyle}"
                ${tooltipAttr}
                draggable="true"
                data-drag-kind="deadline"
                data-dl-id="${escapeHtml(item.id)}"
                data-day-iso="${escapeHtml(day.isoDate)}"
                data-day-key="${escapeHtml(day.key)}"
                role="button"
                tabindex="0"
              >
                ${conflictBtn}
                <button type="button" class="deadline-delete-btn" data-deadline-id="${escapeHtml(item.id)}" title="Delete">×</button>
                <label class="sched-title-row">
                  <input type="checkbox" class="deadline-check" data-deadline-id="${escapeHtml(item.id)}" ${isDone ? "checked" : ""} />
                  <span class="sched-title deadline-strike">${escapeHtml(item.title)}</span>
                </label>
              </div>
            `;
          }

          let variantCls = "";
          if (item.category === "exam") variantCls = "sched-exam-card";
          else if (item.category === "study" || codeText === "PRIO") variantCls = "sched-study-card";
          else if (item.category === "extracurricular") variantCls = "sched-club-card";

          return `
            <div
              class="ta-event-card ${item.id ? "is-clickable" : ""} ${variantCls} ${tallCls} ${conflictCls}"
              style="${posStyle}"
              ${tooltipAttr}
              ${item.id ? `draggable="true" data-drag-kind="schedule" data-sched-id="${escapeHtml(item.id)}" data-day-iso="${escapeHtml(day.isoDate)}" data-day-key="${escapeHtml(day.key)}" role="button" tabindex="0"` : ""}
            >
              ${conflictBtn}
              <div class="sched-title">${escapeHtml(item.title)}</div>
              ${attendanceHtml}
            </div>
          `;
        }

        let stackHtml = "";
        if (untimedCollegeEvents.length > 0) {
          const anchorMins = collegeContainer ? collegeContainer.effectiveStartMins : untimedCollegeEvents[0].effectiveStartMins;
          const anchorHours = Math.max(0, (anchorMins - startOffsetMins) / 60);
          stackHtml = `
            <div class="ta-college-events-stack" style="top: calc(${anchorHours} * var(--hour-height) + ${hideCollegeBandLabel ? "2px" : "18px"});">
              ${untimedCollegeEvents.map((ev) => buildCardHtml(ev, true)).join("")}
            </div>
          `;
        }

        const cardsHtml = regularItems.map((item) => buildCardHtml(item, false)).join("") + stackHtml;

        let nowLineHtml = "";
        if (day.isToday && istNow.mins >= startOffsetMins && istNow.mins <= maxHour * 60) {
          const nowHours = (istNow.mins - startOffsetMins) / 60;
          nowLineHtml = `<div class="ta-now-line" style="top: calc(${nowHours} * var(--hour-height));"></div>`;
        }

        const cls = ["ta-day-body"];
        if (day.isPast) cls.push("is-past");
        if (day.isHoliday) cls.push("is-holiday");

        return `
          <div class="${cls.join(" ")}" style="height: ${totalHeightExpr};" data-day-iso="${escapeHtml(day.isoDate)}" data-day-key="${escapeHtml(day.key)}">
            ${gridLinesHtml}
            ${cardsHtml}
            ${nowLineHtml}
          </div>
        `;
      })
      .join("");

    const allDayRowHtml = hasAllDayTasks
      ? `
        <div class="time-gutter-allday time-gutter-left">Due</div>
        ${allDayCellsHtml}
        <div class="time-gutter-allday time-gutter-right">Due</div>
      `
      : "";

    grid.innerHTML = `
      <div class="time-axis-grid">
        <div class="time-gutter-corner time-gutter-left">IST</div>
        ${headersHtml}
        <div class="time-gutter-corner time-gutter-right">IST</div>

        ${allDayRowHtml}

        <div class="time-gutter-body time-gutter-left" style="height: ${totalHeightExpr};">
          ${buildGutterLabelsHtml(hasTodayInWeek)}
        </div>
        ${dayBodiesHtml}
        <div class="time-gutter-body time-gutter-right" style="height: ${totalHeightExpr};">
          ${buildGutterLabelsHtml(hasTodayInWeek)}
        </div>
      </div>
    `;
  }

  function renderMonthlyGrid() {
    const grid = document.getElementById("monthly-grid");
    const heading = document.getElementById("monthly-heading");
    if (!grid) return;

    const cal = BASE_DATA.monthlyCalendar;
    if (heading) heading.textContent = cal.monthLabel;

    // Populate monthly grid solely from activeDeadlines in December 2026
    const allEvents = activeDeadlines
      .filter((dl) => dl.dueDate && dl.dueDate.startsWith("2026-12-"))
      .map((dl) => ({
        day: Number(dl.dueDate.split("-")[2]),
        title: dl.title,
        type: dl.type === "Exam" ? "exam" : "submission",
        subjectId: dl.subjectId
      }));

    const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    let html = weekdays.map((w) => `<div class="monthly-weekday">${w}</div>`).join("");

    for (let i = 0; i < cal.startWeekdayOffset; i++) {
      html += `<div class="month-cell empty" aria-hidden="true"></div>`;
    }

    const isDec2026 = TODAY.getFullYear() === 2026 && TODAY.getMonth() === 11;

    for (let dayNum = 1; dayNum <= cal.daysCount; dayNum++) {
      const isTodayCell = isDec2026 && TODAY.getDate() === dayNum;
      const dayEvents = allEvents.filter((ev) => ev.day === dayNum);

      const classes = ["month-cell"];
      if (isTodayCell) classes.push("today-cell");

      const eventsHtml = dayEvents
        .map((ev) => {
          const dotClass = getCategoryDotClass(ev.type);
          return `<div class="month-event"><span class="status-dot ${dotClass}" aria-hidden="true"></span><span>${escapeHtml(ev.title)}</span></div>`;
        })
        .join("");

      html += `
        <div class="${classes.join(" ")}">
          <div class="month-day-num">
            <span>Dec ${dayNum}</span>
            ${isTodayCell ? `<span class="month-today-tag">Today</span>` : ""}
          </div>
          ${eventsHtml}
        </div>
      `;
    }

    grid.innerHTML = html;
  }

  function initWeeklyOverview() {
    if (autoPlannedBlocks === null) {
      autoPlannedBlocks = computeAutoPlanBlocks();
      writeStorage(STORAGE_KEYS.autoPlannedBlocks, JSON.stringify(autoPlannedBlocks));
    }

    updatePlannerUI();
    renderWeeklyGrid();
    renderMonthlyGrid();

    const segButtons = Array.from(document.querySelectorAll(".seg-btn"));
    const weekNavGroup = document.getElementById("week-nav-group");

    const panels = {
      weekly: document.getElementById("view-weekly"),
      monthly: document.getElementById("view-monthly")
    };

    function setOverviewMode(mode) {
      const validMode = panels[mode] ? mode : "weekly";
      writeStorage(STORAGE_KEYS.overviewMode, validMode);

      segButtons.forEach((btn) => {
        const active = btn.dataset.view === validMode;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
      });

      Object.entries(panels).forEach(([key, panel]) => {
        if (!panel) return;
        panel.classList.toggle("hidden", key !== validMode);
        panel.classList.toggle("active", key === validMode);
      });

      if (weekNavGroup) {
        weekNavGroup.classList.toggle("hidden", validMode !== "weekly");
      }
    }

    segButtons.forEach((btn) => {
      btn.addEventListener("click", () => setOverviewMode(btn.dataset.view));
    });

    // Week navigation buttons (< Prev, Today, Next >)
    const prevBtn = document.getElementById("week-prev-btn");
    const todayBtn = document.getElementById("week-today-btn");
    const nextBtn = document.getElementById("week-next-btn");

    if (prevBtn) {
      prevBtn.addEventListener("click", () => {
        currentWeekOffset -= 1;
        renderWeeklyGrid();
      });
    }
    if (todayBtn) {
      todayBtn.addEventListener("click", () => {
        currentWeekOffset = 0;
        renderWeeklyGrid();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        currentWeekOffset += 1;
        renderWeeklyGrid();
      });
    }

    // Smart Planner buttons
    const autoPlanBtn = document.getElementById("auto-plan-btn");
    const clearPlanBtn = document.getElementById("clear-plan-btn");
    const importTimetableBtn = document.getElementById("import-timetable-btn");
    const timetableFileInput = document.getElementById("timetable-file-input");
    const plannerStatusEl = document.getElementById("planner-status-text");

    async function compressImageIfNeeded(file) {
      if (!file || !file.type || !file.type.startsWith("image/")) {
        return file;
      }
      try {
        const bitmap = await createImageBitmap(file);
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return file;
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.82)
        );
        if (!blob || blob.size >= file.size) return file;
        const baseName = file.name.replace(/\.[^.]+$/, "");
        return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
      } catch {
        return file;
      }
    }

    const ttBackdrop = document.getElementById("timetable-modal-backdrop");
    const ttCloseBtn = document.getElementById("tt-modal-close");
    const ttFileBtn = document.getElementById("tt-file-btn");
    const ttPasteText = document.getElementById("tt-paste-text");
    const ttParseTextBtn = document.getElementById("tt-parse-text-btn");
    const ttModalStatus = document.getElementById("tt-modal-status");
    const weeklyGridEl = document.getElementById("weekly-grid");

    if (weeklyGridEl) {
      let draggedPayload = null;

      weeklyGridEl.addEventListener("click", (e) => {
        const delBtn = e.target.closest(".deadline-delete-btn");
        if (delBtn && activeUserId) {
          e.stopPropagation();
          const dlId = delBtn.dataset.deadlineId;
          if (!dlId) return;
          currentUserData.deadlines = currentUserData.deadlines.filter((d) => d.id !== dlId);
          completedDeadlineIds.delete(dlId);
          customEntries.deadlines = currentUserData.deadlines;
          saveUserData(activeUserId, currentUserData);
          refreshAllViews();
          showToast("✓ Item removed.");
          return;
        }

        const holidayBtn = e.target.closest(".day-holiday-btn");
        if (holidayBtn && activeUserId) {
          e.stopPropagation();
          const hDate = holidayBtn.dataset.holidayDate;
          if (!hDate) return;
          const list = Array.isArray(currentUserData.preferences.holidayDates)
            ? [...currentUserData.preferences.holidayDates]
            : [];
          const idx = list.indexOf(hDate);
          if (idx >= 0) {
            list.splice(idx, 1);
            showToast(`Holiday removed (${hDate}).`);
          } else {
            list.push(hDate);
            showToast(`✓ Marked ${hDate} as Holiday / No College.`);
          }
          currentUserData.preferences.holidayDates = list;
          saveUserData(activeUserId, currentUserData);
          renderWeeklyGrid();
          return;
        }

        const addDayBtn = e.target.closest(".day-add-btn");
        if (addDayBtn) {
          e.stopPropagation();
          const targetDate = addDayBtn.dataset.addDate;
          const dlDateEl = document.getElementById("add-dl-date");
          if (dlDateEl && targetDate) dlDateEl.value = targetDate;
          const navAdd = document.getElementById("nav-add-btn");
          if (navAdd) navAdd.click();
          const dlTabBtn = document.querySelector('#add-modal .modal-tab[data-tab="deadline"]');
          if (dlTabBtn) dlTabBtn.click();
        }
      });

      weeklyGridEl.addEventListener("dragstart", (e) => {
        const card = e.target.closest(".ta-event-card[draggable='true'], .schedule-card[draggable='true']");
        if (!card) return;
        draggedPayload = {
          kind: card.dataset.dragKind,
          id: card.dataset.dlId || card.dataset.schedId,
          fromIso: card.dataset.dayIso,
          fromKey: card.dataset.dayKey
        };
        card.classList.add("is-dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", draggedPayload.id || "");
        }
      });

      weeklyGridEl.addEventListener("dragend", (e) => {
        const card = e.target.closest(".ta-event-card, .schedule-card");
        if (card) card.classList.remove("is-dragging");
        weeklyGridEl
          .querySelectorAll(".ta-day-body.drag-over, .ta-day-header.drag-over, .ta-allday-cell.drag-over")
          .forEach((col) => col.classList.remove("drag-over"));
        draggedPayload = null;
      });

      weeklyGridEl.addEventListener("dragover", (e) => {
        const col = e.target.closest(".ta-day-body, .ta-day-header, .ta-allday-cell");
        if (!col || !draggedPayload) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        col.classList.add("drag-over");
      });

      weeklyGridEl.addEventListener("dragleave", (e) => {
        const col = e.target.closest(".ta-day-body, .ta-day-header, .ta-allday-cell");
        if (col && !col.contains(e.relatedTarget)) {
          col.classList.remove("drag-over");
        }
      });

      weeklyGridEl.addEventListener("drop", (e) => {
        const col = e.target.closest(".ta-day-body, .ta-day-header, .ta-allday-cell");
        if (!col || !draggedPayload || !activeUserId) return;
        e.preventDefault();
        col.classList.remove("drag-over");
        const toIso = col.dataset.dayIso;
        const toKey = col.dataset.dayKey;
        if (!toIso || !toKey) return;

        if (draggedPayload.kind === "deadline") {
          const dlIdx = currentUserData.deadlines.findIndex((d) => d.id === draggedPayload.id);
          if (dlIdx >= 0) {
            currentUserData.deadlines[dlIdx] = {
              ...currentUserData.deadlines[dlIdx],
              dueDate: toIso,
              due_date: toIso,
              conflictAcknowledged: false,
              conflict_acknowledged: false
            };
            customEntries.deadlines = currentUserData.deadlines;
            saveUserData(activeUserId, currentUserData);
            refreshAllViews();
            showToast(`✓ Moved to ${toIso}.`);
            checkAndPromptConflicts();
          }
        } else if (draggedPayload.kind === "schedule") {
          const sIdx = currentUserData.schedule_items.findIndex((s) => s.id === draggedPayload.id);
          if (sIdx >= 0) {
            const orig = currentUserData.schedule_items[sIdx];
            if (orig.dateIso || orig.date_iso) {
              currentUserData.schedule_items[sIdx] = {
                ...orig,
                dayKey: toKey,
                dateIso: toIso,
                conflictAcknowledged: false
              };
            } else {
              currentUserData.schedule_items[sIdx] = {
                ...orig,
                dayKey: toKey,
                conflictAcknowledged: false
              };
            }
            customEntries.scheduleItems = currentUserData.schedule_items;
            saveUserData(activeUserId, currentUserData);
            refreshAllViews();
            showToast(`✓ Rescheduled to ${toKey.toUpperCase()}.`);
            checkAndPromptConflicts();
          }
        }
        draggedPayload = null;
      });
    }

    function setTimetableModalStatus(message, isVisible = true) {
      if (!ttModalStatus) return;
      ttModalStatus.textContent = message;
      ttModalStatus.classList.toggle("hidden", !isVisible);
    }

    function closeTimetableModal() {
      if (ttBackdrop) ttBackdrop.classList.add("hidden");
      setTimetableModalStatus("", false);
    }

    function applyImportedTimetableResult(result, sourceLabel) {
      const importedSchedule = Array.isArray(result.schedule_items)
        ? result.schedule_items
        : Array.isArray(result.items)
          ? result.items
          : [];
      const importedExams = Array.isArray(result.exams) ? result.exams : [];
      const importedCount =
        typeof result.count === "number"
          ? result.count
          : importedSchedule.length + importedExams.length;

      if (!activeCategories.has("lecture")) {
        activeCategories.add("lecture");
        writeStorage(STORAGE_KEYS.categories, JSON.stringify(Array.from(activeCategories)));
        const lecChip = document.querySelector('#weekly-legend .legend-chip[data-cat="lecture"]');
        if (lecChip) lecChip.classList.add("active");
      }

      const seen = new Set(currentUserData.syncedIds || []);
      for (const item of importedSchedule) {
        if (!item || !item.id) continue;
        seen.add(`sched:${item.id}`);
        if (!currentUserData.schedule_items.some((x) => x.id === item.id)) {
          currentUserData.schedule_items.push(item);
        }
      }
      for (const ex of importedExams) {
        if (!ex || !ex.id) continue;
        seen.add(`dl:${ex.id}`);
        const exTitle = String(ex.title || "").trim().toLowerCase();
        const exDue = ex.dueDate || ex.due_date || "";
        const dup = currentUserData.deadlines.some(
          (x) =>
            x.id === ex.id ||
            (String(x.title || "").trim().toLowerCase() === exTitle &&
              (x.dueDate || x.due_date || "") === exDue)
        );
        if (!dup) {
          currentUserData.deadlines.push(ex);
        }
      }
      currentUserData.syncedIds = Array.from(seen);

      if (activeUserId) {
        saveUserData(activeUserId, currentUserData);
      }
      customEntries = {
        subjects: currentUserData.subjects,
        topics: currentUserData.topics,
        deadlines: currentUserData.deadlines,
        scheduleItems: currentUserData.schedule_items
      };
      refreshAllViews();

      const viaLabel = result.provider ? ` via ${result.provider}` : "";
      if (plannerStatusEl) {
        plannerStatusEl.textContent = `Imported ${importedCount} items from ${sourceLabel}${viaLabel}`;
      }
      closeTimetableModal();
      showToast(`✓ Imported ${importedCount} timetable items${viaLabel}.`);
      checkAndPromptConflicts();
    }

    if (importTimetableBtn && ttBackdrop) {
      importTimetableBtn.addEventListener("click", () => {
        setTimetableModalStatus("", false);
        ttBackdrop.classList.remove("hidden");
      });
    }
    if (ttCloseBtn) ttCloseBtn.addEventListener("click", closeTimetableModal);
    if (ttBackdrop) {
      ttBackdrop.addEventListener("click", (e) => {
        if (e.target === ttBackdrop) closeTimetableModal();
      });
    }
    if (ttFileBtn && timetableFileInput) {
      ttFileBtn.addEventListener("click", () => timetableFileInput.click());
    }

    if (ttParseTextBtn && ttPasteText) {
      ttParseTextBtn.addEventListener("click", async () => {
        const text = ttPasteText.value.trim();
        if (!text) {
          setTimetableModalStatus("Paste some schedule text first.", true);
          return;
        }
        const origLabel = ttParseTextBtn.textContent;
        ttParseTextBtn.disabled = true;
        ttParseTextBtn.textContent = "Parsing...";
        setTimetableModalStatus("Parsing pasted schedule with AI...", true);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 35000);
        try {
          const res = await fetch("/api/parse-timetable", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
            signal: controller.signal
          });
          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Parse failed (${res.status}): ${errText.slice(0, 120)}`);
          }
          const result = await res.json();
          ttPasteText.value = "";
          applyImportedTimetableResult(result, "pasted text");
        } catch (err) {
          const msg =
            err.name === "AbortError"
              ? "Parsing timed out. Try a shorter snippet."
              : err.message || "Failed to parse schedule text.";
          setTimetableModalStatus(msg, true);
        } finally {
          clearTimeout(timeoutId);
          ttParseTextBtn.disabled = false;
          ttParseTextBtn.textContent = origLabel;
        }
      });
    }

    if (timetableFileInput) {
      timetableFileInput.addEventListener("change", async () => {
        const rawFile = timetableFileInput.files && timetableFileInput.files[0];
        if (!rawFile) return;

        const originalLabel = ttFileBtn ? ttFileBtn.textContent : "Choose PDF / Image";
        if (ttFileBtn) {
          ttFileBtn.disabled = true;
          ttFileBtn.textContent = "Importing...";
        }
        if (plannerStatusEl) {
          plannerStatusEl.textContent = `Parsing ${rawFile.name}...`;
        }
        setTimetableModalStatus(`Parsing ${rawFile.name}...`, true);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 50000);

        try {
          const file = await compressImageIfNeeded(rawFile);
          const formData = new FormData();
          formData.append("file", file);

          const res = await fetch("/api/parse-timetable", {
            method: "POST",
            body: formData,
            signal: controller.signal
          });

          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Import failed (${res.status}): ${errText.slice(0, 120)}`);
          }

          const result = await res.json();
          applyImportedTimetableResult(result, rawFile.name);
        } catch (err) {
          const msg =
            err.name === "AbortError"
              ? "Import timed out. Try a smaller image or paste the schedule text."
              : err.message || "Failed to import timetable.";
          setTimetableModalStatus(msg, true);
          if (plannerStatusEl) {
            plannerStatusEl.textContent = msg;
          }
        } finally {
          clearTimeout(timeoutId);
          if (ttFileBtn) {
            ttFileBtn.disabled = false;
            ttFileBtn.textContent = originalLabel;
          }
          timetableFileInput.value = "";
        }
      });
    }

    if (autoPlanBtn) {
      autoPlanBtn.addEventListener("click", () => {
        autoPlannedBlocks = computeAutoPlanBlocks();
        writeStorage(STORAGE_KEYS.autoPlannedBlocks, JSON.stringify(autoPlannedBlocks));
        if (!activeCategories.has("study")) {
          activeCategories.add("study");
          writeStorage(STORAGE_KEYS.categories, JSON.stringify(Array.from(activeCategories)));
          const studyChip = document.querySelector('#weekly-legend .legend-chip[data-cat="study"]');
          if (studyChip) studyChip.classList.add("active");
        }
        updatePlannerUI();
        renderWeeklyGrid();
      });
    }

    if (clearPlanBtn) {
      clearPlanBtn.addEventListener("click", () => {
        autoPlannedBlocks = [];
        writeStorage(STORAGE_KEYS.autoPlannedBlocks, JSON.stringify([]));
        // Also remove Prepare for Test blocks tagged with source_type === "exam_prep"
        if (activeUserId) {
          currentUserData.deadlines = currentUserData.deadlines.filter(
            (d) => (d.source_type || d.sourceType) !== "exam_prep"
          );
          customEntries.deadlines = currentUserData.deadlines;
          saveUserData(activeUserId, currentUserData);
        }
        updatePlannerUI();
        renderWeeklyGrid();
        showToast("✓ Cleared auto-planned & exam prep blocks.");
      });
    }

    // Synced deadline checkbox delegation inside Weekly Grid
    if (weeklyGridEl) {
      weeklyGridEl.addEventListener("change", (e) => {
        const cb = e.target.closest(".deadline-check");
        if (!cb) return;
        toggleDeadlineDone(cb.dataset.deadlineId);
      });
    }

    setOverviewMode(readStorage(STORAGE_KEYS.overviewMode, "weekly"));

    // Legend category toggles
    const legendChips = Array.from(document.querySelectorAll("#weekly-legend .legend-chip"));
    legendChips.forEach((chip) => {
      const cat = chip.dataset.cat;
      chip.classList.toggle("active", activeCategories.has(cat));

      chip.addEventListener("click", () => {
        if (activeCategories.has(cat)) {
          activeCategories.delete(cat);
          chip.classList.remove("active");
        } else {
          activeCategories.add(cat);
          chip.classList.add("active");
        }
        writeStorage(STORAGE_KEYS.categories, JSON.stringify(Array.from(activeCategories)));
        renderWeeklyGrid();
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 3A. Knowledge Graph (vis-network DAG)
  // ---------------------------------------------------------------------------
  function getNodeColorStyle(item, dimmed = false) {
    if (dimmed) {
      return {
        background: "#111113",
        border: "rgba(255, 255, 255, 0.06)",
        highlight: {
          background: "#111113",
          border: "rgba(255, 255, 255, 0.12)"
        },
        hover: {
          background: "#18181B",
          border: "rgba(255, 255, 255, 0.16)"
        }
      };
    }

    if (item.isExtracurricular) {
      return {
        background: "#18181B",
        border: "rgba(167, 139, 250, 0.6)",
        highlight: { background: "#1F1F23", border: "#38BDF8" },
        hover: { background: "#1F1F23", border: "rgba(167, 139, 250, 0.9)" }
      };
    }

    const tier = getMasteryTier(item.score);
    const statusBorder =
      tier === "red"
        ? "rgba(248, 113, 113, 0.65)"
        : tier === "amber"
        ? "rgba(251, 191, 36, 0.55)"
        : "rgba(52, 211, 153, 0.5)";

    return {
      background: "#18181B",
      border: statusBorder,
      highlight: { background: "#1F1F23", border: "#38BDF8" },
      hover: { background: "#1F1F23", border: "rgba(255, 255, 255, 0.35)" }
    };
  }

  function renderGraphInfoBar(nodeId) {
    const infoBar = document.getElementById("graph-info-bar");
    if (!infoBar) return;

    if (!nodeId) {
      infoBar.innerHTML = `
        <div class="info-empty">
          Select a topic node above to inspect its mastery score, subject, and prerequisite chain.
        </div>
      `;
      return;
    }

    const item = graphItemById.get(nodeId);
    if (!item) return;

    const directPrereqsText = (item.prerequisites || []).length
      ? item.prerequisites
          .map((id) => {
            const p = graphItemById.get(id);
            if (!p) return id;
            return p.isExtracurricular ? `${p.name} (Club)` : `${p.name} (${p.score}%)`;
          })
          .join(" → ")
      : "None (Foundational node)";

    if (item.isExtracurricular) {
      infoBar.innerHTML = `
        <div class="info-populated">
          <div class="info-main">
            <div class="info-title-row">
              <span class="info-topic-name">${escapeHtml(item.name)}</span>
              <span class="subject-pill">Extracurricular • ${escapeHtml(item.schedule)}</span>
            </div>
            <div class="info-prereqs">
              <strong>Connected:</strong> ${escapeHtml(directPrereqsText)} • ${escapeHtml(item.summary)}
            </div>
          </div>
          <div class="info-score-chip">
            <span class="status-dot dot-violet" aria-hidden="true"></span>
            <span>Club / Sport</span>
          </div>
        </div>
      `;
      return;
    }

    const subject = subjectById.get(item.subjectId);
    const tier = getMasteryTier(item.score);

    infoBar.innerHTML = `
      <div class="info-populated">
        <div class="info-main">
          <div class="info-title-row">
            <span class="info-topic-name">${escapeHtml(item.name)}</span>
            <span class="subject-pill">${escapeHtml(subject ? `${subject.code} • ${subject.shortName}` : "")}</span>
          </div>
          <div class="info-prereqs">
            <strong>Prerequisites:</strong> ${escapeHtml(directPrereqsText)}
          </div>
        </div>
        <div class="info-score-chip">
          <span class="status-dot dot-${tier}" aria-hidden="true"></span>
          <span>${item.score}%</span>
        </div>
      </div>
    `;
  }

  function highlightNodeSet(activeSet, focusNodeId = null) {
    if (!visNodesDataSet || !visEdgesDataSet) return;
    const allItems = Array.from(graphItemById.values());

    if (!activeSet) {
      const nodeUpdates = allItems.map((item) => ({
        id: item.id,
        color: getNodeColorStyle(item, false),
        font: { color: "#FAFAFA", size: 12, face: "Inter" },
        borderWidth: 1
      }));
      const edgeUpdates = visEdgesDataSet.getIds().map((edgeId) => ({
        id: edgeId,
        color: { color: "rgba(255, 255, 255, 0.18)", highlight: "#38BDF8" },
        width: 1.2
      }));
      visNodesDataSet.update(nodeUpdates);
      visEdgesDataSet.update(edgeUpdates);
      return;
    }

    const nodeUpdates = allItems.map((item) => {
      const inChain = activeSet.has(item.id);
      const isSelected = item.id === focusNodeId;
      return {
        id: item.id,
        color: getNodeColorStyle(item, !inChain),
        font: {
          color: inChain ? "#FAFAFA" : "rgba(161, 161, 170, 0.25)",
          size: 12,
          face: "Inter"
        },
        borderWidth: isSelected ? 1.8 : inChain ? 1.3 : 1
      };
    });

    const edgeUpdates = visEdgesDataSet.get().map((edge) => {
      const activeEdge = activeSet.has(edge.from) && activeSet.has(edge.to);
      return {
        id: edge.id,
        color: activeEdge
          ? { color: "#38BDF8", highlight: "#38BDF8" }
          : { color: "rgba(255, 255, 255, 0.05)", highlight: "rgba(255, 255, 255, 0.1)" },
        width: activeEdge ? 2 : 1
      };
    });

    visNodesDataSet.update(nodeUpdates);
    visEdgesDataSet.update(edgeUpdates);
  }

  function applyCramModeToGraph() {
    if (!visNodesDataSet || !visEdgesDataSet || selectedNodeId) return;
    if (!cramModeEnabled) {
      highlightNodeSet(null);
      return;
    }
    const { cramTopicIds } = getCramTriageContext();
    const highlighted = new Set();
    for (const id of cramTopicIds) {
      highlighted.add(id);
      getAncestorPrereqs(id, highlighted);
    }
    highlightNodeSet(highlighted.size ? highlighted : null);
  }

  function highlightPrerequisiteChain(nodeId) {
    selectedNodeId = nodeId;

    if (!nodeId) {
      if (cramModeEnabled) {
        applyCramModeToGraph();
      } else {
        highlightNodeSet(null);
      }
      renderGraphInfoBar(null);
      return;
    }

    const chainNodes = getAncestorPrereqs(nodeId, new Set([nodeId]));
    highlightNodeSet(chainNodes, nodeId);
    renderGraphInfoBar(nodeId);
  }

  function applyGraphFilters() {
    if (!visNodesDataSet || !visEdgesDataSet) return;

    const allItems = Array.from(graphItemById.values());
    const visibleIds = new Set();

    const nodeUpdates = allItems.map((item) => {
      const groupKey = item.isExtracurricular ? "extracurricular" : item.subjectId;
      const isVisible = activeGraphGroups.has(groupKey);
      if (isVisible) visibleIds.add(item.id);
      return {
        id: item.id,
        hidden: !isVisible
      };
    });

    const edgeUpdates = visEdgesDataSet.get().map((edge) => ({
      id: edge.id,
      hidden: !(visibleIds.has(edge.from) && visibleIds.has(edge.to))
    }));

    visNodesDataSet.update(nodeUpdates);
    visEdgesDataSet.update(edgeUpdates);

    if (selectedNodeId && !visibleIds.has(selectedNodeId)) {
      if (visNetwork) visNetwork.unselectAll();
      highlightPrerequisiteChain(null);
    }
  }

  function renderGraphFilters() {
    const filtersEl = document.getElementById("graph-filters");
    if (!filtersEl) return;

    const filterItems = [
      ...activeSubjects.map((s) => ({
        key: s.id,
        label: `${s.code} ${s.shortName}`,
        dotClass: "dot-cyan"
      })),
      {
        key: "extracurricular",
        label: "Extracurriculars",
        dotClass: "dot-violet"
      }
    ];

    filtersEl.innerHTML = filterItems
      .map((item) => {
        const checked = activeGraphGroups.has(item.key);
        return `
          <label class="graph-filter-item ${checked ? "" : "unchecked"}">
            <input type="checkbox" value="${escapeHtml(item.key)}" ${checked ? "checked" : ""} />
            <span class="status-dot ${item.dotClass}" aria-hidden="true"></span>
            <span>${escapeHtml(item.label)}</span>
          </label>
        `;
      })
      .join("");
  }

  function initGraphFilters() {
    const filtersEl = document.getElementById("graph-filters");
    if (!filtersEl) return;

    renderGraphFilters();

    filtersEl.addEventListener("change", (e) => {
      const cb = e.target.closest('input[type="checkbox"]');
      if (!cb) return;
      const key = cb.value;
      const labelEl = cb.closest(".graph-filter-item");

      if (cb.checked) {
        activeGraphGroups.add(key);
        if (labelEl) labelEl.classList.remove("unchecked");
      } else {
        activeGraphGroups.delete(key);
        if (labelEl) labelEl.classList.add("unchecked");
      }

      writeStorage(STORAGE_KEYS.graphFilters, JSON.stringify(Array.from(activeGraphGroups)));
      applyGraphFilters();
    });
  }

  function updateZoomUI(scale) {
    const readout = document.getElementById("graph-zoom-readout");
    const zoomInBtn = document.getElementById("zoom-in-btn");
    const zoomOutBtn = document.getElementById("zoom-out-btn");
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));

    if (readout) {
      readout.textContent = `${Math.round(clamped * 100)}%`;
    }
    if (zoomInBtn) {
      zoomInBtn.disabled = clamped >= MAX_ZOOM - 0.01;
    }
    if (zoomOutBtn) {
      zoomOutBtn.disabled = clamped <= MIN_ZOOM + 0.01;
    }
  }

  function fitGraphWithinLimits(animate = true) {
    if (!visNetwork) return;
    visNetwork.fit({
      animation: animate ? { duration: 300, easingFunction: "easeInOutQuad" } : false
    });

    const clampAfterFit = () => {
      if (!visNetwork) return;
      const s = visNetwork.getScale();
      if (s < MIN_ZOOM) {
        visNetwork.moveTo({ scale: MIN_ZOOM, animation: false });
      } else if (s > MAX_ZOOM) {
        visNetwork.moveTo({ scale: MAX_ZOOM, animation: false });
      }
      lastZoomPosition = visNetwork.getViewPosition();
      updateZoomUI(visNetwork.getScale());
    };

    if (animate) {
      setTimeout(clampAfterFit, 320);
    } else {
      clampAfterFit();
    }
  }

  function buildVisGraphPayload() {
    const allItems = Array.from(graphItemById.values());
    const rippleMap = computeRippleRankings(activeTopics, currentUserData.edges || [], activeDeadlines);

    const nodes = allItems.map((item) => {
      const groupKey = item.isExtracurricular ? "extracurricular" : item.subjectId;
      const hidden = !activeGraphGroups.has(groupKey);

      if (item.isExtracurricular) {
        return {
          id: item.id,
          label: `${item.name}  •  Club`,
          title: `Extracurricular — ${item.name} (${item.schedule})`,
          color: getNodeColorStyle(item, false),
          hidden,
          shape: "box",
          margin: { top: 8, right: 14, bottom: 8, left: 14 },
          borderWidth: 1,
          borderWidthSelected: 1.8,
          font: { color: "#FAFAFA", size: 12, face: "Inter" }
        };
      }

      const subj = subjectById.get(item.subjectId);
      const rip = rippleMap.get(item.id);
      const isBottleneck = Boolean(rip && rip.isBottleneck);
      const baseColor = getNodeColorStyle(item, false);
      const nodeColor = isBottleneck
        ? { ...baseColor, border: "#f59e0b", highlight: { ...baseColor.highlight, border: "#fbbf24" } }
        : baseColor;

      return {
        id: item.id,
        label: isBottleneck ? `${item.name}  •  ${item.score}%\nBottleneck (${rip.downstreamCount})` : `${item.name}  •  ${item.score}%`,
        title: `${subj ? subj.code : ""} — ${item.name} (${item.score}%)${isBottleneck ? ` • Blocks ${rip.downstreamCount} topics` : ""}`,
        color: nodeColor,
        hidden,
        shape: "box",
        margin: isBottleneck ? { top: 11, right: 18, bottom: 11, left: 18 } : { top: 8, right: 14, bottom: 8, left: 14 },
        borderWidth: isBottleneck ? 2.4 : 1,
        borderWidthSelected: 2.6,
        shadow: isBottleneck ? { enabled: true, color: "rgba(245, 158, 11, 0.35)", size: 12, x: 0, y: 0 } : false,
        font: { color: "#FAFAFA", size: isBottleneck ? 13 : 12, face: "Inter" }
      };
    });

    const edges = [];
    for (const item of allItems) {
      const targetVisible = activeGraphGroups.has(
        item.isExtracurricular ? "extracurricular" : item.subjectId
      );
      for (const prereqId of item.prerequisites || []) {
        const prereqItem = graphItemById.get(prereqId);
        if (prereqItem) {
          const sourceVisible = activeGraphGroups.has(
            prereqItem.isExtracurricular ? "extracurricular" : prereqItem.subjectId
          );
          edges.push({
            id: `${prereqId}__${item.id}`,
            from: prereqId,
            to: item.id,
            hidden: !(targetVisible && sourceVisible),
            arrows: { to: { enabled: true, scaleFactor: 0.55 } },
            color: {
              color: "rgba(255, 255, 255, 0.18)",
              highlight: "#38BDF8",
              hover: "rgba(255, 255, 255, 0.35)"
            },
            width: 1.2,
            smooth: {
              type: "cubicBezier",
              forceDirection: "horizontal",
              roundness: 0.45
            }
          });
        }
      }
    }

    return { nodes, edges };
  }

  const HIERARCHICAL_LAYOUT_OPTIONS = {
    hierarchical: {
      enabled: true,
      direction: "LR",
      sortMethod: "directed",
      nodeSpacing: 110,
      levelSeparation: 180,
      treeSpacing: 110,
      blockShifting: true,
      edgeMinimization: true
    }
  };

  function unlockFreeNodeDragging() {
    if (!visNetwork) return;
    visNetwork.setOptions({
      layout: { hierarchical: false },
      interaction: { dragNodes: true, dragView: true }
    });
  }

  function rebuildVisGraphData() {
    renderGraphFilters();
    if (!visNetwork || !visNodesDataSet || !visEdgesDataSet) return;

    visNetwork.setOptions({ layout: HIERARCHICAL_LAYOUT_OPTIONS });

    const { nodes, edges } = buildVisGraphPayload();
    visNodesDataSet.clear();
    visEdgesDataSet.clear();
    visNodesDataSet.add(nodes);
    visEdgesDataSet.add(edges);

    visNetwork.once("afterDrawing", () => {
      unlockFreeNodeDragging();
      if (cramModeEnabled) {
        applyCramModeToGraph();
      }
      fitGraphWithinLimits(false);
    });
  }

  function initKnowledgeGraph() {
    initGraphFilters();

    const container = document.getElementById("vis-network-container");
    if (!container) return;

    if (typeof window.vis === "undefined") {
      container.innerHTML = `<div class="info-empty" style="padding:24px;">vis-network could not be loaded. Check internet connection for CDN access.</div>`;
      return;
    }

    const { nodes, edges } = buildVisGraphPayload();
    visNodesDataSet = new window.vis.DataSet(nodes);
    visEdgesDataSet = new window.vis.DataSet(edges);

    const options = {
      layout: HIERARCHICAL_LAYOUT_OPTIONS,
      physics: {
        enabled: false
      },
      interaction: {
        zoomView: false,
        dragNodes: true,
        dragView: true,
        hover: true,
        tooltipDelay: 150,
        navigationButtons: false,
        keyboard: false
      },
      nodes: {
        shapeProperties: {
          borderRadius: 18
        }
      }
    };

    visNetwork = new window.vis.Network(
      container,
      { nodes: visNodesDataSet, edges: visEdgesDataSet },
      options
    );

    visNetwork.once("afterDrawing", () => {
      unlockFreeNodeDragging();
      if (cramModeEnabled) applyCramModeToGraph();
      fitGraphWithinLimits(false);
    });

    visNetwork.on("dragEnd", () => {
      lastZoomPosition = visNetwork.getViewPosition();
    });

    visNetwork.on("zoom", () => {
      const scale = visNetwork.getScale();
      if (scale < MIN_ZOOM) {
        visNetwork.moveTo({ position: lastZoomPosition, scale: MIN_ZOOM });
        updateZoomUI(MIN_ZOOM);
      } else if (scale > MAX_ZOOM) {
        visNetwork.moveTo({ position: lastZoomPosition, scale: MAX_ZOOM });
        updateZoomUI(MAX_ZOOM);
      } else {
        lastZoomPosition = visNetwork.getViewPosition();
        updateZoomUI(scale);
      }
    });

    visNetwork.on("animationFinished", () => {
      lastZoomPosition = visNetwork.getViewPosition();
      updateZoomUI(visNetwork.getScale());
    });

    visNetwork.on("click", (params) => {
      if (params.nodes && params.nodes.length > 0) {
        highlightPrerequisiteChain(params.nodes[0]);
      } else {
        highlightPrerequisiteChain(null);
      }
    });

    const zoomInBtn = document.getElementById("zoom-in-btn");
    const zoomOutBtn = document.getElementById("zoom-out-btn");
    const resetBtn = document.getElementById("reset-graph-btn");

    if (zoomInBtn) {
      zoomInBtn.addEventListener("click", () => {
        const nextScale = Math.min(
          MAX_ZOOM,
          Number((visNetwork.getScale() + ZOOM_STEP).toFixed(2))
        );
        visNetwork.moveTo({
          scale: nextScale,
          animation: { duration: 200, easingFunction: "easeInOutQuad" }
        });
        updateZoomUI(nextScale);
      });
    }

    if (zoomOutBtn) {
      zoomOutBtn.addEventListener("click", () => {
        const nextScale = Math.max(
          MIN_ZOOM,
          Number((visNetwork.getScale() - ZOOM_STEP).toFixed(2))
        );
        visNetwork.moveTo({
          scale: nextScale,
          animation: { duration: 200, easingFunction: "easeInOutQuad" }
        });
        updateZoomUI(nextScale);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        visNetwork.unselectAll();
        highlightPrerequisiteChain(null);
        fitGraphWithinLimits(true);
      });
    }
  }

  function locateTopicInGraph(topicId) {
    const studioSplit = document.getElementById("studio-split");
    const graphPanel = document.getElementById("knowledge-graph");

    const topic = graphItemById.get(topicId);
    if (topic) {
      const groupKey = topic.isExtracurricular ? "extracurricular" : topic.subjectId;
      if (!activeGraphGroups.has(groupKey)) {
        activeGraphGroups.add(groupKey);
        writeStorage(STORAGE_KEYS.graphFilters, JSON.stringify(Array.from(activeGraphGroups)));
        const cb = document.querySelector(`#graph-filters input[value="${groupKey}"]`);
        if (cb) {
          cb.checked = true;
          const labelEl = cb.closest(".graph-filter-item");
          if (labelEl) labelEl.classList.remove("unchecked");
        }
        applyGraphFilters();
      }
    }

    if (studioSplit && studioSplit.classList.contains("expanded-flow")) {
      studioSplit.classList.remove("expanded-flow");
      document.querySelectorAll(".expand-btn").forEach((btn) => {
        btn.textContent = "Expand";
        btn.setAttribute("aria-expanded", "false");
      });
    }

    if (graphPanel) {
      graphPanel.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    if (visNetwork) {
      setTimeout(() => {
        visNetwork.selectNodes([topicId]);
        highlightPrerequisiteChain(topicId);
        visNetwork.focus(topicId, {
          scale: 1.25,
          animation: { duration: 600, easingFunction: "easeInOutQuad" }
        });
        updateZoomUI(1.25);
      }, 320);
    }
  }

  // ---------------------------------------------------------------------------
  // 3B. Mermaid Study Flow & Expand Toggles
  // ---------------------------------------------------------------------------
  function buildMermaidDefinition(subjectId) {
    const subjectTopics = activeTopics.filter((t) => t.subjectId === subjectId);
    const subjectTopicIds = new Set(subjectTopics.map((t) => t.id));

    const externalPrereqs = new Map();
    for (const t of subjectTopics) {
      for (const prereqId of t.prerequisites || []) {
        if (!subjectTopicIds.has(prereqId) && topicById.has(prereqId)) {
          externalPrereqs.set(prereqId, topicById.get(prereqId));
        }
      }
    }

    const lines = [
      "flowchart TD",
      "classDef critical fill:#18181B,stroke:#F87171,stroke-width:1px,color:#FAFAFA;",
      "classDef shaky fill:#18181B,stroke:#FBBF24,stroke-width:1px,color:#FAFAFA;",
      "classDef mastered fill:#18181B,stroke:#27272A,stroke-width:1px,color:#FAFAFA;",
      "classDef external fill:#111113,stroke:#27272A,stroke-width:1px,stroke-dasharray:4 4,color:#A1A1AA;"
    ];

    function sanitizeLabel(text) {
      return text.replace(/"/g, "'");
    }

    for (const ext of externalPrereqs.values()) {
      const extSubj = subjectById.get(ext.subjectId);
      const label = sanitizeLabel(`${ext.name}<br/>${extSubj ? extSubj.code : ""} • ${ext.score}%`);
      lines.push(`${ext.id}["${label}"]:::external`);
    }

    const orderedTopics = [...subjectTopics].sort(
      (a, b) => (a.prerequisites || []).length - (b.prerequisites || []).length || a.score - b.score
    );

    for (const t of orderedTopics) {
      const tier = getMasteryTier(t.score);
      const cls = tier === "red" ? "critical" : tier === "amber" ? "shaky" : "mastered";
      const statusText = tier === "red" ? "Revise First" : tier === "amber" ? "Strengthen" : "Solid";
      const label = sanitizeLabel(`${t.name}<br/>${t.score}% • ${statusText}`);
      lines.push(`${t.id}["${label}"]:::${cls}`);
    }

    for (const t of orderedTopics) {
      for (const prereqId of t.prerequisites || []) {
        if (subjectTopicIds.has(prereqId) || externalPrereqs.has(prereqId)) {
          lines.push(`${prereqId} --> ${t.id}`);
        }
      }
    }

    return lines.join("\n");
  }

  async function renderStudyFlow(subjectId) {
    const output = document.getElementById("mermaid-output");
    const banner = document.getElementById("flow-priority-banner");
    if (!output) return;

    const subjectTopics = activeTopics.filter((t) => t.subjectId === subjectId);
    const subject = subjectById.get(subjectId);

    const priorityTopic = [...subjectTopics].sort(
      (a, b) =>
        (a.score < 65 ? -1 : 0) - (b.score < 65 ? -1 : 0) ||
        (a.prerequisites || []).length - (b.prerequisites || []).length ||
        a.score - b.score
    )[0];

    if (banner) {
      if (priorityTopic) {
        banner.innerHTML = `Recommended starting point for <strong>${escapeHtml(
          subject ? subject.shortName : ""
        )}</strong>: <strong>${escapeHtml(priorityTopic.name)}</strong> (${priorityTopic.score}% mastery, ~${
          priorityTopic.estHours || 2.0
        }h focus).`;
      } else {
        banner.innerHTML = `No topics recorded yet for <strong>${escapeHtml(
          subject ? subject.shortName : ""
        )}</strong>.`;
      }
    }

    if (!subjectTopics.length) {
      output.innerHTML = `<div class="info-empty">Add a topic to this subject via + Add to generate its study flow.</div>`;
      return;
    }

    if (typeof window.mermaid === "undefined") {
      output.innerHTML = `<div class="info-empty">Mermaid.js could not be loaded from CDN.</div>`;
      return;
    }

    const definition = buildMermaidDefinition(subjectId);
    mermaidRenderCounter += 1;
    const diagramId = `studyflow-svg-${mermaidRenderCounter}`;

    try {
      const { svg } = await window.mermaid.render(diagramId, definition);
      output.innerHTML = svg;
    } catch (err) {
      console.error("Mermaid render error:", err);
      output.innerHTML = `<div class="info-empty">Unable to render flowchart for this subject.</div>`;
    }
  }

  function populateFlowSubjectDropdown() {
    const select = document.getElementById("flow-subject-select");
    const output = document.getElementById("mermaid-output");
    const banner = document.getElementById("flow-priority-banner");
    if (!select) return;

    if (!activeSubjects.length) {
      select.innerHTML = `<option value="">No subjects yet</option>`;
      if (banner) {
        banner.innerHTML = `Add a topic via <strong>+ Add</strong> or sync scores to generate a study flow.`;
      }
      if (output) {
        output.innerHTML = `<div class="info-empty">No subjects available yet.</div>`;
      }
      return;
    }

    const currentVal = select.value;
    select.innerHTML = activeSubjects
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`)
      .join("");

    const savedSubj = readStorage(STORAGE_KEYS.flowSubject, activeSubjects[0].id);
    const preferred = subjectById.has(currentVal)
      ? currentVal
      : subjectById.has(savedSubj)
      ? savedSubj
      : activeSubjects[0].id;
    select.value = preferred;
    renderStudyFlow(preferred);
  }

  function initStudyFlowAndPanels() {
    if (typeof window.mermaid !== "undefined") {
      window.mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        securityLevel: "loose",
        flowchart: {
          useMaxWidth: true,
          htmlLabels: true,
          curve: "basis",
          nodeSpacing: 30,
          rankSpacing: 42
        },
        themeVariables: {
          darkMode: true,
          background: "#09090B",
          primaryColor: "#18181B",
          primaryBorderColor: "#27272A",
          primaryTextColor: "#FAFAFA",
          mainBkg: "#18181B",
          nodeBkg: "#18181B",
          nodeBorder: "#27272A",
          lineColor: "rgba(255, 255, 255, 0.25)",
          textColor: "#FAFAFA",
          fontFamily: "Inter, -apple-system, sans-serif",
          fontSize: "13px"
        }
      });
    }

    const select = document.getElementById("flow-subject-select");
    if (select) {
      populateFlowSubjectDropdown();
      select.addEventListener("change", () => {
        writeStorage(STORAGE_KEYS.flowSubject, select.value);
        renderStudyFlow(select.value);
      });
    }

    const studioSplit = document.getElementById("studio-split");
    const expandButtons = Array.from(document.querySelectorAll(".expand-btn"));

    expandButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.target;
        const className = target === "graph" ? "expanded-graph" : "expanded-flow";
        const isExpanding = !studioSplit.classList.contains(className);

        studioSplit.classList.remove("expanded-graph", "expanded-flow");
        expandButtons.forEach((b) => {
          b.textContent = "Expand";
          b.setAttribute("aria-expanded", "false");
        });

        if (isExpanding) {
          studioSplit.classList.add(className);
          btn.textContent = "Collapse";
          btn.setAttribute("aria-expanded", "true");
        }

        if (visNetwork) {
          setTimeout(() => {
            visNetwork.redraw();
            if (selectedNodeId) {
              visNetwork.focus(selectedNodeId, { scale: 1.15, animation: false });
              updateZoomUI(1.15);
            } else {
              fitGraphWithinLimits(true);
            }
          }, 80);
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Gap Finder & Prerequisite Ripple Ranking ("Leverage Score")
  // ---------------------------------------------------------------------------
  let gapSortMode = "leverage"; // "leverage" | "mastery"

  function computeRippleRankings(topics, edges, upcomingExams) {
    const adj = new Map();
    const byId = new Map();
    const byName = new Map();

    (topics || []).forEach((t) => {
      byId.set(t.id, t);
      byName.set(String(t.name || "").trim().toLowerCase(), t);
      adj.set(t.id, new Set());
    });

    (topics || []).forEach((t) => {
      (t.prerequisites || []).forEach((pRef) => {
        const pTopic = byId.get(pRef) || byName.get(String(pRef || "").trim().toLowerCase());
        if (pTopic && adj.has(pTopic.id)) {
          adj.get(pTopic.id).add(t.id);
        }
      });
    });

    (edges || []).forEach((e) => {
      const fromT = byId.get(e.from_topic) || byName.get(String(e.from_topic || "").trim().toLowerCase());
      const toT = byId.get(e.to_topic) || byName.get(String(e.to_topic || "").trim().toLowerCase());
      if (fromT && toT && adj.has(fromT.id)) {
        adj.get(fromT.id).add(toT.id);
      }
    });

    const urgentSubjects = new Set();
    (upcomingExams || []).forEach((ex) => {
      const due = ex.dueDate || ex.due_date;
      if (!due) return;
      const dLeft = daysBetweenToday(due);
      if (dLeft >= 0 && dLeft <= 14) {
        if (ex.subjectId) urgentSubjects.add(String(ex.subjectId).toLowerCase());
        if (ex.weight) urgentSubjects.add(String(ex.weight).toLowerCase());
      }
    });

    const rankings = new Map();
    (topics || []).forEach((t) => {
      const visited = new Set([t.id]);
      const queue = [t.id];
      const downstreamTopics = [];

      while (queue.length > 0) {
        const cur = queue.shift();
        const neighbors = adj.get(cur) || new Set();
        neighbors.forEach((nextId) => {
          if (!visited.has(nextId)) {
            visited.add(nextId);
            queue.push(nextId);
            const nt = byId.get(nextId);
            if (nt) downstreamTopics.push(nt.name);
          }
        });
      }

      const mastery = Number(t.score ?? t.mastery ?? 50);
      const downstreamCount = downstreamTopics.length;
      const weakness = Math.max(0, 100 - mastery);
      const subj = subjectById.get(t.subjectId);
      const subjMatch =
        (t.subjectId && urgentSubjects.has(String(t.subjectId).toLowerCase())) ||
        (subj &&
          (urgentSubjects.has(String(subj.name || "").toLowerCase()) ||
            urgentSubjects.has(String(subj.code || "").toLowerCase())));
      const examBoost = subjMatch ? 1.35 : 1.0;
      const leverageScore = Math.round(weakness * (1 + 0.45 * downstreamCount) * examBoost);

      rankings.set(t.id, {
        downstreamTopics,
        downstreamCount,
        leverageScore,
        isBottleneck: downstreamCount >= 2 && mastery < 55
      });
    });

    return rankings;
  }

  function renderGapFinder() {
    const listEl = document.getElementById("gap-cards-list");
    const summaryBadge = document.getElementById("gap-summary-badge");
    if (!listEl) return;

    const rankings = computeRippleRankings(activeTopics, currentUserData.edges || [], activeDeadlines);
    let gaps = computeDiagnosticGaps().map((g) => ({
      ...g,
      ripple: rankings.get(g.topic.id) || { downstreamTopics: [], downstreamCount: 0, leverageScore: 100 - g.topic.score, isBottleneck: false }
    }));

    if (gapSortMode === "leverage") {
      gaps.sort((a, b) => b.ripple.leverageScore - a.ripple.leverageScore || a.topic.score - b.topic.score);
    } else {
      gaps.sort((a, b) => a.topic.score - b.topic.score);
    }

    if (summaryBadge) {
      const directCount = gaps.filter((g) => g.isSelfWeak).length;
      const rippleCount = gaps.length - directCount;
      summaryBadge.textContent = `${directCount} Critical (<65%) • ${rippleCount} Prerequisite-Exposed`;
    }

    if (!gaps.length) {
      const msg =
        activeTopics.length === 0
          ? "No gaps flagged yet. Upload Grades & Syllabus or add topics to run diagnostics."
          : "All topics and prerequisites are above 65% mastery.";
      listEl.innerHTML = `<div class="graph-info-bar"><div class="info-empty">${msg}</div></div>`;
      return;
    }

    listEl.innerHTML = gaps
      .map((gap) => {
        const { topic, subject, isSelfWeak, causeText, ripple } = gap;
        const tier = getMasteryTier(topic.score);
        const sevLabel = isSelfWeak ? "Critical Gap" : "Weak Foundation";
        const blocksPill =
          ripple.downstreamCount > 0
            ? `<span class="blocks-pill" title="Unlocks: ${escapeHtml(ripple.downstreamTopics.join(", "))}">Blocks ${ripple.downstreamCount} topic${ripple.downstreamCount === 1 ? "" : "s"}</span>`
            : "";
        const unlocksLine =
          ripple.downstreamCount > 0
            ? `<div class="gap-unlocks-line">Unlocks: ${escapeHtml(ripple.downstreamTopics.slice(0, 4).join(", "))}</div>`
            : "";

        return `
          <article class="gap-card">
            <div class="gap-topic-col">
              <div class="gap-topic-title-row">
                <span class="status-dot dot-${tier}" aria-hidden="true"></span>
                <span class="gap-topic-name">${escapeHtml(topic.name)}</span>
              </div>
              <div class="gap-badges">
                <span class="subject-pill">${escapeHtml(subject ? `${subject.code} • ${subject.shortName}` : "")}</span>
                <span class="severity-tag">${sevLabel}</span>
                <span class="leverage-pill">Leverage: ${ripple.leverageScore}</span>
                ${blocksPill}
              </div>
              ${unlocksLine}
            </div>

            <div class="gap-meter-col">
              <div class="meter-label-row">
                <span>Mastery</span>
                <span class="meter-pct">${topic.score}%</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill fill-${tier}" style="width: ${topic.score}%"></div>
              </div>
            </div>

            <div class="gap-cause-col">
              <strong>Cause:</strong> ${escapeHtml(causeText)}
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="planner-btn planner-btn-accent gap-flowchart-btn" data-topic-id="${escapeHtml(topic.id)}">
                Study Flowchart
              </button>
              <button type="button" class="locate-btn" data-topic-id="${escapeHtml(topic.id)}">
                Locate in Graph
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M5 12h14M13 5l7 7-7 7" />
                </svg>
              </button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function initGapFinder() {
    const listEl = document.getElementById("gap-cards-list");
    const sortLevBtn = document.getElementById("gap-sort-leverage");
    const sortMasBtn = document.getElementById("gap-sort-mastery");
    if (!listEl) return;

    function setSort(mode) {
      gapSortMode = mode;
      if (sortLevBtn) sortLevBtn.classList.toggle("active", mode === "leverage");
      if (sortMasBtn) sortMasBtn.classList.toggle("active", mode === "mastery");
      renderGapFinder();
    }

    if (sortLevBtn) sortLevBtn.addEventListener("click", () => setSort("leverage"));
    if (sortMasBtn) sortMasBtn.addEventListener("click", () => setSort("mastery"));

    renderGapFinder();

    listEl.addEventListener("click", (e) => {
      const fcBtn = e.target.closest(".gap-flowchart-btn");
      if (fcBtn && openFlowchartHelper) {
        const t = topicById.get(fcBtn.dataset.topicId);
        if (t) {
          const s = subjectById.get(t.subjectId);
          openFlowchartHelper({
            blockId: null,
            subject: s ? s.name : "General",
            topic: t.name,
            mastery: t.score,
            gap_reason: t.summary || "",
            prerequisites: t.prerequisites || [],
            focus_type: t.score < 50 ? "repair_gap" : "practice"
          });
        }
        return;
      }
      const btn = e.target.closest(".locate-btn");
      if (!btn) return;
      locateTopicInGraph(btn.dataset.topicId);
    });
  }

  // ---------------------------------------------------------------------------
  // 5. Side-by-Side Comparison
  // ---------------------------------------------------------------------------
  function renderCompareColumn(bodyEl, subjectId) {
    if (!bodyEl) return;

    const subjectTopics = activeTopics.filter((t) => t.subjectId === subjectId);
    const avgMastery = subjectTopics.length
      ? Math.round(subjectTopics.reduce((sum, t) => sum + t.score, 0) / subjectTopics.length)
      : 0;
    const criticalGaps = subjectTopics.filter((t) => t.score < 65).length;
    const avgTier = getMasteryTier(avgMastery);

    const topicsHtml = subjectTopics.length
      ? subjectTopics
          .map((t) => {
            const tier = getMasteryTier(t.score);
            return `
              <div class="compare-topic-row">
                <div class="compare-topic-top">
                  <span class="compare-topic-left">
                    <span class="status-dot dot-${tier}" aria-hidden="true"></span>
                    <span class="compare-topic-name">${escapeHtml(t.name)}</span>
                  </span>
                  <span class="compare-topic-score">${t.score}%</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill fill-${tier}" data-target-width="${t.score}" style="width: 0%"></div>
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="info-empty" style="padding: 12px 0;">No topics in this subject yet.</div>`;

    bodyEl.innerHTML = `
      <div class="compare-stats">
        <div class="stat-tile">
          <span class="stat-label">Average Mastery</span>
          <div class="stat-value-row">
            <span class="status-dot dot-${avgTier}" aria-hidden="true"></span>
            <span class="stat-value">${avgMastery}%</span>
          </div>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Critical Gaps (&lt;65%)</span>
          <div class="stat-value-row">
            <span class="status-dot ${criticalGaps > 0 ? "dot-red" : "dot-green"}" aria-hidden="true"></span>
            <span class="stat-value">${criticalGaps}</span>
          </div>
        </div>
      </div>
      <div class="compare-topics">${topicsHtml}</div>
    `;

    requestAnimationFrame(() => {
      bodyEl.querySelectorAll(".progress-fill[data-target-width]").forEach((bar) => {
        bar.style.width = `${bar.dataset.targetWidth}%`;
      });
    });
  }

  function populateCompareDropdowns() {
    const leftSelect = document.getElementById("compare-select-left");
    const rightSelect = document.getElementById("compare-select-right");
    const leftBody = document.getElementById("compare-body-left");
    const rightBody = document.getElementById("compare-body-right");
    if (!leftSelect || !rightSelect) return;

    if (!activeSubjects.length) {
      leftSelect.innerHTML = `<option value="">No subjects yet</option>`;
      rightSelect.innerHTML = `<option value="">No subjects yet</option>`;
      if (leftBody) leftBody.innerHTML = `<div class="info-empty">Add a subject to compare mastery.</div>`;
      if (rightBody) rightBody.innerHTML = `<div class="info-empty">Add a subject to compare mastery.</div>`;
      return;
    }

    const prevLeft = leftSelect.value;
    const prevRight = rightSelect.value;

    const optionsHtml = activeSubjects
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`)
      .join("");

    leftSelect.innerHTML = optionsHtml;
    rightSelect.innerHTML = optionsHtml;

    const fallbackLeft = activeSubjects[0].id;
    const fallbackRight = activeSubjects[1] ? activeSubjects[1].id : activeSubjects[0].id;
    const savedLeft = readStorage(STORAGE_KEYS.compareLeft, fallbackLeft);
    const savedRight = readStorage(STORAGE_KEYS.compareRight, fallbackRight);

    leftSelect.value = subjectById.has(prevLeft)
      ? prevLeft
      : subjectById.has(savedLeft)
      ? savedLeft
      : fallbackLeft;
    rightSelect.value = subjectById.has(prevRight)
      ? prevRight
      : subjectById.has(savedRight)
      ? savedRight
      : fallbackRight;

    renderCompareColumn(leftBody, leftSelect.value);
    renderCompareColumn(rightBody, rightSelect.value);
  }

  function initCompare() {
    const leftSelect = document.getElementById("compare-select-left");
    const rightSelect = document.getElementById("compare-select-right");
    const leftBody = document.getElementById("compare-body-left");
    const rightBody = document.getElementById("compare-body-right");
    if (!leftSelect || !rightSelect) return;

    populateCompareDropdowns();

    leftSelect.addEventListener("change", () => {
      writeStorage(STORAGE_KEYS.compareLeft, leftSelect.value);
      renderCompareColumn(leftBody, leftSelect.value);
    });

    rightSelect.addEventListener("change", () => {
      writeStorage(STORAGE_KEYS.compareRight, rightSelect.value);
      renderCompareColumn(rightBody, rightSelect.value);
    });
  }

  // ---------------------------------------------------------------------------
  // 6. "+ Add" Manual Entry Modal & Live Re-Render
  // ---------------------------------------------------------------------------
  function refreshAllViews() {
    rebuildActiveData();
    refreshHeroStatus();
    updatePlannerUI();
    renderWeeklyGrid();
    renderMonthlyGrid();
    rebuildVisGraphData();
    populateFlowSubjectDropdown();
    renderGapFinder();
    populateCompareDropdowns();
  }

  function initAddModal() {
    const backdrop = document.getElementById("add-modal-backdrop");
    const closeBtn = document.getElementById("close-add-modal-btn");
    const navAddBtn = document.getElementById("nav-add-btn");
    const heroAddBtn = document.getElementById("hero-add-btn");
    const errorEl = document.getElementById("modal-error");
    const tabBtns = Array.from(document.querySelectorAll(".modal-tab"));
    const forms = Array.from(document.querySelectorAll(".modal-form"));

    // Topic form fields
    const topicForm = document.getElementById("form-add-topic");
    const topicSubjSelect = document.getElementById("add-topic-subject");
    const newSubjFields = document.getElementById("new-subject-fields");
    const newSubjCode = document.getElementById("add-new-subject-code");
    const newSubjName = document.getElementById("add-new-subject-name");
    const topicNameInput = document.getElementById("add-topic-name");
    const topicPrereqSelect = document.getElementById("add-topic-prereq");
    const topicScoreInput = document.getElementById("add-topic-score");
    const topicScoreVal = document.getElementById("add-topic-score-val");
    const topicDaysInput = document.getElementById("add-topic-days");

    // Deadline / Event form fields
    const dlForm = document.getElementById("form-add-deadline");
    const dlTitleInput = document.getElementById("add-dl-title");
    const dlSubjSelect = document.getElementById("add-dl-subject");
    const dlTypeSelect = document.getElementById("add-dl-type");
    const dlItemTypeSelect = document.getElementById("add-dl-item-type");
    const dlDateInput = document.getElementById("add-dl-date");
    const dlDuringCollegeCb = document.getElementById("add-dl-during-college");
    const dlTimeRow = document.getElementById("add-dl-time-row");
    const dlStartInput = document.getElementById("add-dl-start");
    const dlEndInput = document.getElementById("add-dl-end");

    function syncAddDlTimeVisibility() {
      if (!dlTimeRow || !dlDuringCollegeCb) return;
      dlTimeRow.classList.toggle("hidden", dlDuringCollegeCb.checked);
    }

    if (dlDuringCollegeCb) {
      dlDuringCollegeCb.addEventListener("change", syncAddDlTimeVisibility);
    }
    if (dlItemTypeSelect && dlDuringCollegeCb) {
      dlItemTypeSelect.addEventListener("change", () => {
        if (dlItemTypeSelect.value === "event") {
          dlDuringCollegeCb.checked = true;
        }
        syncAddDlTimeVisibility();
      });
    }
    syncAddDlTimeVisibility();

    // Schedule form fields
    const schedForm = document.getElementById("form-add-schedule");
    const schedTitleInput = document.getElementById("add-sched-title");
    const schedCatSelect = document.getElementById("add-sched-category");
    const schedDaySelect = document.getElementById("add-sched-day");
    const schedStartInput = document.getElementById("add-sched-start");
    const schedEndInput = document.getElementById("add-sched-end");

    if (!backdrop) return;

    function showError(msg) {
      if (!errorEl) return;
      errorEl.textContent = msg;
      errorEl.classList.remove("hidden");
    }

    function clearError() {
      if (!errorEl) return;
      errorEl.textContent = "";
      errorEl.classList.add("hidden");
    }

    function populateModalDropdowns() {
      if (topicSubjSelect) {
        const subjOpts = activeSubjects
          .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`)
          .join("");
        topicSubjSelect.innerHTML = `${subjOpts}<option value="__new__">+ New Subject...</option>`;
        if (newSubjFields) newSubjFields.classList.add("hidden");
      }

      if (topicPrereqSelect) {
        const prereqOpts = activeTopics
          .map((t) => {
            const subj = subjectById.get(t.subjectId);
            return `<option value="${escapeHtml(t.id)}">${escapeHtml(subj ? subj.code : "")} — ${escapeHtml(t.name)} (${t.score}%)</option>`;
          })
          .join("");
        topicPrereqSelect.innerHTML = `<option value="">None (Foundational topic)</option>${prereqOpts}`;
      }

      if (dlSubjSelect) {
        const subjOpts = activeSubjects
          .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.shortName)}</option>`)
          .join("");
        dlSubjSelect.innerHTML = `${subjOpts}<option value="">General</option>`;
      }

      if (dlDateInput && !dlDateInput.value) {
        dlDateInput.value = formatIsoDate(TODAY);
      }
    }

    function setActiveTab(tabKey) {
      clearError();
      tabBtns.forEach((btn) => {
        const active = btn.dataset.tab === tabKey;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
      });
      forms.forEach((form) => {
        form.classList.toggle("hidden", form.dataset.tabPanel !== tabKey);
      });
    }

    function openModal() {
      clearError();
      populateModalDropdowns();
      backdrop.classList.remove("hidden");
      document.body.style.overflow = "hidden";
    }

    function closeModal() {
      backdrop.classList.add("hidden");
      document.body.style.overflow = "";
      clearError();
    }

    if (navAddBtn) navAddBtn.addEventListener("click", openModal);
    if (heroAddBtn) heroAddBtn.addEventListener("click", openModal);
    if (closeBtn) closeBtn.addEventListener("click", closeModal);

    backdrop.querySelectorAll(".modal-cancel-btn").forEach((btn) => {
      btn.addEventListener("click", closeModal);
    });

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !backdrop.classList.contains("hidden")) {
        closeModal();
      }
    });

    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
    });

    if (topicSubjSelect && newSubjFields) {
      topicSubjSelect.addEventListener("change", () => {
        newSubjFields.classList.toggle("hidden", topicSubjSelect.value !== "__new__");
      });
    }

    if (topicScoreInput && topicScoreVal) {
      topicScoreInput.addEventListener("input", () => {
        topicScoreVal.textContent = `${topicScoreInput.value}%`;
      });
    }

    // Save Tab 1: Topic / Score
    if (topicForm) {
      topicForm.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();

        let subjId = topicSubjSelect.value;
        const topicName = topicNameInput.value.trim();
        const prereqId = topicPrereqSelect.value;
        const score = Math.min(100, Math.max(0, Number(topicScoreInput.value)));
        const daysToExam = Math.max(1, Number(topicDaysInput.value) || 7);

        if (subjId === "__new__") {
          const code = newSubjCode.value.trim().toUpperCase();
          const name = newSubjName.value.trim();
          if (!code || !name) {
            showError("Enter both a subject code and name for the new subject.");
            return;
          }
          subjId = slugifyId("subj", code);
          customEntries.subjects.push({
            id: subjId,
            code,
            name,
            shortName: name.length > 18 ? name.slice(0, 18).trim() : name,
            credits: 3,
            color: "#38BDF8"
          });
        }

        if (!topicName) {
          showError("Please enter a topic name.");
          return;
        }

        const newTopicId = slugifyId("topic", topicName);
        customEntries.topics.push({
          id: newTopicId,
          subjectId: subjId,
          name: topicName,
          score,
          prerequisites: prereqId ? [prereqId] : [],
          daysToExam,
          estHours: 2.0,
          summary: `Custom topic added (${daysToExam}d to exam).`
        });

        writeStorage(STORAGE_KEYS.customEntries, JSON.stringify(customEntries));

        // Ensure subject is visible in graph filters
        if (!activeGraphGroups.has(subjId)) {
          activeGraphGroups.add(subjId);
          writeStorage(STORAGE_KEYS.graphFilters, JSON.stringify(Array.from(activeGraphGroups)));
        }

        // Reset inputs & refresh everything immediately
        topicNameInput.value = "";
        newSubjCode.value = "";
        newSubjName.value = "";
        topicScoreInput.value = "55";
        if (topicScoreVal) topicScoreVal.textContent = "55%";

        refreshAllViews();
        closeModal();
      });
    }

    // Save Tab 2: Event / Task Deadline
    if (dlForm) {
      dlForm.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();

        const title = dlTitleInput.value.trim();
        const dueDate = dlDateInput.value;
        const subjectId = dlSubjSelect.value || null;
        const type = dlTypeSelect.value;
        const itemType = dlItemTypeSelect ? dlItemTypeSelect.value : inferItemTypeFromTitle(title, type);
        const duringCollege = dlDuringCollegeCb ? dlDuringCollegeCb.checked : false;
        const startT = !duringCollege && dlStartInput ? dlStartInput.value : null;
        const endT = !duringCollege && dlEndInput ? dlEndInput.value : null;
        const hasExplicitTime = Boolean(!duringCollege && startT);

        if (!title) {
          showError("Please enter a title.");
          return;
        }
        if (!dueDate) {
          showError("Please choose a date.");
          return;
        }

        const timeLabel = hasExplicitTime
          ? endT
            ? `${startT}–${endT}`
            : startT
          : itemType === "event"
            ? "During College"
            : "11:59 PM";

        customEntries.deadlines.push({
          id: slugifyId("dl", title),
          title,
          subjectId,
          dueDate,
          time: timeLabel,
          type,
          weight: type,
          itemType,
          startTime: startT,
          endTime: endT,
          hasExplicitTime
        });

        writeStorage(STORAGE_KEYS.customEntries, JSON.stringify(customEntries));

        dlTitleInput.value = "";
        refreshAllViews();
        closeModal();
        checkAndPromptConflicts();
      });
    }

    // Smart Auto-Detect Category (Learned Memory -> Known Subjects -> AI Micro-Classifier)
    const schedCatHint = document.getElementById("add-sched-cat-hint");
    let schedCatUserLocked = false;
    let schedClassifyTimer = null;

    function resolveLocalCategoryHint(title) {
      const key = String(title || "").trim().toLowerCase().replace(/\s+/g, " ");
      if (!key) return null;
      const learned = (currentUserData.learnedCategories && typeof currentUserData.learnedCategories === "object")
        ? currentUserData.learnedCategories
        : {};
      if (learned[key]) {
        return { category: learned[key], reason: "Learned memory" };
      }
      if (/\b(class\s+test|test|exam|quiz|mid[\s-]?sem|end[\s-]?sem|viva|practical|presentation)\b/i.test(key)) {
        return { category: "EXAM", reason: "Assessment" };
      }
      if (/\b(assignment|submission|submit|journal|homework|hw|deadline|due)\b/i.test(key)) {
        return { category: "DUE", reason: "Submission" };
      }
      if (/\b(self[\s-]?study|revision|revise|prep|practice|focus\s+block)\b/i.test(key)) {
        return { category: "STUDY", reason: "Study block" };
      }
      if (/\b(badminton|football|cricket|basketball|tennis|swim(?:ming)?|club|drama|rehearsal|music|dance|hackathon|workshop|match|sport|sports)\b/i.test(key)) {
        return { category: "CLUB", reason: "Club / Sport" };
      }
      if (/\b(movie|cinema|film|gym|workout|outing|dinner|lunch|party|hangout|errand|doctor|dentist|rest|nap|personal)\b/i.test(key)) {
        return { category: "PERSONAL", reason: "Personal / Leisure" };
      }
      const knownSubjs = (currentUserData.subjects || []).map((s) => String(s.name || s.shortName || "").trim().toLowerCase()).filter(Boolean);
      for (const s of knownSubjs) {
        if (s && (key.includes(s) || s.includes(key))) {
          return { category: "CLASS", reason: `Matches subject: ${s}` };
        }
      }
      return null;
    }

    function setSchedCatHint(text) {
      if (!schedCatHint) return;
      if (!text) {
        schedCatHint.textContent = "";
        schedCatHint.classList.add("hidden");
      } else {
        schedCatHint.textContent = text;
        schedCatHint.classList.remove("hidden");
      }
    }

    async function classifyWithServer(title, startTime, endTime) {
      try {
        const res = await fetch("/api/classify-item", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            start_time: startTime || null,
            end_time: endTime || null,
            known_subjects: (currentUserData.subjects || []).map((s) => s.name || s.shortName).filter(Boolean),
            learned_examples: currentUserData.learnedCategories || {}
          })
        });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    }

    if (schedTitleInput && schedCatSelect) {
      schedCatSelect.addEventListener("change", () => {
        schedCatUserLocked = schedCatSelect.value !== "AUTO";
        if (!schedCatUserLocked) setSchedCatHint("");
      });
      schedTitleInput.addEventListener("input", () => {
        if (schedCatUserLocked) return;
        const val = schedTitleInput.value.trim();
        if (schedClassifyTimer) clearTimeout(schedClassifyTimer);
        if (!val) {
          setSchedCatHint("");
          return;
        }
        const localHit = resolveLocalCategoryHint(val);
        if (localHit) {
          setSchedCatHint(`Auto-detected: ${localHit.category} (${localHit.reason})`);
          return;
        }
        setSchedCatHint("Auto-detecting...");
        schedClassifyTimer = setTimeout(async () => {
          if (schedCatUserLocked || schedTitleInput.value.trim() !== val) return;
          const aiHit = await classifyWithServer(val, schedStartInput?.value, schedEndInput?.value);
          if (aiHit && aiHit.category) {
            setSchedCatHint(`Auto-detected: ${aiHit.category} (${aiHit.reason || "AI"})`);
          } else {
            setSchedCatHint("");
          }
        }, 450);
      });
    }

    // Save Tab 3: Class / Extracurricular
    if (schedForm) {
      schedForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();

        const title = schedTitleInput.value.trim();
        let rawCat = schedCatSelect.value;
        const dayKey = schedDaySelect.value;
        const start = schedStartInput.value;
        const end = schedEndInput.value;

        if (!title) {
          showError("Please enter a class or extracurricular title.");
          return;
        }
        if (!start || !end || end <= start) {
          showError("End time must be later than start time.");
          return;
        }

        if (rawCat === "AUTO") {
          const localHit = resolveLocalCategoryHint(title);
          if (localHit) {
            rawCat = localHit.category;
          } else {
            const aiHit = await classifyWithServer(title, start, end);
            rawCat = (aiHit && aiHit.category) ? aiHit.category : "PERSONAL";
          }
        }

        const catMapToInternal = {
          CLASS: "lecture",
          EXAM: "exam",
          STUDY: "study",
          DUE: "deadline",
          CLUB: "extracurricular",
          PERSONAL: "extracurricular",
          lecture: "lecture",
          exam: "exam",
          study: "study",
          extracurricular: "extracurricular"
        };
        const badgeLabel = ["CLASS", "EXAM", "STUDY", "DUE", "CLUB", "PERSONAL"].includes(rawCat)
          ? rawCat
          : "PERSONAL";
        const category = catMapToInternal[rawCat] || "extracurricular";

        const newId = slugifyId("sched", `${title}-${dayKey}-${start}`);
        const metaMap = {
          CLASS: "Custom Class",
          EXAM: "Exam / Test",
          STUDY: "Study Block",
          DUE: "Task / Due",
          CLUB: "Club / Sport",
          PERSONAL: "Personal"
        };
        const newEntry = {
          id: newId,
          dayKey,
          category,
          badgeLabel,
          time: `${start}–${end}`,
          title,
          subjectId: null,
          meta: metaMap[badgeLabel] || "Custom Block"
        };
        customEntries.scheduleItems.push(newEntry);

        writeStorage(STORAGE_KEYS.customEntries, JSON.stringify(customEntries));

        if (!activeCategories.has(category)) {
          activeCategories.add(category);
          writeStorage(STORAGE_KEYS.categories, JSON.stringify(Array.from(activeCategories)));
          const chip = document.querySelector(`#weekly-legend .legend-chip[data-cat="${category}"]`);
          if (chip) chip.classList.add("active");
        }

        schedTitleInput.value = "";
        schedCatSelect.value = "AUTO";
        schedCatUserLocked = false;
        setSchedCatHint("");
        refreshAllViews();
        closeModal();
        checkAndPromptConflicts();
      });
    }
  }

  let toastTimer = null;

  function showToast(message) {
    const toast = document.getElementById("studyos-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.add("hidden");
    }, 3600);
  }

  function loadActiveProfileIntoMemory(user) {
    activeUser = user;
    activeUserId = user ? user.id : "";
    currentUserData = loadUserData(activeUserId, activeUser);

    customEntries = {
      subjects: currentUserData.subjects,
      topics: currentUserData.topics,
      deadlines: currentUserData.deadlines,
      scheduleItems: currentUserData.schedule_items
    };

    const prefs = currentUserData.preferences || {};
    activeCategories = new Set(
      Array.isArray(prefs.categories)
        ? prefs.categories
        : ["lecture", "deadline", "study", "extracurricular"]
    );
    completedDeadlineIds.clear();
    if (Array.isArray(prefs.completedDeadlines)) {
      prefs.completedDeadlines.forEach((id) => completedDeadlineIds.add(id));
    }

    activeGraphGroups.clear();
    if (Array.isArray(prefs.graphFilters) && prefs.graphFilters.length > 0) {
      prefs.graphFilters.forEach((k) => activeGraphGroups.add(k));
    } else {
      currentUserData.subjects.forEach((s) => activeGraphGroups.add(s.id));
    }

    autoPlannedBlocks = Array.isArray(prefs.autoPlannedBlocks) ? prefs.autoPlannedBlocks : [];
    cramModeEnabled = prefs.cramMode === true;
    selectedNodeId = null;

    document.querySelectorAll("#weekly-legend .legend-chip").forEach((chip) => {
      chip.classList.toggle("active", activeCategories.has(chip.dataset.cat));
    });
    updateTelegramHeaderButton();
  }

  function showLoginScreen() {
    const loginScreen = document.getElementById("login-screen");
    const appMain = document.getElementById("app-main");
    const stickyNav = document.getElementById("sticky-nav");
    const popover = document.getElementById("privacy-popover");

    if (popover) popover.classList.add("hidden");
    if (stickyNav) {
      stickyNav.classList.add("hidden");
      stickyNav.classList.remove("visible");
    }
    if (appMain) appMain.classList.add("hidden");
    if (loginScreen) loginScreen.classList.remove("hidden");

    renderSavedProfiles();
  }

  function showDashboardForUser(user) {
    const loginScreen = document.getElementById("login-screen");
    const appMain = document.getElementById("app-main");
    const stickyNav = document.getElementById("sticky-nav");

    loadActiveProfileIntoMemory(user);
    if (loginScreen) loginScreen.classList.add("hidden");
    if (appMain) appMain.classList.remove("hidden");
    if (stickyNav) {
      stickyNav.classList.remove("hidden");
      stickyNav.classList.add("visible");
    }

    refreshAllViews();
    if (visNetwork) {
      setTimeout(() => fitGraphWithinLimits(false), 120);
    }

    if (!user.onboardingComplete) {
      openOnboardingWizard();
    }
  }

  function renderSavedProfiles() {
    const wrap = document.getElementById("saved-profiles-wrap");
    const list = document.getElementById("saved-profiles-list");
    if (!wrap || !list) return;

    const users = readUsers();
    if (!users.length) {
      wrap.classList.add("hidden");
      list.innerHTML = "";
      return;
    }

    wrap.classList.remove("hidden");
    list.innerHTML = users
      .map((u) => {
        const initial = (u.name || "S").trim().charAt(0).toUpperCase();
        return `
          <button type="button" class="profile-chip" data-user-id="${escapeHtml(u.id)}">
            <span class="user-avatar" aria-hidden="true">${escapeHtml(initial)}</span>
            <span>${escapeHtml(u.name)}</span>
            <span class="profile-chip-meta">${escapeHtml(u.email)}</span>
          </button>
        `;
      })
      .join("");
  }

  function initLoginScreen() {
    const form = document.getElementById("login-form");
    const nameInput = document.getElementById("login-name");
    const emailInput = document.getElementById("login-email");
    const errorEl = document.getElementById("login-error");
    const savedList = document.getElementById("saved-profiles-list");

    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        if (errorEl) errorEl.classList.add("hidden");

        const fullName = (nameInput.value || "").trim();
        const emailOrId = (emailInput.value || "").trim();

        if (!fullName || !emailOrId) {
          if (errorEl) {
            errorEl.textContent = "Please enter both your Full Name and Email or Student ID.";
            errorEl.classList.remove("hidden");
          }
          return;
        }

        const slug = emailOrId
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 32);
        const userId = `user_${slug || "local"}`;

        const users = readUsers();
        let user = users.find((u) => u.id === userId);

        if (!user) {
          user = {
            id: userId,
            name: fullName,
            email: emailOrId,
            createdAt: new Date().toISOString(),
            onboardingComplete: false
          };
          users.push(user);
          writeUsers(users);
          saveUserData(user.id, createBlankUserData(user));
        } else {
          user.name = fullName;
          writeUsers(users);
        }

        writeRawStorage(ACTIVE_USER_KEY, user.id);
        nameInput.value = "";
        emailInput.value = "";
        showDashboardForUser(user);
      });
    }

    if (savedList) {
      savedList.addEventListener("click", (e) => {
        const chip = e.target.closest(".profile-chip");
        if (!chip) return;
        const users = readUsers();
        const user = users.find((u) => u.id === chip.dataset.userId);
        if (!user) return;
        writeRawStorage(ACTIVE_USER_KEY, user.id);
        showDashboardForUser(user);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // First-Login Timetable & Schedule Onboarding Wizard
  // ---------------------------------------------------------------------------
  let currentOnbStep = 1;

  function setOnboardingStep(step) {
    currentOnbStep = step;
    const badge = document.getElementById("onb-step-badge");
    const backBtn = document.getElementById("onb-back-btn");
    const nextBtn = document.getElementById("onb-next-btn");
    const genBtn = document.getElementById("onb-generate-btn");
    const errEl = document.getElementById("onb-error");

    if (errEl) errEl.classList.add("hidden");
    if (badge) badge.textContent = `Step ${step} of 3`;

    document.querySelectorAll("#onboarding-modal .onb-step").forEach((el) => {
      el.classList.toggle("hidden", Number(el.dataset.step) !== step);
    });

    if (backBtn) backBtn.classList.toggle("hidden", step === 1);
    if (nextBtn) nextBtn.classList.toggle("hidden", step === 3);
    if (genBtn) genBtn.classList.toggle("hidden", step !== 3);
  }

  function openOnboardingWizard() {
    const backdrop = document.getElementById("onboarding-backdrop");
    if (!backdrop) return;
    setOnboardingStep(1);
    backdrop.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeOnboardingWizard() {
    const backdrop = document.getElementById("onboarding-backdrop");
    if (!backdrop) return;
    backdrop.classList.add("hidden");
    document.body.style.overflow = "";
  }

  function markUserOnboardingComplete(branch, semester) {
    if (!activeUserId) return;
    const users = readUsers();
    const idx = users.findIndex((u) => u.id === activeUserId);
    if (idx >= 0) {
      users[idx].onboardingComplete = true;
      if (branch) users[idx].branch = branch;
      if (semester) users[idx].semester = semester;
      activeUser = users[idx];
      writeUsers(users);
    }
  }

  function initOnboardingWizard() {
    const skipBtn = document.getElementById("onboarding-skip-btn");
    const backBtn = document.getElementById("onb-back-btn");
    const nextBtn = document.getElementById("onb-next-btn");
    const genBtn = document.getElementById("onb-generate-btn");
    const starterChips = document.getElementById("onb-starter-chips");
    const subjectsInput = document.getElementById("onb-subjects");
    const errEl = document.getElementById("onb-error");

    if (starterChips && subjectsInput) {
      starterChips.addEventListener("click", (e) => {
        const chip = e.target.closest(".starter-chip");
        if (!chip) return;
        const subj = chip.dataset.subj;
        const current = subjectsInput.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

        const exists = current.some((c) => c.toLowerCase() === subj.toLowerCase());
        if (exists) {
          const filtered = current.filter((c) => c.toLowerCase() !== subj.toLowerCase());
          subjectsInput.value = filtered.join(", ");
          chip.classList.remove("selected");
        } else {
          current.push(subj);
          subjectsInput.value = current.join(", ");
          chip.classList.add("selected");
        }
      });
    }

    if (skipBtn) {
      skipBtn.addEventListener("click", () => {
        markUserOnboardingComplete();
        closeOnboardingWizard();
      });
    }

    if (backBtn) {
      backBtn.addEventListener("click", () => {
        if (currentOnbStep > 1) setOnboardingStep(currentOnbStep - 1);
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        if (currentOnbStep === 1) {
          const rawSubj = (subjectsInput ? subjectsInput.value : "").trim();
          if (!rawSubj) {
            if (errEl) {
              errEl.textContent = "Add at least one subject (or click a starter chip above).";
              errEl.classList.remove("hidden");
            }
            return;
          }
        }
        if (currentOnbStep < 3) setOnboardingStep(currentOnbStep + 1);
      });
    }

    if (genBtn) {
      genBtn.addEventListener("click", () => {
        if (!activeUserId) return;

        const branch = (document.getElementById("onb-branch")?.value || "B.Tech CSE").trim();
        const semester = (document.getElementById("onb-semester")?.value || "Semester 1").trim();

        const checkedDays = Array.from(
          document.querySelectorAll('#onb-college-days input[type="checkbox"]:checked')
        ).map((el) => el.value);
        const collegeDays = checkedDays.length ? checkedDays : ["mon", "tue", "wed", "thu", "fri"];

        const startStr = document.getElementById("onb-college-start")?.value || "09:00";
        const endStr = document.getElementById("onb-college-end")?.value || "16:00";
        const studySlot = document.getElementById("onb-study-slot")?.value || "18:00–20:00";
        const focusMode =
          document.querySelector('input[name="onb-focus"]:checked')?.value || "Regular Classes";
        const examTitle = (document.getElementById("onb-exam-title")?.value || "").trim();
        const examDate = document.getElementById("onb-exam-date")?.value || "";

        const newSubjects = [];
        const newTopics = [];
        const newSchedule = [];
        const newDeadlines = [];

        collegeDays.forEach((dayKey) => {
          newSchedule.push({
            id: slugifyId("sched", `college_${dayKey}`),
            dayKey,
            category: "lecture",
            time: `${startStr}–${endStr}`,
            title: "College Time",
            subjectId: null,
            meta: "College Hours"
          });

          if (studySlot) {
            newSchedule.push({
              id: slugifyId("sched", `study_${dayKey}`),
              dayKey,
              category: "study",
              time: studySlot,
              title: "Self-Study Window",
              subjectId: null,
              meta: `${focusMode} • Daily Slot`
            });
          }
        });

        if (examTitle && examDate) {
          newDeadlines.push({
            id: slugifyId("dl", examTitle),
            title: examTitle,
            subjectId: null,
            dueDate: examDate,
            time: "09:30 AM",
            type: "Exam",
            weight: focusMode
          });
        }

        currentUserData.subjects = newSubjects;
        currentUserData.topics = newTopics;
        currentUserData.schedule_items = newSchedule;
        currentUserData.deadlines = newDeadlines;
        currentUserData.preferences.program = `${branch} • ${semester}`;
        currentUserData.preferences.collegeHours = { start: startStr, end: endStr };
        currentUserData.preferences.graphFilters = [];
        currentUserData.preferences.autoPlannedBlocks = [];

        customEntries = {
          subjects: currentUserData.subjects,
          topics: currentUserData.topics,
          deadlines: currentUserData.deadlines,
          scheduleItems: currentUserData.schedule_items
        };
        autoPlannedBlocks = [];

        saveUserData(activeUserId, currentUserData);
        markUserOnboardingComplete(branch, semester);
        closeOnboardingWizard();
        refreshAllViews();
        showToast("✓ Schedule created and saved locally to your device.");
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Saved Locally Popover, Export/Import Backup & Logout
  // ---------------------------------------------------------------------------
  async function restoreBackupFromFile(file, { autoLogin = false } = {}) {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const importedData = parsed && typeof parsed === "object" ? parsed.data || parsed : null;
    if (!importedData || typeof importedData !== "object") {
      throw new Error("Invalid backup file");
    }

    const hasRecognizedKeys =
      "deadlines" in importedData ||
      "schedule_items" in importedData ||
      "subjects" in importedData ||
      "topics" in importedData ||
      "preferences" in importedData;
    if (!hasRecognizedKeys) {
      throw new Error("Unrecognized StudyOS backup format");
    }

    let targetUser = activeUser;
    if (autoLogin || !targetUser) {
      const importedUser = parsed.user && typeof parsed.user === "object" ? parsed.user : {};
      const email = String(importedUser.email || `imported_${Date.now()}@local`).trim();
      const name = String(importedUser.name || importedData.preferences?.name || "Restored Student").trim();
      const userId = String(importedUser.id || deriveUserId(email));

      const users = readUsers();
      const existingIdx = users.findIndex((u) => u.id === userId);
      const profile = {
        id: userId,
        name,
        email,
        createdAt: importedUser.createdAt || new Date().toISOString(),
        onboardingComplete: true
      };
      if (existingIdx >= 0) {
        users[existingIdx] = { ...users[existingIdx], ...profile, onboardingComplete: true };
      } else {
        users.push(profile);
      }
      writeUsers(users);
      targetUser = profile;
      activeUserId = userId;
      activeUser = profile;
      writeRawStorage(ACTIVE_USER_KEY, userId);
    }

    const base = createBlankUserData(targetUser);
    currentUserData = {
      deadlines: Array.isArray(importedData.deadlines) ? importedData.deadlines : [],
      schedule_items: Array.isArray(importedData.schedule_items) ? importedData.schedule_items : [],
      subjects: Array.isArray(importedData.subjects) ? importedData.subjects : [],
      topics: Array.isArray(importedData.topics) ? importedData.topics : [],
      syncedIds: Array.isArray(importedData.syncedIds) ? importedData.syncedIds : [],
      telegramLinkCode:
        typeof importedData.telegramLinkCode === "string" ? importedData.telegramLinkCode : "",
      telegramConnected: importedData.telegramConnected === true,
      preferences: { ...base.preferences, ...(importedData.preferences || {}) }
    };

    saveUserData(targetUser.id, currentUserData);
    if (autoLogin) {
      showDashboardForUser(targetUser);
      showToast(`✓ Restored ${targetUser.name}'s backup locally.`);
    } else {
      loadActiveProfileIntoMemory(targetUser);
      refreshAllViews();
      showToast("✓ Backup restored to your local profile.");
    }
  }

  function initPrivacyAndProfileControls() {
    const savedBtn = document.getElementById("saved-locally-btn");
    const popover = document.getElementById("privacy-popover");
    const exportBtn = document.getElementById("export-backup-btn");
    const importBtn = document.getElementById("import-backup-btn");
    const importInput = document.getElementById("import-backup-input");
    const loginImportBtn = document.getElementById("login-import-btn");
    const loginImportInput = document.getElementById("login-import-input");
    const logoutBtn = document.getElementById("logout-btn");

    if (savedBtn && popover) {
      savedBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const userMenuDropdown = document.getElementById("user-menu-dropdown");
        if (userMenuDropdown) userMenuDropdown.classList.add("hidden");
        const isOpen = !popover.classList.contains("hidden");
        popover.classList.toggle("hidden", isOpen);
        savedBtn.setAttribute("aria-expanded", String(!isOpen));
      });

      document.addEventListener("click", (e) => {
        if (!popover.classList.contains("hidden") && !popover.contains(e.target) && e.target !== savedBtn) {
          popover.classList.add("hidden");
          savedBtn.setAttribute("aria-expanded", "false");
        }
      });
    }

    const userMenuBtn = document.getElementById("user-menu-btn");
    const userMenuDropdown = document.getElementById("user-menu-dropdown");
    if (userMenuBtn && userMenuDropdown) {
      userMenuBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (popover) {
          popover.classList.add("hidden");
          if (savedBtn) savedBtn.setAttribute("aria-expanded", "false");
        }
        const isOpen = !userMenuDropdown.classList.contains("hidden");
        userMenuDropdown.classList.toggle("hidden", isOpen);
        userMenuBtn.setAttribute("aria-expanded", String(!isOpen));
      });

      document.addEventListener("click", (e) => {
        if (!userMenuDropdown.classList.contains("hidden") && !userMenuDropdown.contains(e.target) && !userMenuBtn.contains(e.target)) {
          userMenuDropdown.classList.add("hidden");
          userMenuBtn.setAttribute("aria-expanded", "false");
        }
      });

      const autoFixBtn = document.getElementById("auto-fix-cats-btn");
      if (autoFixBtn) {
        autoFixBtn.addEventListener("click", async () => {
          userMenuDropdown.classList.add("hidden");
          userMenuBtn.setAttribute("aria-expanded", "false");
          if (!activeUserId) return;
          const items = currentUserData.schedule_items || [];
          const knownSubjs = (currentUserData.subjects || []).map((s) => String(s.name || s.shortName || "").trim()).filter(Boolean);
          const knownLow = new Set(knownSubjs.map((s) => s.toLowerCase()));
          let fixedCount = 0;

          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const t = String(it.title || "").trim();
            const tLow = t.toLowerCase();
            if (!t || /\bcollege\s*(time|hours)\b/i.test(t) || knownLow.has(tLow)) continue;
            const curBadge = String(it.badgeLabel || it.badge_label || "").toUpperCase();
            const isLegacyClass = (it.category === "lecture" || !it.category || curBadge === "CLASS");
            if (!isLegacyClass) continue;

            const learned = (currentUserData.learnedCategories && currentUserData.learnedCategories[tLow]) || null;
            let nextCat = learned;
            if (!nextCat) {
              try {
                const res = await fetch("/api/classify-item", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    title: t,
                    known_subjects: knownSubjs,
                    learned_examples: currentUserData.learnedCategories || {}
                  })
                });
                if (res.ok) {
                  const data = await res.json();
                  if (data && data.category) nextCat = data.category;
                }
              } catch {
                // ignore transient network error
              }
            }
            if (nextCat && nextCat !== "CLASS") {
              const catMap = { EXAM: "exam", STUDY: "study", DUE: "deadline", CLUB: "extracurricular", PERSONAL: "extracurricular" };
              items[i] = { ...it, badgeLabel: nextCat, category: catMap[nextCat] || "extracurricular" };
              fixedCount += 1;
            }
          }

          if (fixedCount > 0) {
            customEntries.scheduleItems = items;
            saveUserData(activeUserId, currentUserData);
            refreshAllViews();
            checkAndPromptConflicts();
            showToast(`✓ Auto-fixed ${fixedCount} item categor${fixedCount === 1 ? "y" : "ies"}.`);
          } else {
            showToast("All categories look accurate.");
          }
        });
      }
    }

    if (exportBtn) {
      exportBtn.addEventListener("click", () => {
        if (!activeUser) return;
        const payload = {
          exportedAt: new Date().toISOString(),
          user: activeUser,
          data: currentUserData
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `studyos-backup-${activeUser.id}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        if (popover) popover.classList.add("hidden");
        showToast("✓ Backup exported (.json).");
      });
    }

    if (importBtn && importInput) {
      importBtn.addEventListener("click", () => importInput.click());
      importInput.addEventListener("change", async () => {
        const file = importInput.files && importInput.files[0];
        if (!file || !activeUserId) return;
        try {
          await restoreBackupFromFile(file, { autoLogin: false });
          if (popover) popover.classList.add("hidden");
        } catch {
          showToast("⚠️ Could not import backup JSON file.");
        } finally {
          importInput.value = "";
        }
      });
    }

    if (loginImportBtn && loginImportInput) {
      loginImportBtn.addEventListener("click", () => loginImportInput.click());
      loginImportInput.addEventListener("change", async () => {
        const file = loginImportInput.files && loginImportInput.files[0];
        if (!file) return;
        try {
          await restoreBackupFromFile(file, { autoLogin: true });
        } catch {
          showToast("⚠️ Invalid StudyOS backup JSON file.");
        } finally {
          loginImportInput.value = "";
        }
      });
    }

    if (logoutBtn) {
      logoutBtn.addEventListener("click", () => {
        removeRawStorage(ACTIVE_USER_KEY);
        activeUserId = "";
        activeUser = null;
        showLoginScreen();
      });
    }

    function exportTimetableToIcs() {
      if (!activeUser) return;
      const dayOffsetMap = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
      const byDayMap = { mon: "MO", tue: "TU", wed: "WE", thu: "TH", fri: "FR", sat: "SA", sun: "SU" };
      const monday = getMondayOfWeek(TODAY, 0);

      const fmtIcsDt = (iso, hhmm) => {
        const cleanDate = iso.replace(/-/g, "");
        const [hh, mm] = (hhmm || "09:00").split(":");
        return `${cleanDate}T${String(hh).padStart(2, "0")}${String(mm).padStart(2, "0")}00`;
      };
      const escIcs = (s) =>
        String(s || "")
          .replace(/\\/g, "\\\\")
          .replace(/;/g, "\\;")
          .replace(/,/g, "\\,")
          .replace(/\n/g, "\\n");

      const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//StudyOS//Timetable//EN",
        "CALSCALE:GREGORIAN",
        "X-WR-TIMEZONE:Asia/Kolkata"
      ];

      const defaultCollege = (currentUserData.preferences && currentUserData.preferences.collegeHours) || {
        start: "09:00",
        end: "16:00"
      };

      (currentUserData.schedule_items || []).forEach((item, idx) => {
        const dKey = (item.dayKey || item.day_key || "mon").toLowerCase();
        const offset = dayOffsetMap[dKey] ?? 0;
        const baseDate = item.dateIso || item.date_iso || formatIsoDate(
          new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset)
        );
        const r = parseTimeRangeToMins(item.time || item.time_label);
        const startStr = r.startMins !== null ? formatMinutes24(r.startMins) : defaultCollege.start;
        const endStr = r.endMins !== null ? formatMinutes24(r.endMins) : defaultCollege.end;

        lines.push("BEGIN:VEVENT");
        lines.push(`UID:${item.id || `sched_${idx}`}@studyos.local`);
        lines.push(`DTSTART;TZID=Asia/Kolkata:${fmtIcsDt(baseDate, startStr)}`);
        lines.push(`DTEND;TZID=Asia/Kolkata:${fmtIcsDt(baseDate, endStr)}`);
        if (!item.dateIso && !item.date_iso && byDayMap[dKey]) {
          lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${byDayMap[dKey]}`);
        }
        lines.push(`SUMMARY:${escIcs(item.title || "Class")}`);
        if (item.meta) lines.push(`DESCRIPTION:${escIcs(item.meta)}`);
        lines.push("END:VEVENT");
      });

      (currentUserData.deadlines || []).forEach((dl, idx) => {
        const norm = normalizeDeadline(dl);
        if (!norm.dueDate) return;
        const startStr =
          norm.hasExplicitTime && norm.startTime
            ? norm.startTime
            : norm.itemType === "event"
              ? defaultCollege.start
              : "23:00";
        const endStr =
          norm.hasExplicitTime && norm.endTime
            ? norm.endTime
            : norm.itemType === "event"
              ? defaultCollege.end
              : "23:59";

        lines.push("BEGIN:VEVENT");
        lines.push(`UID:${norm.id || `dl_${idx}`}@studyos.local`);
        lines.push(`DTSTART;TZID=Asia/Kolkata:${fmtIcsDt(norm.dueDate, startStr)}`);
        lines.push(`DTEND;TZID=Asia/Kolkata:${fmtIcsDt(norm.dueDate, endStr)}`);
        lines.push(`SUMMARY:${escIcs(norm.title || "Deadline")}`);
        lines.push(`DESCRIPTION:${escIcs(`${norm.itemType === "event" ? "Event" : "Task"} • ${norm.weight || ""}`)}`);
        lines.push("END:VEVENT");
      });

      lines.push("END:VCALENDAR");
      const icsBlob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/calendar;charset=utf-8" });
      const url = URL.createObjectURL(icsBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `studyos-timetable-${activeUser.id}.ics`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (popover) popover.classList.add("hidden");
      showToast("✓ Exported calendar (.ics).");
    }

    const exportIcsBtn = document.getElementById("export-ics-btn");
    const plannerExportIcsBtn = document.getElementById("planner-export-ics-btn");
    if (exportIcsBtn) exportIcsBtn.addEventListener("click", exportTimetableToIcs);
    if (plannerExportIcsBtn) plannerExportIcsBtn.addEventListener("click", exportTimetableToIcs);
  }

  // ---------------------------------------------------------------------------
  // Full Edit & Split Modal for Any Calendar Card (Schedule, Event, or Task)
  // ---------------------------------------------------------------------------
  function initBlockModal() {
    const weeklyGrid = document.getElementById("weekly-grid");
    const backdrop = document.getElementById("block-modal-backdrop");
    const closeBtn = document.getElementById("block-modal-close");
    const editCancelBtn = document.getElementById("edit-block-cancel");
    const splitCancelBtn = document.getElementById("split-block-cancel");
    const deleteBtn = document.getElementById("delete-block-btn");
    const deleteAllBtn = document.getElementById("delete-block-all-btn");
    const errorEl = document.getElementById("block-modal-error");
    const metaEl = document.getElementById("block-modal-meta");
    const titleEl = document.getElementById("block-modal-title");

    const editForm = document.getElementById("form-edit-block");
    const splitForm = document.getElementById("form-split-block");
    const editTitleInput = document.getElementById("edit-block-title");
    const editCatSelect = document.getElementById("edit-block-category");
    const editVenueInput = document.getElementById("edit-block-venue");
    const editNotesInput = document.getElementById("edit-block-notes");
    const editPersonalMetaWrap = document.getElementById("edit-personal-meta-wrap");
    const editDateInput = document.getElementById("edit-block-date");
    const editItemTypeWrap = document.getElementById("edit-block-item-type-wrap");
    const editItemTypeSelect = document.getElementById("edit-block-item-type");
    const editStartInput = document.getElementById("edit-block-start");
    const editEndInput = document.getElementById("edit-block-end");
    const editAttWrap = document.getElementById("edit-attendance-wrap");
    const dupDaySelect = document.getElementById("duplicate-block-day");
    const dupDayBtn = document.getElementById("duplicate-block-btn");

    function applyEditModalCategoryVisibility(catValue) {
      const cat = String(catValue || "CLASS").toUpperCase();
      const isClass = cat === "CLASS";
      const isStudyOrExam = cat === "STUDY" || cat === "EXAM";
      const isPersonalOrClub = cat === "CLUB" || cat === "PERSONAL";
      const fcBtn = document.getElementById("open-block-flowchart-btn");
      const confWrap = document.getElementById("edit-confidence-wrap");

      if (splitTabBtn) splitTabBtn.classList.toggle("hidden", selectedKind !== "schedule" || !isClass);
      if (editAttWrap) editAttWrap.classList.toggle("hidden", selectedKind !== "schedule" || !isClass);
      if (confWrap) confWrap.classList.toggle("hidden", !isClass && !isStudyOrExam);
      if (fcBtn) fcBtn.classList.toggle("hidden", !isStudyOrExam);
      if (editPersonalMetaWrap) editPersonalMetaWrap.classList.toggle("hidden", !isPersonalOrClub);
    }

    if (editCatSelect) {
      editCatSelect.addEventListener("change", () => {
        applyEditModalCategoryVisibility(editCatSelect.value);
      });
    }

    const splitList = document.getElementById("split-periods-list");
    const addPeriodBtn = document.getElementById("add-split-period-btn");
    const tabBtns = Array.from(document.querySelectorAll("[data-block-tab]"));
    const splitTabBtn = document.querySelector('[data-block-tab="split"]');

    if (!weeklyGrid || !backdrop || !editForm || !splitForm) return;

    let selectedKind = "schedule"; // "schedule" | "deadline"
    let selectedBlockId = null;
    let selectedDayIso = null;
    let selectedDayKey = null;

    function parseTimeRange(rangeStr) {
      const parts = String(rangeStr || "")
        .replace(/\s+/g, "")
        .split(/[–-]/);
      const start = /^\d{2}:\d{2}$/.test(parts[0] || "") ? parts[0] : "09:00";
      const end = /^\d{2}:\d{2}$/.test(parts[1] || "") ? parts[1] : "10:00";
      return { start, end };
    }

    function setBlockTab(tabName) {
      tabBtns.forEach((btn) => {
        const isActive = btn.dataset.blockTab === tabName;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-selected", String(isActive));
      });
      editForm.classList.toggle("hidden", tabName !== "edit");
      splitForm.classList.toggle("hidden", tabName !== "split");
      if (errorEl) errorEl.classList.add("hidden");
    }

    function appendPeriodRow(start = "09:00", end = "10:00", title = "") {
      if (!splitList) return;
      const row = document.createElement("div");
      row.className = "split-period-row";
      row.innerHTML = `
        <input type="time" class="frost-input split-start" value="${escapeHtml(start)}" required />
        <input type="time" class="frost-input split-end" value="${escapeHtml(end)}" required />
        <input type="text" class="frost-input split-title" placeholder="Subject / Lecture" value="${escapeHtml(title)}" maxlength="60" required />
        <button type="button" class="split-remove-btn" aria-label="Remove period">×</button>
      `;
      const removeBtn = row.querySelector(".split-remove-btn");
      if (removeBtn) {
        removeBtn.addEventListener("click", () => {
          if (splitList.children.length > 1) row.remove();
        });
      }
      splitList.appendChild(row);
    }

    function closeBlockModal() {
      backdrop.classList.add("hidden");
      selectedBlockId = null;
      selectedDayIso = null;
      selectedDayKey = null;
    }

    function openDeadlineModal(dlId, dayIso, dayKey) {
      const raw = currentUserData.deadlines.find((d) => d.id === dlId);
      if (!raw) return;
      const norm = normalizeDeadline(raw);

      selectedKind = "deadline";
      selectedBlockId = dlId;
      selectedDayIso = dayIso || norm.dueDate;
      selectedDayKey = dayKey || "mon";

      if (splitTabBtn) splitTabBtn.classList.add("hidden");
      if (editItemTypeWrap) editItemTypeWrap.classList.remove("hidden");
      if (editAttWrap) editAttWrap.classList.add("hidden");
      if (deleteAllBtn) deleteAllBtn.classList.add("hidden");
      if (deleteBtn) deleteBtn.textContent = "Delete";

      const fcBtn = document.getElementById("open-block-flowchart-btn");
      const confWrap = document.getElementById("edit-confidence-wrap");
      const showFc = norm.itemType === "event" || norm.type === "STUDY" || norm.type === "Exam";
      if (fcBtn) fcBtn.classList.toggle("hidden", !showFc);
      if (confWrap) confWrap.classList.toggle("hidden", norm.type !== "STUDY");

      if (metaEl) metaEl.textContent = `${norm.itemType === "event" ? "EVENT" : "TASK"} • ${norm.dueDate}`;
      if (titleEl) titleEl.textContent = norm.title || "Edit Item";
      if (editTitleInput) editTitleInput.value = norm.title || "";
      if (editDateInput) editDateInput.value = norm.dueDate || "";
      if (editItemTypeSelect) editItemTypeSelect.value = norm.itemType;
      if (editCatSelect) {
        editCatSelect.value =
          norm.badgeLabel || (norm.itemType === "event" ? "EXAM" : "DUE");
      }
      if (editStartInput) editStartInput.value = norm.startTime || "";
      if (editEndInput) editEndInput.value = norm.endTime || "";
      if (dupDaySelect) dupDaySelect.value = selectedDayKey;

      setBlockTab("edit");
      backdrop.classList.remove("hidden");
    }

    function openBlockModal(schedId, dayIso, dayKey) {
      const block = currentUserData.schedule_items.find((item) => item.id === schedId);
      if (!block) return;

      selectedKind = "schedule";
      selectedBlockId = schedId;
      selectedDayIso = dayIso;
      selectedDayKey = dayKey || block.dayKey || block.day_key;

      const isRecurring = !(block.dateIso || block.date_iso);
      const isClassBlock =
        block.category === "lecture" &&
        String(block.title || "").trim().toLowerCase() !== "college time";

      if (splitTabBtn) splitTabBtn.classList.remove("hidden");
      if (editItemTypeWrap) editItemTypeWrap.classList.add("hidden");
      if (editAttWrap) editAttWrap.classList.toggle("hidden", !isClassBlock);
      if (deleteAllBtn) deleteAllBtn.classList.toggle("hidden", !isRecurring);
      if (deleteBtn) deleteBtn.textContent = isRecurring ? "Delete (This Day)" : "Delete";

      const isStudyOrClass =
        block.category === "study" ||
        isClassBlock;
      const fcBtn = document.getElementById("open-block-flowchart-btn");
      const confWrap = document.getElementById("edit-confidence-wrap");
      const confTopicInput = document.getElementById("block-confidence-topic-input");
      if (fcBtn) fcBtn.classList.toggle("hidden", !isStudyOrClass);
      if (confWrap) confWrap.classList.toggle("hidden", !isStudyOrClass);
      if (confTopicInput) {
        confTopicInput.classList.add("hidden");
        confTopicInput.value = "";
      }
      document.querySelectorAll("#block-confidence-meter .conf-dot-btn").forEach((b) => b.classList.remove("active"));

      if (isClassBlock) {
        const attMap = (currentUserData.preferences && currentUserData.preferences.attendance) || {};
        const attKey = `${String(block.title || "").trim().toLowerCase()}::${dayIso}`;
        const curAtt = attMap[attKey] || "";
        document.querySelectorAll('input[name="edit-attendance"]').forEach((r) => {
          r.checked = r.value === curAtt;
        });
      }

      const { start, end } = parseTimeRange(block.time || block.time_label);
      if (metaEl) metaEl.textContent = `${String(selectedDayKey || "").toUpperCase()} • ${dayIso || ""}`;
      if (titleEl) titleEl.textContent = block.title || "Edit Schedule Block";
      if (editTitleInput) editTitleInput.value = block.title || "";
      if (editDateInput) editDateInput.value = dayIso || "";
      if (editStartInput) editStartInput.value = start;
      if (editEndInput) editEndInput.value = end;
      if (dupDaySelect) dupDaySelect.value = selectedDayKey || "mon";
      if (editCatSelect) {
        const defaultCat =
          block.badge_label ||
          block.badgeLabel ||
          (block.category === "study"
            ? "STUDY"
            : block.category === "exam"
              ? "EXAM"
              : block.category === "extracurricular"
                ? "CLUB"
                : "CLASS");
        editCatSelect.value = defaultCat === "EVENT" ? "CLUB" : defaultCat;
        applyEditModalCategoryVisibility(editCatSelect.value);
      }
      if (editVenueInput) editVenueInput.value = block.venue || "";
      if (editNotesInput) editNotesInput.value = block.notes || "";

      if (splitList) {
        splitList.innerHTML = "";
        const [sh, sm] = start.split(":").map(Number);
        const startMins = sh * 60 + sm;
        const [eh, em] = end.split(":").map(Number);
        const endMins = Math.max(startMins + 60, eh * 60 + em);

        for (let i = 0; i < 2; i++) {
          const pStart = startMins + i * 60;
          const pEnd = Math.min(endMins, pStart + 60);
          if (pStart < pEnd) {
            appendPeriodRow(formatMinutes24(pStart), formatMinutes24(pEnd), "");
          }
        }
        if (splitList.children.length === 0) {
          appendPeriodRow(start, end, "");
        }
      }

      setBlockTab("edit");
      backdrop.classList.remove("hidden");
    }

    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => setBlockTab(btn.dataset.blockTab));
    });

    if (addPeriodBtn) {
      addPeriodBtn.addEventListener("click", () => {
        const rows = splitList ? splitList.querySelectorAll(".split-period-row") : [];
        let nextStart = "11:00";
        let nextEnd = "12:00";
        if (rows.length > 0) {
          const lastEnd = rows[rows.length - 1].querySelector(".split-end")?.value || "10:00";
          const [lh, lm] = lastEnd.split(":").map(Number);
          const mins = lh * 60 + lm;
          nextStart = formatMinutes24(mins);
          nextEnd = formatMinutes24(mins + 60);
        }
        appendPeriodRow(nextStart, nextEnd, "");
      });
    }

    weeklyGrid.addEventListener("click", (e) => {
      if (
        e.target.closest(".deadline-check") ||
        e.target.closest(".sched-title-row") ||
        e.target.closest(".deadline-delete-btn") ||
        e.target.closest(".day-add-btn") ||
        e.target.closest(".day-holiday-btn") ||
        e.target.closest(".open-conflict-btn")
      ) {
        return;
      }
      const card = e.target.closest(".ta-event-card.is-clickable, .schedule-card.is-clickable");
      if (!card) return;
      if (card.dataset.dlId) {
        openDeadlineModal(card.dataset.dlId, card.dataset.dayIso, card.dataset.dayKey);
      } else if (card.dataset.schedId) {
        openBlockModal(card.dataset.schedId, card.dataset.dayIso, card.dataset.dayKey);
      }
    });

    weeklyGrid.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const card = e.target.closest(".ta-event-card.is-clickable, .schedule-card.is-clickable");
      if (!card) return;
      e.preventDefault();
      if (card.dataset.dlId) {
        openDeadlineModal(card.dataset.dlId, card.dataset.dayIso, card.dataset.dayKey);
      } else if (card.dataset.schedId) {
        openBlockModal(card.dataset.schedId, card.dataset.dayIso, card.dataset.dayKey);
      }
    });

    openCardEditHelper = (item, dateIso, dayKey) => {
      if (!item) return;
      if (item.isEvent || item.isDeadline) {
        openDeadlineModal(item.id, dateIso, dayKey);
      } else if (item.id) {
        openBlockModal(item.id, dateIso, dayKey);
      }
    };

    const openFcBtn = document.getElementById("open-block-flowchart-btn");
    if (openFcBtn) {
      openFcBtn.addEventListener("click", () => {
        const curTitle = (editTitleInput?.value || "Topic").trim();
        const cleanTopic = curTitle.replace(/^(Revise:|Fix Gap:|Self-Study:|Prep:)\s*/i, "").trim();
        const matchedTopic = activeTopics.find(
          (t) => t.name.toLowerCase() === cleanTopic.toLowerCase()
        );
        const subjObj = matchedTopic ? subjectById.get(matchedTopic.subjectId) : null;
        const bId = selectedBlockId;
        closeBlockModal();
        if (openFlowchartHelper) {
          openFlowchartHelper({
            blockId: bId,
            subject: subjObj ? subjObj.name : "General",
            topic: matchedTopic ? matchedTopic.name : cleanTopic,
            mastery: matchedTopic ? matchedTopic.score : 50,
            gap_reason: matchedTopic ? matchedTopic.summary : "",
            prerequisites: matchedTopic ? matchedTopic.prerequisites : [],
            focus_type: "learn"
          });
        }
      });
    }

    const confMeter = document.getElementById("block-confidence-meter");
    const confTopicInput = document.getElementById("block-confidence-topic-input");
    let pendingConfLevel = null;

    function applyConfidenceToTopic(subjectName, topicName, level) {
      if (!activeUserId || !topicName) return;
      const confMap = { 1: 20, 2: 35, 3: 55, 4: 75, 5: 90 };
      const mappedScore = confMap[level] ?? 50;

      let subj = currentUserData.subjects.find(
        (s) =>
          s.name.toLowerCase() === subjectName.toLowerCase() ||
          s.shortName?.toLowerCase() === subjectName.toLowerCase()
      );
      if (!subj) {
        const subjId = slugifyId("subj", subjectName);
        subj = {
          id: subjId,
          code: subjectName.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase() || "SUBJ",
          name: subjectName,
          shortName: subjectName.slice(0, 16),
          credits: 3,
          color: "#38BDF8"
        };
        currentUserData.subjects.push(subj);
        activeGraphGroups.add(subjId);
      }

      const tIdx = currentUserData.topics.findIndex(
        (t) => t.name.toLowerCase() === topicName.toLowerCase()
      );
      if (tIdx >= 0) {
        const prevScore = Number(currentUserData.topics[tIdx].score ?? 50);
        currentUserData.topics[tIdx] = {
          ...currentUserData.topics[tIdx],
          score: Math.round((prevScore + mappedScore) / 2),
          summary: level <= 2 ? "Logged low confidence in class" : currentUserData.topics[tIdx].summary
        };
      } else {
        currentUserData.topics.push({
          id: slugifyId("topic", topicName),
          subjectId: subj.id,
          name: topicName,
          score: mappedScore,
          prerequisites: [],
          estHours: 2.0,
          summary: level <= 2 ? "Logged low confidence in class" : "Confidence logged from calendar"
        });
      }

      customEntries.subjects = currentUserData.subjects;
      customEntries.topics = currentUserData.topics;
      saveUserData(activeUserId, currentUserData);
      refreshAllViews();
      showToast(`✓ Logged confidence (${level}/5) for ${topicName}.`);
    }

    if (confMeter) {
      confMeter.addEventListener("click", (e) => {
        const btn = e.target.closest(".conf-dot-btn");
        if (!btn) return;
        const level = Number(btn.dataset.conf || 3);
        pendingConfLevel = level;
        confMeter.querySelectorAll(".conf-dot-btn").forEach((b) => b.classList.toggle("active", b === btn));

        const rawTitle = (editTitleInput?.value || "").trim();
        const cleaned = rawTitle.replace(/^(Revise:|Fix Gap:|Self-Study:|Prep:)\s*/i, "").trim();
        const existingTopic = activeTopics.find((t) => t.name.toLowerCase() === cleaned.toLowerCase());

        if ((level <= 2) && !existingTopic && confTopicInput) {
          confTopicInput.classList.remove("hidden");
          confTopicInput.focus();
        } else {
          if (confTopicInput) confTopicInput.classList.add("hidden");
          applyConfidenceToTopic(cleaned || "General", existingTopic ? existingTopic.name : cleaned, level);
        }
      });
    }

    if (confTopicInput) {
      confTopicInput.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const specificTopic = confTopicInput.value.trim();
        if (!specificTopic || !pendingConfLevel) return;
        const subjectName = (editTitleInput?.value || "General").trim();
        applyConfidenceToTopic(subjectName, specificTopic, pendingConfLevel);
        confTopicInput.value = "";
        confTopicInput.classList.add("hidden");
      });
    }

    [closeBtn, editCancelBtn, splitCancelBtn].forEach((btn) => {
      if (btn) btn.addEventListener("click", closeBlockModal);
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeBlockModal();
    });

    if (deleteBtn) {
      deleteBtn.addEventListener("click", () => {
        if (!selectedBlockId || !activeUserId) return;
        if (selectedKind === "deadline") {
          currentUserData.deadlines = currentUserData.deadlines.filter((d) => d.id !== selectedBlockId);
          completedDeadlineIds.delete(selectedBlockId);
          customEntries.deadlines = currentUserData.deadlines;
        } else {
          const idx = currentUserData.schedule_items.findIndex((i) => i.id === selectedBlockId);
          if (idx >= 0) {
            const target = currentUserData.schedule_items[idx];
            if (!target.dateIso && !target.date_iso && selectedDayIso) {
              const ex = Array.isArray(target.excludedDates) ? [...target.excludedDates] : [];
              if (!ex.includes(selectedDayIso)) ex.push(selectedDayIso);
              currentUserData.schedule_items[idx] = { ...target, excludedDates: ex };
            } else {
              currentUserData.schedule_items.splice(idx, 1);
            }
          }
          customEntries.scheduleItems = currentUserData.schedule_items;
        }
        saveUserData(activeUserId, currentUserData);
        closeBlockModal();
        refreshAllViews();
        showToast("✓ Item deleted.");
      });
    }

    if (deleteAllBtn) {
      deleteAllBtn.addEventListener("click", () => {
        if (!selectedBlockId || !activeUserId || selectedKind !== "schedule") return;
        currentUserData.schedule_items = currentUserData.schedule_items.filter(
          (item) => item.id !== selectedBlockId
        );
        customEntries.scheduleItems = currentUserData.schedule_items;
        saveUserData(activeUserId, currentUserData);
        closeBlockModal();
        refreshAllViews();
        showToast("✓ Removed from all recurring weeks.");
      });
    }

    if (dupDayBtn) {
      dupDayBtn.addEventListener("click", () => {
        if (!selectedBlockId || !activeUserId) return;
        const targetDayKey = dupDaySelect ? dupDaySelect.value : "mon";
        const dayOffsetMap = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
        const monday = getMondayOfWeek(TODAY, currentWeekOffset);
        const targetIso = formatIsoDate(
          new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + (dayOffsetMap[targetDayKey] ?? 0))
        );

        if (selectedKind === "deadline") {
          const orig = currentUserData.deadlines.find((d) => d.id === selectedBlockId);
          if (!orig) return;
          currentUserData.deadlines.push({
            ...orig,
            id: slugifyId("dl", orig.title),
            dueDate: targetIso,
            due_date: targetIso
          });
          customEntries.deadlines = currentUserData.deadlines;
        } else {
          const orig = currentUserData.schedule_items.find((s) => s.id === selectedBlockId);
          if (!orig) return;
          currentUserData.schedule_items.push({
            ...orig,
            id: slugifyId("sched", `${orig.title}_${targetDayKey}`),
            dayKey: targetDayKey,
            day_key: targetDayKey,
            excludedDates: []
          });
          customEntries.scheduleItems = currentUserData.schedule_items;
        }
        saveUserData(activeUserId, currentUserData);
        closeBlockModal();
        refreshAllViews();
        showToast(`✓ Duplicated to ${targetDayKey.toUpperCase()}.`);
      });
    }

    editForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!selectedBlockId || !activeUserId) return;
      const nextTitle = (editTitleInput?.value || "").trim();
      const nextStart = editStartInput?.value || "";
      const nextEnd = editEndInput?.value || "";
      const nextCat = editCatSelect ? editCatSelect.value : "CLASS";
      const nextDate = editDateInput ? editDateInput.value : selectedDayIso;

      if (!nextTitle) {
        if (errorEl) {
          errorEl.textContent = "Please enter a title.";
          errorEl.classList.remove("hidden");
        }
        return;
      }

      if (selectedKind === "deadline") {
        const nextItemType = editItemTypeSelect ? editItemTypeSelect.value : "task";
        const hasTime = Boolean(nextStart);
        if (nextStart && nextEnd && nextStart >= nextEnd) {
          if (errorEl) {
            errorEl.textContent = "End time must be after start time.";
            errorEl.classList.remove("hidden");
          }
          return;
        }
        const idx = currentUserData.deadlines.findIndex((d) => d.id === selectedBlockId);
        if (idx >= 0) {
          const timeLabel = hasTime
            ? nextEnd
              ? `${nextStart}–${nextEnd}`
              : nextStart
            : nextItemType === "event"
              ? "During College"
              : "11:59 PM";
          currentUserData.deadlines[idx] = {
            ...currentUserData.deadlines[idx],
            title: nextTitle,
            dueDate: nextDate || currentUserData.deadlines[idx].dueDate,
            due_date: nextDate || currentUserData.deadlines[idx].due_date,
            itemType: nextItemType,
            item_type: nextItemType,
            startTime: hasTime ? nextStart : null,
            start_time: hasTime ? nextStart : null,
            endTime: hasTime ? nextEnd || null : null,
            end_time: hasTime ? nextEnd || null : null,
            hasExplicitTime: hasTime,
            has_explicit_time: hasTime,
            time: timeLabel,
            time_label: timeLabel,
            badgeLabel: nextCat
          };
        }
        customEntries.deadlines = currentUserData.deadlines;
        saveUserData(activeUserId, currentUserData);
        closeBlockModal();
        refreshAllViews();
        showToast("✓ Item updated.");
        return;
      }

      if (!nextStart || !nextEnd || nextStart >= nextEnd) {
        if (errorEl) {
          errorEl.textContent = "Enter a valid start and end time.";
          errorEl.classList.remove("hidden");
        }
        return;
      }

      const catToSched = {
        CLASS: "lecture",
        STUDY: "study",
        CLUB: "extracurricular",
        PERSONAL: "extracurricular",
        EXAM: "exam",
        DUE: "deadline"
      };
      const nextVenue = editVenueInput ? editVenueInput.value.trim() : "";
      const nextNotes = editNotesInput ? editNotesInput.value.trim() : "";

      const idx = currentUserData.schedule_items.findIndex((item) => item.id === selectedBlockId);
      let learnedMsg = "";
      if (idx >= 0) {
        const prev = currentUserData.schedule_items[idx];
        const prevBadge = String(prev.badgeLabel || prev.badge_label || (prev.category === "study" ? "STUDY" : prev.category === "extracurricular" ? "CLUB" : "CLASS")).toUpperCase();
        if (prevBadge !== nextCat && !/\bcollege\s*(time|hours)\b/i.test(nextTitle)) {
          if (!currentUserData.learnedCategories || typeof currentUserData.learnedCategories !== "object") {
            currentUserData.learnedCategories = {};
          }
          currentUserData.learnedCategories[nextTitle.toLowerCase().replace(/\s+/g, " ")] = nextCat;
          const labelMap = { CLASS: "Class", EXAM: "Exam", STUDY: "Study", DUE: "Due", CLUB: "Extracurricular", PERSONAL: "Personal" };
          learnedMsg = `Learned: ${nextTitle} → ${labelMap[nextCat] || nextCat}`;
        }
        const checkedAtt = document.querySelector('input[name="edit-attendance"]:checked')?.value;
        if (checkedAtt && selectedDayIso) {
          if (!currentUserData.preferences.attendance) {
            currentUserData.preferences.attendance = {};
          }
          const attKey = `${nextTitle.toLowerCase()}::${selectedDayIso}`;
          currentUserData.preferences.attendance[attKey] = checkedAtt;
        }
        currentUserData.schedule_items[idx] = {
          ...prev,
          title: nextTitle,
          category: catToSched[nextCat] || prev.category,
          badgeLabel: nextCat,
          venue: nextVenue || null,
          notes: nextNotes || null,
          time: `${nextStart}–${nextEnd}`,
          time_label: `${nextStart}–${nextEnd}`
        };
      }
      customEntries.scheduleItems = currentUserData.schedule_items;
      saveUserData(activeUserId, currentUserData);
      closeBlockModal();
      refreshAllViews();
      checkAndPromptConflicts();
      showToast(learnedMsg ? `✓ ${learnedMsg}` : "✓ Schedule block updated.");
    });

    splitForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!selectedBlockId || !activeUserId) return;

      const rows = Array.from(splitList ? splitList.querySelectorAll(".split-period-row") : []);
      const periods = [];
      for (const row of rows) {
        const pStart = row.querySelector(".split-start")?.value || "";
        const pEnd = row.querySelector(".split-end")?.value || "";
        const pTitle = (row.querySelector(".split-title")?.value || "").trim();
        if (!pTitle || !pStart || !pEnd || pStart >= pEnd) {
          if (errorEl) {
            errorEl.textContent = "Every period needs a title and valid start/end times.";
            errorEl.classList.remove("hidden");
          }
          return;
        }
        periods.push({ start: pStart, end: pEnd, title: pTitle });
      }

      const scope =
        document.querySelector('input[name="split-scope"]:checked')?.value || "this-day";
      const targetIdx = currentUserData.schedule_items.findIndex((item) => item.id === selectedBlockId);
      if (targetIdx < 0) return;

      const targetItem = currentUserData.schedule_items[targetIdx];
      const dayKey = selectedDayKey || targetItem.dayKey || targetItem.day_key;

      if (scope === "this-day" && selectedDayIso && !targetItem.dateIso && !targetItem.date_iso) {
        const excluded = Array.isArray(targetItem.excludedDates) ? [...targetItem.excludedDates] : [];
        if (!excluded.includes(selectedDayIso)) excluded.push(selectedDayIso);
        currentUserData.schedule_items[targetIdx] = { ...targetItem, excludedDates: excluded };
      } else {
        currentUserData.schedule_items.splice(targetIdx, 1);
      }

      const created = periods.map((p, i) => ({
        id: `${slugifyId("sched", p.title)}_${i}`,
        dayKey,
        ...(scope === "this-day" && selectedDayIso ? { dateIso: selectedDayIso } : {}),
        category: "lecture",
        time: `${p.start}–${p.end}`,
        title: p.title,
        subjectId: null,
        meta: scope === "this-day" ? "Period (This Day)" : "Period (Weekly)"
      }));

      currentUserData.schedule_items.push(...created);
      customEntries.scheduleItems = currentUserData.schedule_items;
      saveUserData(activeUserId, currentUserData);
      closeBlockModal();
      refreshAllViews();
      showToast(`✓ Split into ${created.length} periods.`);
    });
  }

  // ---------------------------------------------------------------------------
  // Per-User Telegram Pairing Modal & Header Status
  // ---------------------------------------------------------------------------
  function generateTelegramLinkCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let suffix = "";
    for (let i = 0; i < 4; i++) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    return `STUDY-${suffix}`;
  }

  function updateTelegramHeaderButton() {
    const btn = document.getElementById("connect-telegram-btn");
    const label = document.getElementById("connect-telegram-label");
    if (!btn || !label) return;
    const isConnected = Boolean(currentUserData.telegramLinkCode && currentUserData.telegramConnected);
    btn.classList.toggle("is-connected", isConnected);
    label.textContent = isConnected ? "Connected" : "Telegram";
  }

  function initTelegramModal() {
    const triggerBtn = document.getElementById("connect-telegram-btn");
    const backdrop = document.getElementById("telegram-modal-backdrop");
    const closeBtn = document.getElementById("tg-modal-close");
    const statusBadge = document.getElementById("tg-modal-status-badge");
    const connectPanel = document.getElementById("tg-connect-panel");
    const connectedPanel = document.getElementById("tg-connected-panel");
    const deepLinkBtn = document.getElementById("tg-deep-link-btn");
    const cmdEl = document.getElementById("tg-connect-cmd");
    const copyBtn = document.getElementById("tg-copy-cmd-btn");
    const connectedCodeEl = document.getElementById("tg-connected-code");
    const disconnectBtn = document.getElementById("tg-disconnect-btn");
    const doneBtn = document.getElementById("tg-connected-done-btn");

    if (!triggerBtn || !backdrop) return;

    let pollTimer = null;
    let cachedBotUsername = "";

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function closeTelegramModal() {
      stopPolling();
      backdrop.classList.add("hidden");
    }

    async function loadDeepLink(code) {
      if (!deepLinkBtn) return;
      if (!cachedBotUsername) {
        try {
          const res = await fetch("/api/telegram-info");
          if (res.ok) {
            const info = await res.json();
            cachedBotUsername = (info.username || "").trim();
          }
        } catch {
          // Ignore network errors
        }
      }
      if (cachedBotUsername) {
        deepLinkBtn.href = `https://t.me/${encodeURIComponent(cachedBotUsername)}?start=${encodeURIComponent(code)}`;
        deepLinkBtn.classList.remove("is-disabled");
      } else {
        deepLinkBtn.href = "#";
        deepLinkBtn.classList.add("is-disabled");
      }
    }

    function startPairingPoll(code) {
      stopPolling();
      pollTimer = setInterval(async () => {
        if (backdrop.classList.contains("hidden") || !activeUserId) {
          stopPolling();
          return;
        }
        try {
          const res = await fetch(`/api/state?code=${encodeURIComponent(code)}`);
          if (!res.ok) return;
          const data = await res.json();
          if (data.linked === true) {
            currentUserData.telegramConnected = true;
            saveUserData(activeUserId, currentUserData);
            updateTelegramHeaderButton();
            closeTelegramModal();
            showToast("✓ Telegram Connected");
            scheduleContextSync();
            syncFromBackend(true);
          }
        } catch {
          // Ignore transient polling failures
        }
      }, 3000);
    }

    function openTelegramModal() {
      if (!activeUserId) return;
      if (!currentUserData.telegramLinkCode) {
        currentUserData.telegramLinkCode = generateTelegramLinkCode();
        saveUserData(activeUserId, currentUserData);
      }
      const code = currentUserData.telegramLinkCode;
      const isConnected = currentUserData.telegramConnected === true;

      if (statusBadge) {
        statusBadge.textContent = isConnected ? "Connected" : "Telegram Pairing";
      }
      if (connectPanel) connectPanel.classList.toggle("hidden", isConnected);
      if (connectedPanel) connectedPanel.classList.toggle("hidden", !isConnected);

      if (isConnected) {
        if (connectedCodeEl) connectedCodeEl.textContent = code;
      } else {
        if (cmdEl) cmdEl.textContent = `/connect ${code}`;
        loadDeepLink(code);
        startPairingPoll(code);
      }

      backdrop.classList.remove("hidden");
    }

    triggerBtn.addEventListener("click", openTelegramModal);
    if (closeBtn) closeBtn.addEventListener("click", closeTelegramModal);
    if (doneBtn) doneBtn.addEventListener("click", closeTelegramModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeTelegramModal();
    });

    if (copyBtn && cmdEl) {
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(cmdEl.textContent || "");
          copyBtn.textContent = "Copied!";
          setTimeout(() => {
            copyBtn.textContent = "Copy";
          }, 1500);
        } catch {
          showToast("⚠️ Could not copy command.");
        }
      });
    }

    if (disconnectBtn) {
      disconnectBtn.addEventListener("click", async () => {
        if (!activeUserId) return;
        const code = currentUserData.telegramLinkCode;
        if (code) {
          try {
            await fetch("/api/reset", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ code })
            });
          } catch {
            // Best-effort backend unlink
          }
        }
        currentUserData.telegramConnected = false;
        saveUserData(activeUserId, currentUserData);
        updateTelegramHeaderButton();
        closeTelegramModal();
        showToast("Telegram disconnected.");
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Incremental Backend Sync (Only when active profile has linked Telegram)
  // ---------------------------------------------------------------------------
  async function syncFromBackend(force = false) {
    if (
      !activeUserId ||
      !currentUserData.telegramLinkCode ||
      currentUserData.telegramConnected !== true ||
      (document.hidden && !force)
    ) {
      return;
    }
    try {
      const code = currentUserData.telegramLinkCode;
      const res = await fetch(`/api/state?code=${encodeURIComponent(code)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.linked === false) return;

      const seen = new Set(currentUserData.syncedIds || []);
      let changed = false;

      for (const s of Array.isArray(data.subjects) ? data.subjects : []) {
        if (s.id && !seen.has(`subj:${s.id}`)) {
          seen.add(`subj:${s.id}`);
          if (!currentUserData.subjects.some((x) => x.id === s.id)) {
            currentUserData.subjects.push(s);
            activeGraphGroups.add(s.id);
            changed = true;
          }
        }
      }

      for (const t of Array.isArray(data.topics) ? data.topics : []) {
        const key = `topic:${t.id}:${t.score}`;
        if (t.id && !seen.has(key)) {
          seen.add(key);
          const idx = currentUserData.topics.findIndex((x) => x.id === t.id);
          if (idx >= 0) {
            currentUserData.topics[idx] = t;
          } else {
            currentUserData.topics.push(t);
          }
          changed = true;
        }
      }

      for (const dl of Array.isArray(data.deadlines) ? data.deadlines : []) {
        if (!dl.id) continue;
        seen.add(`dl:${dl.id}`);
        const existingIdx = currentUserData.deadlines.findIndex((x) => x.id === dl.id);
        if (dl.cancelled === true) {
          if (existingIdx >= 0) {
            currentUserData.deadlines.splice(existingIdx, 1);
            completedDeadlineIds.delete(dl.id);
            changed = true;
          }
          continue;
        }
        if (existingIdx >= 0) {
          const prev = currentUserData.deadlines[existingIdx];
          const prevDue = prev.dueDate || prev.due_date || "";
          const nextDue = dl.dueDate || dl.due_date || "";
          const prevStart = prev.startTime || prev.start_time || null;
          const nextStart = dl.startTime || dl.start_time || null;
          const prevEnd = prev.endTime || prev.end_time || null;
          const nextEnd = dl.endTime || dl.end_time || null;
          const prevTime = prev.time || prev.time_label || "";
          const nextTime = dl.time || dl.time_label || "";
          const prevHasTime = Boolean(prev.hasExplicitTime ?? prev.has_explicit_time);
          const nextHasTime = Boolean(dl.hasExplicitTime ?? dl.has_explicit_time);
          if (
            prev.title !== dl.title ||
            prevDue !== nextDue ||
            prevStart !== nextStart ||
            prevEnd !== nextEnd ||
            prevTime !== nextTime ||
            prevHasTime !== nextHasTime ||
            Boolean(prev.completed) !== Boolean(dl.completed)
          ) {
            currentUserData.deadlines[existingIdx] = { ...prev, ...dl };
            if (dl.completed) completedDeadlineIds.add(dl.id);
            else completedDeadlineIds.delete(dl.id);
            changed = true;
          }
        } else {
          const dlTitle = String(dl.title || "").trim().toLowerCase();
          const dlDue = dl.dueDate || dl.due_date || "";
          const dupExists = currentUserData.deadlines.some(
            (x) =>
              String(x.title || "").trim().toLowerCase() === dlTitle &&
              (x.dueDate || x.due_date || "") === dlDue
          );
          if (!dupExists) {
            currentUserData.deadlines.push(dl);
            if (dl.completed) completedDeadlineIds.add(dl.id);
            changed = true;
          }
        }
      }

      for (const item of Array.isArray(data.scheduleItems) ? data.scheduleItems : []) {
        if (!item.id) continue;
        seen.add(`sched:${item.id}`);
        const sIdx = currentUserData.schedule_items.findIndex((x) => x.id === item.id);
        if (sIdx >= 0) {
          const prevS = currentUserData.schedule_items[sIdx];
          const prevEx = JSON.stringify(prevS.excludedDates || prevS.excluded_dates || []);
          const nextEx = JSON.stringify(item.excluded_dates || item.excludedDates || []);
          if (
            prevEx !== nextEx ||
            prevS.title !== item.title ||
            (prevS.time || prevS.time_label) !== (item.time_label || item.time)
          ) {
            currentUserData.schedule_items[sIdx] = {
              ...prevS,
              ...item,
              excludedDates: item.excluded_dates || item.excludedDates || []
            };
            changed = true;
          }
        } else {
          currentUserData.schedule_items.push({
            ...item,
            excludedDates: item.excluded_dates || item.excludedDates || []
          });
          changed = true;
        }
      }

      if (Array.isArray(data.attendance)) {
        const prevAtt = JSON.stringify(currentUserData.syncedAttendance || []);
        const nextAtt = JSON.stringify(data.attendance);
        if (prevAtt !== nextAtt) {
          currentUserData.syncedAttendance = data.attendance;
          changed = true;
        }
      }

      if (Array.isArray(data.confidence_logs)) {
        const processed = new Set(currentUserData.processedConfidenceIds || []);
        const confMap = { 1: 20, 2: 35, 3: 55, 4: 75, 5: 90 };
        for (const log of data.confidence_logs) {
          if (!log || !log.id || processed.has(log.id)) continue;
          processed.add(log.id);
          const subjName = String(log.subject || "General").trim();
          const topicName = String(log.topic || "Topic").trim();
          const mappedScore = confMap[Number(log.confidence || 2)] ?? 35;

          let subj = currentUserData.subjects.find(
            (s) => s.name.toLowerCase() === subjName.toLowerCase()
          );
          if (!subj) {
            const subjId = slugifyId("subj", subjName);
            subj = {
              id: subjId,
              code: subjName.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase() || "SUBJ",
              name: subjName,
              shortName: subjName.slice(0, 16),
              credits: 3,
              color: "#38BDF8"
            };
            currentUserData.subjects.push(subj);
            activeGraphGroups.add(subjId);
          }

          const tIdx = currentUserData.topics.findIndex(
            (t) => t.name.toLowerCase() === topicName.toLowerCase()
          );
          if (tIdx >= 0) {
            const prevScore = Number(currentUserData.topics[tIdx].score ?? 50);
            currentUserData.topics[tIdx] = {
              ...currentUserData.topics[tIdx],
              score: Math.round((prevScore + mappedScore) / 2),
              summary: "Logged low confidence via Telegram/Class"
            };
          } else {
            currentUserData.topics.push({
              id: slugifyId("topic", topicName),
              subjectId: subj.id,
              name: topicName,
              score: mappedScore,
              prerequisites: [],
              estHours: 2.0,
              summary: "Logged low confidence via Telegram/Class"
            });
          }
          changed = true;
        }
        currentUserData.processedConfidenceIds = Array.from(processed);
      }

      if (changed) {
        currentUserData.syncedIds = Array.from(seen);
        currentUserData.preferences.graphFilters = Array.from(activeGraphGroups);
        saveUserData(activeUserId, currentUserData, { skipContextSync: true });
        refreshAllViews();
        checkAndPromptConflicts();
      }
    } catch {
      // Offline fallback
    }
  }

  function initResetButton() {
    const resetBtn = document.getElementById("reset-all-btn");
    if (!resetBtn) return;

    resetBtn.addEventListener("click", () => {
      if (!activeUserId || !activeUser) return;
      const confirmed = window.confirm(
        `Reset all local data for ${activeUser.name}? Other saved profiles on this device will not be affected.`
      );
      if (!confirmed) return;

      const oldCode = currentUserData.telegramLinkCode;
      if (oldCode) {
        fetch("/api/reset", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: oldCode })
        }).catch(() => {});
      }

      const preservedSyncedIds = Array.isArray(currentUserData.syncedIds)
        ? currentUserData.syncedIds
        : [];
      const blank = createBlankUserData(activeUser);
      blank.syncedIds = preservedSyncedIds;
      saveUserData(activeUserId, blank);

      const users = readUsers();
      const idx = users.findIndex((u) => u.id === activeUserId);
      if (idx >= 0) {
        users[idx].onboardingComplete = false;
        activeUser = users[idx];
        writeUsers(users);
      }

      loadActiveProfileIntoMemory(activeUser);
      refreshAllViews();
      openOnboardingWizard();
    });
  }

  let openCardEditHelper = null;
  let openConflictModalHelper = null;
  let openFlowchartHelper = null;

  function checkAndPromptConflicts(forceOpen = false) {
    const days = buildEnrichedWeeklyDays(currentWeekOffset);
    const conflicts = detectConflictsForUser(days);
    updateConflictsHeaderPill(conflicts);
    if (conflicts.length > 0 && openConflictModalHelper) {
      if (forceOpen || !document.getElementById("conflict-modal-backdrop")?.classList.contains("hidden")) {
        openConflictModalHelper(conflicts);
      } else {
        openConflictModalHelper(conflicts);
      }
    }
  }

  function initConflictModal() {
    const backdrop = document.getElementById("conflict-modal-backdrop");
    const closeBtn = document.getElementById("conflict-modal-close");
    const stepBadge = document.getElementById("conflict-step-badge");
    const compBox = document.getElementById("conflict-comparison-box");
    const suggWrap = document.getElementById("conflict-suggestions-wrap");
    const suggList = document.getElementById("conflict-suggestions-list");
    const keepBtn = document.getElementById("conflict-keep-btn");
    const autoSuggBtn = document.getElementById("conflict-autosuggest-btn");
    const cancelClassBtn = document.getElementById("conflict-cancel-class-btn");
    const customEditBtn = document.getElementById("conflict-custom-edit-btn");
    const reviewLaterBtn = document.getElementById("conflict-review-later-btn");
    const headerPillBtn = document.getElementById("conflicts-pill-btn");
    const weeklyGrid = document.getElementById("weekly-grid");

    if (!backdrop) return;

    let queue = [];
    let currentIdx = 0;

    function closeConflictModal() {
      backdrop.classList.add("hidden");
    }

    function computeFreeSlotSuggestions(conflict) {
      const days = buildEnrichedWeeklyDays(currentWeekOffset);
      const dayObj = days.find((d) => d.isoDate === conflict.date);
      const targetItem = conflict.b.isEvent || conflict.b.isDeadline ? conflict.b : conflict.a;
      const dur = Math.max(30, Math.min(120, targetItem.effectiveEndMins - targetItem.effectiveStartMins));
      const busy = (dayObj ? dayObj.items : [])
        .filter((it) => {
          if (it.isUntimedCollegeEvent || !it.isTimedSlot || it.id === targetItem.id) return false;
          if (it.isCollegeContainer) {
            return conflict.kind === "college" && !dayObj.isHoliday;
          }
          return true;
        })
        .map((it) => [it.effectiveStartMins, it.effectiveEndMins]);
      if (conflict.kind === "college" && conflict.b && conflict.b.isCollegeContainer) {
        busy.push([conflict.b.effectiveStartMins, conflict.b.effectiveEndMins]);
      }
      busy.sort((x, y) => x[0] - y[0]);

      const slots = [];
      let cursor = 8 * 60;
      const dayEnd = 22 * 60 + 30;
      for (const [bS, bE] of busy) {
        if (bS - cursor >= dur) {
          slots.push({ date: conflict.date, start: formatMinutes24(cursor), end: formatMinutes24(cursor + dur) });
          if (slots.length >= 2) break;
        }
        cursor = Math.max(cursor, bE);
      }
      if (slots.length < 2 && dayEnd - cursor >= dur) {
        slots.push({ date: conflict.date, start: formatMinutes24(cursor), end: formatMinutes24(cursor + dur) });
      }
      // Evening / next-day fallback
      if (slots.length === 0) {
        const dt = parseLocalDate(conflict.date);
        dt.setDate(dt.getDate() + 1);
        slots.push({ date: formatIsoDate(dt), start: "18:30", end: formatMinutes24(18 * 60 + 30 + dur) });
      }
      return { targetItem, slots };
    }

    function renderCurrentConflict() {
      if (currentIdx >= queue.length) {
        closeConflictModal();
        refreshAllViews();
        return;
      }
      const c = queue[currentIdx];
      if (stepBadge) stepBadge.textContent = `Conflict ${currentIdx + 1} of ${queue.length} (${c.kind.toUpperCase()})`;
      if (compBox) {
        compBox.innerHTML = `
          <div class="conflict-item-row">
            <strong>${escapeHtml(c.a.title)}</strong>
            <span class="conflict-item-time">${escapeHtml(c.date)} • ${escapeHtml(c.a.time)}</span>
          </div>
          <div class="conflict-item-row">
            <strong>${escapeHtml(c.b.title)}</strong>
            <span class="conflict-item-time">${escapeHtml(c.date)} • ${escapeHtml(c.b.time)}</span>
          </div>
        `;
      }
      if (suggWrap) suggWrap.classList.add("hidden");
      if (suggList) suggList.innerHTML = "";

      const hasClassOverlap =
        (c.a.category === "lecture" && !c.a.isCollegeContainer) ||
        (c.b.category === "lecture" && !c.b.isCollegeContainer);
      const isCollegeOverlap = c.kind === "college" || Boolean(c.a.isCollegeContainer || c.b.isCollegeContainer);
      if (cancelClassBtn) cancelClassBtn.classList.toggle("hidden", !hasClassOverlap);
      const markHolidayBtn = document.getElementById("conflict-mark-holiday-btn");
      if (markHolidayBtn) markHolidayBtn.classList.toggle("hidden", !isCollegeOverlap);

      backdrop.classList.remove("hidden");
    }

    openConflictModalHelper = (conflicts) => {
      queue = conflicts;
      currentIdx = 0;
      renderCurrentConflict();
    };

    if (headerPillBtn) {
      headerPillBtn.addEventListener("click", () => checkAndPromptConflicts(true));
    }

    if (weeklyGrid) {
      weeklyGrid.addEventListener("click", (e) => {
        const btn = e.target.closest(".open-conflict-btn");
        if (!btn) return;
        e.stopPropagation();
        checkAndPromptConflicts(true);
      });
    }

    if (keepBtn) {
      keepBtn.addEventListener("click", async () => {
        const c = queue[currentIdx];
        if (!c || !activeUserId) return;
        const idsToAck = [c.a.id, c.b.id].filter(Boolean);
        currentUserData.deadlines = currentUserData.deadlines.map((d) =>
          idsToAck.includes(d.id) ? { ...d, conflictAcknowledged: true, conflict_acknowledged: true } : d
        );
        currentUserData.schedule_items = currentUserData.schedule_items.map((s) =>
          idsToAck.includes(s.id) ? { ...s, conflictAcknowledged: true, conflict_acknowledged: true } : s
        );
        customEntries.deadlines = currentUserData.deadlines;
        customEntries.scheduleItems = currentUserData.schedule_items;
        saveUserData(activeUserId, currentUserData);

        if (currentUserData.telegramLinkCode && idsToAck.length) {
          fetch("/api/acknowledge-conflict", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: currentUserData.telegramLinkCode, ids: idsToAck })
          }).catch(() => {});
        }
        currentIdx += 1;
        renderCurrentConflict();
        showToast("✓ Overlap acknowledged.");
      });
    }

    if (autoSuggBtn && suggWrap && suggList) {
      autoSuggBtn.addEventListener("click", () => {
        const c = queue[currentIdx];
        if (!c) return;
        const { targetItem, slots } = computeFreeSlotSuggestions(c);
        suggWrap.classList.remove("hidden");
        suggList.innerHTML = slots
          .map(
            (sl) => `
              <button
                type="button"
                class="ghost-btn conflict-slot-btn"
                data-move-id="${escapeHtml(targetItem.id)}"
                data-move-kind="${targetItem.isEvent || targetItem.isDeadline ? "deadline" : "schedule"}"
                data-move-date="${escapeHtml(sl.date)}"
                data-move-start="${escapeHtml(sl.start)}"
                data-move-end="${escapeHtml(sl.end)}"
              >
                Move "${escapeHtml(targetItem.title)}" to ${escapeHtml(sl.date)} ${escapeHtml(sl.start)}–${escapeHtml(sl.end)}
              </button>
            `
          )
          .join("");
      });

      suggList.addEventListener("click", (e) => {
        const btn = e.target.closest(".conflict-slot-btn");
        if (!btn || !activeUserId) return;
        const id = btn.dataset.moveId;
        const kind = btn.dataset.moveKind;
        const nextDate = btn.dataset.moveDate;
        const nextStart = btn.dataset.moveStart;
        const nextEnd = btn.dataset.moveEnd;
        const timeStr = `${nextStart}–${nextEnd}`;

        if (kind === "deadline") {
          const idx = currentUserData.deadlines.findIndex((d) => d.id === id);
          if (idx >= 0) {
            currentUserData.deadlines[idx] = {
              ...currentUserData.deadlines[idx],
              dueDate: nextDate,
              due_date: nextDate,
              startTime: nextStart,
              start_time: nextStart,
              endTime: nextEnd,
              end_time: nextEnd,
              hasExplicitTime: true,
              has_explicit_time: true,
              time: timeStr,
              time_label: timeStr
            };
            customEntries.deadlines = currentUserData.deadlines;
          }
        } else {
          const idx = currentUserData.schedule_items.findIndex((s) => s.id === id);
          if (idx >= 0) {
            currentUserData.schedule_items[idx] = {
              ...currentUserData.schedule_items[idx],
              time: timeStr,
              time_label: timeStr
            };
            customEntries.scheduleItems = currentUserData.schedule_items;
          }
        }
        saveUserData(activeUserId, currentUserData);
        currentIdx += 1;
        renderCurrentConflict();
        showToast(`✓ Moved to ${nextDate} ${timeStr}.`);
      });
    }

    if (cancelClassBtn) {
      cancelClassBtn.addEventListener("click", () => {
        const c = queue[currentIdx];
        if (!c || !activeUserId) return;
        const classItem = c.a.category === "lecture" ? c.a : c.b;
        const idx = currentUserData.schedule_items.findIndex((s) => s.id === classItem.id);
        if (idx >= 0) {
          const prev = currentUserData.schedule_items[idx];
          const ex = Array.isArray(prev.excludedDates) ? [...prev.excludedDates] : [];
          if (!ex.includes(c.date)) ex.push(c.date);
          currentUserData.schedule_items[idx] = { ...prev, excludedDates: ex };
          customEntries.scheduleItems = currentUserData.schedule_items;
          saveUserData(activeUserId, currentUserData);
        }
        currentIdx += 1;
        renderCurrentConflict();
        showToast(`✓ Cancelled ${classItem.title} on ${c.date} only.`);
      });
    }

    const markHolidayBtn = document.getElementById("conflict-mark-holiday-btn");
    if (markHolidayBtn) {
      markHolidayBtn.addEventListener("click", () => {
        const c = queue[currentIdx];
        if (!c || !activeUserId) return;
        const prefs = currentUserData.preferences || {};
        const holidays = Array.isArray(prefs.holidays) ? [...prefs.holidays] : [];
        if (!holidays.includes(c.date)) holidays.push(c.date);
        currentUserData.preferences = { ...prefs, holidays };
        saveUserData(activeUserId, currentUserData);
        currentIdx += 1;
        renderCurrentConflict();
        showToast(`✓ Marked ${c.date} as Holiday.`);
      });
    }

    if (customEditBtn) {
      customEditBtn.addEventListener("click", () => {
        const c = queue[currentIdx];
        closeConflictModal();
        if (c && openCardEditHelper) {
          const target = c.b.isEvent || c.b.isDeadline ? c.b : c.a;
          openCardEditHelper(target, c.date, c.dayKey);
        }
      });
    }

    [closeBtn, reviewLaterBtn].forEach((b) => {
      if (b) b.addEventListener("click", closeConflictModal);
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeConflictModal();
    });
  }

  // ---------------------------------------------------------------------------
  // Upload Grades & Syllabus Modal (/api/analyze-gaps)
  // ---------------------------------------------------------------------------
  function initGradesAndSyllabusModal() {
    const backdrop = document.getElementById("grades-syllabus-backdrop");
    const closeBtn = document.getElementById("gs-modal-close");
    const cancelBtn = document.getElementById("gs-cancel-btn");
    const form = document.getElementById("form-grades-syllabus");
    const gradesFile = document.getElementById("gs-grades-file");
    const gradesText = document.getElementById("gs-grades-text");
    const syllabusFile = document.getElementById("gs-syllabus-file");
    const syllabusText = document.getElementById("gs-syllabus-text");
    const statusEl = document.getElementById("gs-modal-status");
    const analyzeBtn = document.getElementById("gs-analyze-btn");

    const triggerBtns = [
      document.getElementById("kg-upload-btn"),
      document.getElementById("gap-upload-btn")
    ].filter(Boolean);

    if (!backdrop || !form) return;

    function closeModal() {
      backdrop.classList.add("hidden");
      if (statusEl) statusEl.classList.add("hidden");
    }

    triggerBtns.forEach((btn) => {
      btn.addEventListener("click", () => backdrop.classList.remove("hidden"));
    });
    if (closeBtn) closeBtn.addEventListener("click", closeModal);
    if (cancelBtn) cancelBtn.addEventListener("click", closeModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!activeUserId) return;
      const gFile = gradesFile?.files?.[0] || null;
      const sFile = syllabusFile?.files?.[0] || null;
      const gTxt = (gradesText?.value || "").trim();
      const sTxt = (syllabusText?.value || "").trim();

      if (!gFile && !sFile && !gTxt && !sTxt) {
        if (statusEl) {
          statusEl.textContent = "Upload a file or paste grades/syllabus text first.";
          statusEl.classList.remove("hidden");
        }
        return;
      }

      const orig = analyzeBtn ? analyzeBtn.textContent : "Analyze & Map Gaps";
      if (analyzeBtn) {
        analyzeBtn.disabled = true;
        analyzeBtn.textContent = "Analyzing...";
      }
      if (statusEl) {
        statusEl.textContent = "Analyzing grades, syllabus, and prerequisite chains...";
        statusEl.classList.remove("hidden");
      }

      try {
        const fd = new FormData();
        if (gFile) fd.append("grades_file", gFile);
        if (sFile) fd.append("syllabus_file", sFile);
        if (gTxt) fd.append("grades_text", gTxt);
        if (sTxt) fd.append("syllabus_text", sTxt);
        fd.append("existing_topics_json", JSON.stringify(currentUserData.topics || []));

        const res = await fetch("/api/analyze-gaps", { method: "POST", body: fd });
        if (!res.ok) {
          const err = await res.text();
          throw new Error(`HTTP ${res.status}: ${err.slice(0, 100)}`);
        }
        const data = await res.json();

        const subjIdMap = new Map();
        (data.subjects || []).forEach((s) => {
          const existing = currentUserData.subjects.find(
            (x) =>
              x.name.toLowerCase() === String(s.name || "").toLowerCase() ||
              x.code.toLowerCase() === String(s.code || "").toLowerCase()
          );
          if (existing) {
            subjIdMap.set(s.name.toLowerCase(), existing.id);
          } else {
            const newId = s.id || slugifyId("subj", s.name);
            currentUserData.subjects.push({
              id: newId,
              code: s.code || s.name.slice(0, 4).toUpperCase(),
              name: s.name,
              shortName: s.name.slice(0, 18),
              credits: 3,
              color: "#38BDF8"
            });
            subjIdMap.set(s.name.toLowerCase(), newId);
            activeGraphGroups.add(newId);
          }
        });

        (data.topics || []).forEach((t) => {
          const sKey = String(t.subject || "General").toLowerCase();
          let sId = subjIdMap.get(sKey);
          if (!sId) {
            sId = slugifyId("subj", t.subject || "General");
            currentUserData.subjects.push({
              id: sId,
              code: String(t.subject || "SUBJ").slice(0, 4).toUpperCase(),
              name: t.subject || "General",
              shortName: String(t.subject || "General").slice(0, 18),
              credits: 3,
              color: "#38BDF8"
            });
            subjIdMap.set(sKey, sId);
            activeGraphGroups.add(sId);
          }

          const tNorm = String(t.name || "").trim().toLowerCase();
          const idx = currentUserData.topics.findIndex(
            (x) => String(x.name || "").trim().toLowerCase() === tNorm
          );
          const topicObj = {
            id: idx >= 0 ? currentUserData.topics[idx].id : t.id || slugifyId("topic", t.name),
            subjectId: sId,
            name: t.name,
            score: Math.max(0, Math.min(100, Number(t.mastery ?? 50))),
            prerequisites: Array.isArray(t.prerequisites) ? t.prerequisites : [],
            estHours: Number(t.estimated_hours ?? 2.0),
            summary: t.gap_reason || ""
          };
          if (idx >= 0) currentUserData.topics[idx] = topicObj;
          else currentUserData.topics.push(topicObj);
        });

        if (Array.isArray(data.edges)) {
          const existingEdges = Array.isArray(currentUserData.edges) ? [...currentUserData.edges] : [];
          data.edges.forEach((e) => {
            if (
              e.from_topic &&
              e.to_topic &&
              !existingEdges.some((x) => x.from_topic === e.from_topic && x.to_topic === e.to_topic)
            ) {
              existingEdges.push(e);
            }
          });
          currentUserData.edges = existingEdges;
        }

        customEntries.subjects = currentUserData.subjects;
        customEntries.topics = currentUserData.topics;
        currentUserData.preferences.graphFilters = Array.from(activeGraphGroups);
        saveUserData(activeUserId, currentUserData);
        refreshAllViews();
        closeModal();
        showToast(`✓ Mapped ${(data.topics || []).length} topics into Knowledge Graph & Gap Finder.`);
      } catch (err) {
        if (statusEl) {
          statusEl.textContent = err.message || "Analysis failed.";
          statusEl.classList.remove("hidden");
        }
      } finally {
        if (analyzeBtn) {
          analyzeBtn.disabled = false;
          analyzeBtn.textContent = orig;
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Prepare for Test Modal (/api/generate-prep-plan)
  // ---------------------------------------------------------------------------
  function initPrepareForTestModal() {
    const triggerBtn = document.getElementById("prepare-test-btn");
    const backdrop = document.getElementById("prep-plan-backdrop");
    const closeBtn = document.getElementById("prep-modal-close");
    const cancelBtn = document.getElementById("prep-cancel-btn");
    const examsBox = document.getElementById("prep-exams-checklist");
    const extraSyllabus = document.getElementById("prep-extra-syllabus");
    const capWeekday = document.getElementById("prep-cap-weekday");
    const capWeekend = document.getElementById("prep-cap-weekend");
    const reserve24 = document.getElementById("prep-reserve-24h");
    const generateBtn = document.getElementById("prep-generate-btn");
    const applyBtn = document.getElementById("prep-apply-btn");
    const previewWrap = document.getElementById("prep-preview-wrap");
    const previewSummary = document.getElementById("prep-preview-summary");
    const previewList = document.getElementById("prep-preview-list");
    const statusEl = document.getElementById("prep-modal-status");

    if (!triggerBtn || !backdrop) return;

    let generatedBlocks = [];

    function closeModal() {
      backdrop.classList.add("hidden");
    }

    function buildFreeWindowsUntil(maxDateIso) {
      const windows = [];
      const startDt = new Date(TODAY);
      const endDt = maxDateIso ? parseLocalDate(maxDateIso) : new Date(TODAY.getTime() + 7 * 86400000);
      const daysDiff = Math.max(1, Math.min(21, Math.round((endDt - startDt) / 86400000) + 1));

      for (let d = 0; d < daysDiff; d++) {
        const dt = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate() + d);
        const iso = formatIsoDate(dt);
        const isWknd = dt.getDay() === 0 || dt.getDay() === 6;
        windows.push({
          date: iso,
          start_time: isWknd ? "10:00" : "18:00",
          end_time: isWknd ? "13:00" : "21:00"
        });
        if (isWknd) {
          windows.push({ date: iso, start_time: "15:00", end_time: "18:00" });
        }
      }
      return windows;
    }

    triggerBtn.addEventListener("click", () => {
      const upcoming = activeDeadlines.filter((d) => daysBetweenToday(d.dueDate) >= 0);
      if (examsBox) {
        examsBox.innerHTML = upcoming.length
          ? upcoming
              .map(
                (ex) => `
                  <label class="checkbox-inline-row">
                    <input type="checkbox" class="prep-exam-cb" value="${escapeHtml(ex.id)}" checked />
                    <span>${escapeHtml(ex.title)} (${escapeHtml(ex.dueDate)})</span>
                  </label>
                `
              )
              .join("")
          : `<span class="planner-status-text">No upcoming exams found — add an exam or paste syllabus below.</span>`;
      }
      generatedBlocks = [];
      if (previewWrap) previewWrap.classList.add("hidden");
      if (applyBtn) applyBtn.classList.add("hidden");
      if (statusEl) statusEl.classList.add("hidden");
      backdrop.classList.remove("hidden");
    });

    [closeBtn, cancelBtn].forEach((b) => {
      if (b) b.addEventListener("click", closeModal);
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    if (generateBtn) {
      generateBtn.addEventListener("click", async () => {
        const selectedIds = new Set(
          Array.from(document.querySelectorAll(".prep-exam-cb:checked")).map((cb) => cb.value)
        );
        const selectedExams = activeDeadlines.filter((d) => selectedIds.has(d.id));
        const maxDate = selectedExams.reduce((acc, d) => (d.dueDate > acc ? d.dueDate : acc), "");

        const rankings = computeRippleRankings(activeTopics, currentUserData.edges || [], activeDeadlines);
        const rankedTopics = activeTopics.map((t) => {
          const s = subjectById.get(t.subjectId);
          const r = rankings.get(t.id) || {};
          return {
            name: t.name,
            subject: s ? s.name : "General",
            mastery: t.score,
            prerequisites: t.prerequisites || [],
            leverageScore: r.leverageScore || 100 - t.score,
            downstreamCount: r.downstreamCount || 0
          };
        });

        const orig = generateBtn.textContent;
        generateBtn.disabled = true;
        generateBtn.textContent = "Generating...";
        if (statusEl) {
          statusEl.textContent = "Building prerequisite-first study schedule...";
          statusEl.classList.remove("hidden");
        }

        try {
          const res = await fetch("/api/generate-prep-plan", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              exams: selectedExams,
              syllabus_text: (extraSyllabus?.value || "").trim(),
              topics: rankedTopics,
              free_windows: buildFreeWindowsUntil(maxDate),
              daily_cap_weekday: Number(capWeekday?.value || 3),
              daily_cap_weekend: Number(capWeekend?.value || 6),
              reserve_final_24h: reserve24 ? reserve24.checked : true,
              today_ist: formatIsoDate(TODAY)
            })
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          generatedBlocks = Array.isArray(data.prep_blocks) ? data.prep_blocks : [];

          if (previewWrap && previewList && previewSummary) {
            previewWrap.classList.remove("hidden");
            const sum = data.summary || {};
            previewSummary.textContent = `Plan Ready: ${generatedBlocks.length} blocks (${sum.total_hours || 0}h • ${sum.gaps_targeted || 0} gaps targeted)`;
            previewList.innerHTML = generatedBlocks
              .map(
                (b) => `
                  <div class="prep-preview-row">
                    <span><strong>${escapeHtml(b.topic)}</strong> (${escapeHtml(b.subject)})</span>
                    <span class="mono-readout">${escapeHtml(b.date)} ${escapeHtml(b.start_time)}–${escapeHtml(b.end_time)}</span>
                  </div>
                `
              )
              .join("");
          }
          if (applyBtn) applyBtn.classList.toggle("hidden", generatedBlocks.length === 0);
          if (statusEl) statusEl.classList.add("hidden");
        } catch (err) {
          if (statusEl) {
            statusEl.textContent = err.message || "Could not generate prep plan.";
            statusEl.classList.remove("hidden");
          }
        } finally {
          generateBtn.disabled = false;
          generateBtn.textContent = orig;
        }
      });
    }

    if (applyBtn) {
      applyBtn.addEventListener("click", () => {
        if (!activeUserId || generatedBlocks.length === 0) return;
        const planId = `prep_${Date.now()}`;
        generatedBlocks.forEach((b, idx) => {
          currentUserData.deadlines.push({
            id: `dl_prep_${Date.now()}_${idx}`,
            title: `Prep: ${b.topic}`,
            subjectId: null,
            dueDate: b.date,
            time: `${b.start_time}–${b.end_time}`,
            time_label: `${b.start_time}–${b.end_time}`,
            type: "STUDY",
            weight: b.subject || "Exam Prep",
            itemType: "event",
            startTime: b.start_time,
            endTime: b.end_time,
            hasExplicitTime: true,
            badgeLabel: "STUDY",
            source_type: "exam_prep",
            prep_plan_id: planId
          });
        });
        customEntries.deadlines = currentUserData.deadlines;
        saveUserData(activeUserId, currentUserData);
        refreshAllViews();
        closeModal();
        showToast(`✓ Applied ${generatedBlocks.length} study blocks to calendar.`);
        checkAndPromptConflicts();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Topic Study Flowchart + Drift-Proof Focus Timer + Auto-Rollover
  // ---------------------------------------------------------------------------
  function initStudyFlowchartModal() {
    const backdrop = document.getElementById("flowchart-backdrop");
    const closeBtn = document.getElementById("fc-modal-close");
    const metaEl = document.getElementById("fc-modal-meta");
    const titleEl = document.getElementById("fc-modal-title");
    const nodesContainer = document.getElementById("fc-nodes-container");
    const copyMermaidBtn = document.getElementById("fc-copy-mermaid-btn");
    const regenBtn = document.getElementById("fc-regen-btn");
    const completeSessionBtn = document.getElementById("fc-complete-session-btn");

    const timerReadout = document.getElementById("fc-timer-readout");
    const timerToggleBtn = document.getElementById("fc-timer-toggle-btn");
    const timerAdd5Btn = document.getElementById("fc-timer-add5-btn");
    const timerFinishBtn = document.getElementById("fc-timer-finish-btn");
    const presetBtns = Array.from(document.querySelectorAll(".fc-timer-presets .mini-preset-btn"));
    const miniTimerPill = document.getElementById("floating-mini-timer");
    const miniTimerText = document.getElementById("floating-timer-text");

    const wrapupBanner = document.getElementById("fc-wrapup-banner");
    const wrapupSummary = document.getElementById("fc-wrapup-summary");
    const rolloverSlotsEl = document.getElementById("fc-rollover-slots");

    if (!backdrop) return;

    const ORIGINAL_TITLE = document.title;
    let activeCtx = null;
    let currentFlowchart = null;
    let tickInterval = null;

    function playGentleChime() {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(659.25, ctx.currentTime + 0.25);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.6);
      } catch {
        // Ignore audio blocks
      }
    }

    function formatClock(ms) {
      const totalSec = Math.max(0, Math.ceil(ms / 1000));
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }

    function getCacheKey(subject, topic) {
      return `${String(subject || "General").trim()}::${String(topic || "Topic").trim()}`;
    }

    function findNextFreeSlots(durationMins, count = 3) {
      const istNow = getIstNowInfo();
      const slots = [];
      const busyByDate = new Map();
      const days = buildEnrichedWeeklyDays(0);
      days.forEach((d) => {
        busyByDate.set(
          d.isoDate,
          d.items
            .filter((it) => !it.isUntimedCollegeEvent && it.isTimedSlot)
            .map((it) => [it.effectiveStartMins, it.effectiveEndMins])
            .sort((a, b) => a[0] - b[0])
        );
      });

      for (let dOff = 0; dOff < 5 && slots.length < count; dOff++) {
        const dt = new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() + dOff);
        const iso = formatIsoDate(dt);
        const busy = busyByDate.get(iso) || [];
        let cursor = dOff === 0 ? Math.max(7 * 60, Math.ceil((istNow.mins + 15) / 15) * 15) : 7 * 60;
        const endOfDay = 23 * 60;

        for (const [bS, bE] of busy) {
          if (bS - cursor >= durationMins) {
            slots.push({ date: iso, start: formatMinutes24(cursor), end: formatMinutes24(cursor + durationMins) });
            if (slots.length >= count) break;
          }
          cursor = Math.max(cursor, bE);
        }
        if (slots.length < count && endOfDay - cursor >= durationMins) {
          slots.push({ date: iso, start: formatMinutes24(cursor), end: formatMinutes24(cursor + durationMins) });
        }
      }
      return slots;
    }

    function triggerSessionWrapUp() {
      if (!currentFlowchart || !activeCtx) return;
      const nodes = currentFlowchart.nodes || [];
      const doneCount = nodes.filter((n) => n.done).length;
      const unchecked = nodes.filter((n) => !n.done);

      if (unchecked.length === 0) {
        if (wrapupBanner && wrapupSummary && rolloverSlotsEl) {
          wrapupBanner.classList.remove("hidden");
          wrapupSummary.textContent = `All ${nodes.length}/${nodes.length} steps completed! Click "Complete Session (+15% Mastery)" below.`;
          rolloverSlotsEl.innerHTML = "";
        }
        return;
      }

      const rawMins = unchecked.reduce((sum, n) => sum + Number(n.est_minutes || 10), 0);
      const remainingMins = Math.min(90, Math.max(15, Math.ceil(rawMins / 15) * 15));
      const freeSlots = findNextFreeSlots(remainingMins, 3);

      // Proportional mastery bump
      const frac = nodes.length > 0 ? doneCount / nodes.length : 0;
      const partialGain = Math.round(15 * frac);
      if (partialGain > 0 && activeUserId) {
        const tIdx = currentUserData.topics.findIndex(
          (t) => t.name.toLowerCase() === activeCtx.topic.toLowerCase()
        );
        if (tIdx >= 0) {
          currentUserData.topics[tIdx].score = Math.min(100, Number(currentUserData.topics[tIdx].score || 50) + partialGain);
          customEntries.topics = currentUserData.topics;
          saveUserData(activeUserId, currentUserData);
          refreshAllViews();
        }
      }

      if (wrapupBanner && wrapupSummary && rolloverSlotsEl) {
        wrapupBanner.classList.remove("hidden");
        wrapupSummary.textContent = `Completed ${doneCount}/${nodes.length} steps (+${partialGain}% mastery) · ~${remainingMins} min remaining`;
        rolloverSlotsEl.innerHTML = freeSlots
          .map(
            (sl, idx) => `
              <button
                type="button"
                class="ghost-btn conflict-slot-btn rollover-slot-btn"
                data-roll-date="${escapeHtml(sl.date)}"
                data-roll-start="${escapeHtml(sl.start)}"
                data-roll-end="${escapeHtml(sl.end)}"
              >
                ${idx === 0 ? "Roll remaining " + remainingMins + "m → " : "Or: "}${escapeHtml(sl.date)} ${escapeHtml(sl.start)}–${escapeHtml(sl.end)}
              </button>
            `
          )
          .join("");
      }
    }

    function stopTimerLoop(restoreTitle = true) {
      if (tickInterval) {
        clearInterval(tickInterval);
        tickInterval = null;
      }
      if (restoreTitle) document.title = ORIGINAL_TITLE;
    }

    function renderTimerUI() {
      const t = currentUserData.activeTimer;
      if (!t) {
        if (timerReadout) timerReadout.textContent = "25:00";
        if (timerToggleBtn) timerToggleBtn.textContent = "Start";
        if (miniTimerPill) miniTimerPill.classList.add("hidden");
        document.title = ORIGINAL_TITLE;
        return;
      }
      const leftMs = t.running ? Math.max(0, t.endAt - Date.now()) : Math.max(0, t.remainingMs || 0);
      const clock = formatClock(leftMs);
      if (timerReadout) timerReadout.textContent = clock;
      if (timerToggleBtn) timerToggleBtn.textContent = t.running ? "Pause" : "Start";

      if (t.running) {
        document.title = `${clock} · ${t.topic} — StudyOS`;
        if (miniTimerPill && miniTimerText) {
          miniTimerPill.classList.toggle("hidden", !backdrop.classList.contains("hidden"));
          miniTimerText.textContent = `${clock} · ${t.topic}`;
        }
        if (leftMs <= 0) {
          t.running = false;
          t.remainingMs = 0;
          saveUserData(activeUserId, currentUserData);
          stopTimerLoop(true);
          playGentleChime();
          triggerSessionWrapUp();
        }
      } else {
        document.title = ORIGINAL_TITLE;
        if (miniTimerPill) miniTimerPill.classList.add("hidden");
      }
    }

    function startTimerLoop() {
      stopTimerLoop(false);
      tickInterval = setInterval(renderTimerUI, 250);
      renderTimerUI();
    }

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && currentUserData.activeTimer?.running) {
        renderTimerUI();
      }
    });

    function renderFlowchartNodes() {
      if (!nodesContainer || !currentFlowchart) return;
      const nodes = currentFlowchart.nodes || [];
      const edges = currentFlowchart.edges || [];

      nodesContainer.innerHTML = nodes
        .map((n, idx) => {
          const weakPrereq =
            n.step_type === "prereq" &&
            activeTopics.some((t) => t.score < 50 && n.title.toLowerCase().includes(t.name.toLowerCase()));
          const edge = edges.find((e) => e.from === n.id);
          const arrowHtml =
            idx < nodes.length - 1
              ? `<div class="fc-edge-arrow">↓ ${escapeHtml(edge?.label || "next")}</div>`
              : "";
          const checkQ = n.self_check_question
            ? `<details style="font-size:0.76rem;color:var(--text-body);"><summary style="cursor:pointer;color:var(--accent);">Self-Check Question</summary><p style="margin:6px 0 0;">${escapeHtml(n.self_check_question)}</p></details>`
            : "";

          return `
            <div class="fc-node-card ${weakPrereq ? "is-weak-prereq" : ""} ${n.done ? "is-done" : ""}">
              <div class="fc-node-top">
                <span class="fc-node-left">
                  <input type="checkbox" class="fc-node-check" data-node-id="${escapeHtml(n.id)}" ${n.done ? "checked" : ""} />
                  <span class="fc-step-pill">${escapeHtml(n.step_type)}</span>
                  <span class="fc-node-title">${escapeHtml(n.title)}</span>
                </span>
                <span class="fc-node-mins">${n.est_minutes || 10}m</span>
              </div>
              <p class="fc-node-summary">${escapeHtml(n.summary)}</p>
              <ul class="fc-action-list">
                ${(n.action_items || []).map((a) => `<li>${escapeHtml(a)}</li>`).join("")}
              </ul>
              ${checkQ}
            </div>
            ${arrowHtml}
          `;
        })
        .join("");
    }

    async function loadAndRenderFlowchart(ctx, forceRegen = false) {
      activeCtx = ctx;
      if (metaEl) metaEl.textContent = `${ctx.subject} • ${ctx.mastery}% Mastery`;
      if (titleEl) titleEl.textContent = `Study Flowchart: ${ctx.topic}`;
      if (wrapupBanner) wrapupBanner.classList.add("hidden");

      const cacheKey = getCacheKey(ctx.subject, ctx.topic);
      if (!currentUserData.flowcharts) currentUserData.flowcharts = {};

      if (!forceRegen && currentUserData.flowcharts[cacheKey]) {
        currentFlowchart = currentUserData.flowcharts[cacheKey];
        renderFlowchartNodes();
      } else {
        if (nodesContainer) {
          nodesContainer.innerHTML = `<div class="info-empty">Generating tailored study flowchart...</div>`;
        }
        try {
          const res = await fetch("/api/topic-flowchart", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(ctx)
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          currentFlowchart = await res.json();
          currentUserData.flowcharts[cacheKey] = currentFlowchart;
          if (activeUserId) saveUserData(activeUserId, currentUserData);
          renderFlowchartNodes();
        } catch (err) {
          if (nodesContainer) {
            nodesContainer.innerHTML = `<div class="info-empty">Failed to load flowchart: ${escapeHtml(err.message)}</div>`;
          }
        }
      }

      if (!currentUserData.activeTimer || currentUserData.activeTimer.topic !== ctx.topic) {
        const uncheckedMins = (currentFlowchart?.nodes || [])
          .filter((n) => !n.done)
          .reduce((s, n) => s + Number(n.est_minutes || 10), 0);
        const initMins = Math.min(60, Math.max(15, uncheckedMins || 25));
        currentUserData.activeTimer = {
          blockId: ctx.blockId || null,
          subject: ctx.subject,
          topic: ctx.topic,
          endAt: null,
          remainingMs: initMins * 60 * 1000,
          running: false
        };
        if (activeUserId) saveUserData(activeUserId, currentUserData);
      }
      renderTimerUI();
      backdrop.classList.remove("hidden");
    }

    openFlowchartHelper = (ctx) => loadAndRenderFlowchart(ctx, false);

    if (nodesContainer) {
      nodesContainer.addEventListener("change", (e) => {
        const cb = e.target.closest(".fc-node-check");
        if (!cb || !currentFlowchart || !activeCtx) return;
        const node = (currentFlowchart.nodes || []).find((n) => n.id === cb.dataset.nodeId);
        if (node) {
          node.done = cb.checked;
          currentUserData.flowcharts[getCacheKey(activeCtx.subject, activeCtx.topic)] = currentFlowchart;
          if (activeUserId) saveUserData(activeUserId, currentUserData);
          renderFlowchartNodes();
        }
      });
    }

    presetBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!currentUserData.activeTimer) return;
        const mins = Number(btn.dataset.mins || 25);
        currentUserData.activeTimer.running = false;
        currentUserData.activeTimer.remainingMs = mins * 60 * 1000;
        currentUserData.activeTimer.endAt = null;
        if (activeUserId) saveUserData(activeUserId, currentUserData);
        stopTimerLoop(true);
        renderTimerUI();
      });
    });

    if (timerToggleBtn) {
      timerToggleBtn.addEventListener("click", () => {
        const t = currentUserData.activeTimer;
        if (!t) return;
        if (t.running) {
          t.remainingMs = Math.max(0, t.endAt - Date.now());
          t.running = false;
          t.endAt = null;
          stopTimerLoop(true);
        } else {
          t.endAt = Date.now() + Math.max(1000, t.remainingMs || 25 * 60 * 1000);
          t.running = true;
          startTimerLoop();
        }
        if (activeUserId) saveUserData(activeUserId, currentUserData);
        renderTimerUI();
      });
    }

    if (timerAdd5Btn) {
      timerAdd5Btn.addEventListener("click", () => {
        const t = currentUserData.activeTimer;
        if (!t) return;
        if (t.running) t.endAt += 5 * 60 * 1000;
        else t.remainingMs = (t.remainingMs || 0) + 5 * 60 * 1000;
        if (activeUserId) saveUserData(activeUserId, currentUserData);
        renderTimerUI();
      });
    }

    if (timerFinishBtn) {
      timerFinishBtn.addEventListener("click", () => {
        if (currentUserData.activeTimer) {
          currentUserData.activeTimer.running = false;
          currentUserData.activeTimer.remainingMs = 0;
          if (activeUserId) saveUserData(activeUserId, currentUserData);
        }
        stopTimerLoop(true);
        renderTimerUI();
        triggerSessionWrapUp();
      });
    }

    if (rolloverSlotsEl) {
      rolloverSlotsEl.addEventListener("click", (e) => {
        const btn = e.target.closest(".rollover-slot-btn");
        if (!btn || !activeCtx || !activeUserId) return;
        const rDate = btn.dataset.rollDate;
        const rStart = btn.dataset.rollStart;
        const rEnd = btn.dataset.rollEnd;
        currentUserData.deadlines.push({
          id: `dl_roll_${Date.now()}`,
          title: `Continue: ${activeCtx.topic}`,
          subjectId: null,
          dueDate: rDate,
          time: `${rStart}–${rEnd}`,
          time_label: `${rStart}–${rEnd}`,
          type: "STUDY",
          weight: activeCtx.subject,
          itemType: "event",
          startTime: rStart,
          endTime: rEnd,
          hasExplicitTime: true,
          badgeLabel: "STUDY",
          source_type: "rollover"
        });
        customEntries.deadlines = currentUserData.deadlines;
        saveUserData(activeUserId, currentUserData);
        refreshAllViews();
        backdrop.classList.add("hidden");
        showToast(`✓ Rolled remaining study to ${rDate} ${rStart}–${rEnd}.`);
      });
    }

    if (completeSessionBtn) {
      completeSessionBtn.addEventListener("click", () => {
        if (!activeCtx || !activeUserId) return;
        const tIdx = currentUserData.topics.findIndex(
          (t) => t.name.toLowerCase() === activeCtx.topic.toLowerCase()
        );
        if (tIdx >= 0) {
          currentUserData.topics[tIdx].score = Math.min(100, Number(currentUserData.topics[tIdx].score || 50) + 15);
          customEntries.topics = currentUserData.topics;
        }
        if (currentUserData.activeTimer) {
          currentUserData.activeTimer.running = false;
          currentUserData.activeTimer.remainingMs = 0;
        }
        stopTimerLoop(true);
        saveUserData(activeUserId, currentUserData);
        refreshAllViews();
        backdrop.classList.add("hidden");
        showToast(`✓ Completed ${activeCtx.topic} (+15% mastery)!`);
      });
    }

    if (copyMermaidBtn) {
      copyMermaidBtn.addEventListener("click", async () => {
        if (!currentFlowchart?.mermaid_code) return;
        try {
          await navigator.clipboard.writeText(currentFlowchart.mermaid_code);
          showToast("✓ Copied Mermaid flowchart.");
        } catch {
          showToast("⚠️ Could not copy Mermaid code.");
        }
      });
    }

    if (regenBtn) {
      regenBtn.addEventListener("click", () => {
        if (activeCtx) loadAndRenderFlowchart(activeCtx, true);
      });
    }

    if (miniTimerPill) {
      miniTimerPill.addEventListener("click", () => {
        if (activeCtx) {
          backdrop.classList.remove("hidden");
          miniTimerPill.classList.add("hidden");
        }
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        backdrop.classList.add("hidden");
        renderTimerUI();
      });
    }
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        backdrop.classList.add("hidden");
        renderTimerUI();
      }
    });

    if (currentUserData.activeTimer?.running) {
      activeCtx = {
        blockId: currentUserData.activeTimer.blockId,
        subject: currentUserData.activeTimer.subject,
        topic: currentUserData.activeTimer.topic,
        mastery: 50
      };
      startTimerLoop();
    }
  }

  // ---------------------------------------------------------------------------
  // Bootstrap
  // ---------------------------------------------------------------------------
  document.addEventListener("DOMContentLoaded", () => {
    initStickyNav();
    initHero();
    initWeeklyOverview();
    initKnowledgeGraph();
    initStudyFlowAndPanels();
    initGapFinder();
    initCompare();
    initAddModal();
    initLoginScreen();
    initOnboardingWizard();
    initPrivacyAndProfileControls();
    initTelegramModal();
    initBlockModal();
    initConflictModal();
    initGradesAndSyllabusModal();
    initPrepareForTestModal();
    initStudyFlowchartModal();
    initResetButton();

    if (activeUser) {
      showDashboardForUser(activeUser);
      syncFromBackend(true);
      if (window.location.search.includes("openConflicts=1")) {
        setTimeout(() => checkAndPromptConflicts(true), 450);
      }
    } else {
      showLoginScreen();
    }

    setInterval(() => syncFromBackend(false), 4000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && activeUserId) {
        syncFromBackend(true);
      }
    });
  });
})();
