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
  // Storage Helpers
  // ---------------------------------------------------------------------------
  const STORAGE_KEYS = {
    name: "studyos_student_name",
    overviewMode: "studyos_overview_mode",
    categories: "studyos_active_categories",
    completedDeadlines: "studyos_completed_deadlines",
    graphFilters: "studyos_graph_filters",
    flowSubject: "studyos_flow_subject",
    compareLeft: "studyos_compare_left",
    compareRight: "studyos_compare_right",
    customEntries: "studyos_custom_entries",
    autoPlannedBlocks: "studyos_auto_planned_blocks",
    cramMode: "studyos_cram_mode",
    deadlinesPanelOpen: "studyos_deadlines_panel"
  };

  function readStorage(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore storage quota or privacy mode errors
    }
  }

  function readJsonStorage(key, fallback) {
    const raw = readStorage(key, null);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  // ---------------------------------------------------------------------------
  // Reactive Merged Data Layer (Base data.js + localStorage custom entries)
  // ---------------------------------------------------------------------------
  let customEntries = readJsonStorage(STORAGE_KEYS.customEntries, {
    subjects: [],
    topics: [],
    deadlines: [],
    scheduleItems: []
  });

  if (!Array.isArray(customEntries.subjects)) customEntries.subjects = [];
  if (!Array.isArray(customEntries.topics)) customEntries.topics = [];
  if (!Array.isArray(customEntries.deadlines)) customEntries.deadlines = [];
  if (!Array.isArray(customEntries.scheduleItems)) customEntries.scheduleItems = [];

  let serverState = {
    subjects: [],
    topics: [],
    deadlines: [],
    scheduleItems: []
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

  function normalizeDeadline(d) {
    return {
      id: d.id,
      title: d.title,
      subjectId: d.subject_id ?? d.subjectId ?? null,
      dueDate: d.due_date || d.dueDate,
      time: d.time_label || d.time || "11:59 PM",
      type: d.type || "Assignment",
      weight: d.weight || d.type || "",
      completed: Boolean(d.completed)
    };
  }

  function rebuildActiveData() {
    // 1. Merge subjects (BASE + server + custom, deduplicated by id or code/name)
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

    BASE_DATA.subjects.forEach(upsertSubjectEntry);
    serverState.subjects.forEach(upsertSubjectEntry);
    customEntries.subjects.forEach(upsertSubjectEntry);
    activeSubjects = mergedSubjects;

    // 2. Merge topics (update existing topic by id or subjectId+name, else append)
    const mergedTopics = BASE_DATA.topics.map(normalizeTopic);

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

    serverState.topics.forEach(upsertTopicEntry);
    customEntries.topics.forEach(upsertTopicEntry);
    activeTopics = mergedTopics;

    // 3. Merge deadlines (deduplicating by id)
    const deadlineMap = new Map();
    for (const d of [...BASE_DATA.deadlines, ...serverState.deadlines, ...customEntries.deadlines]) {
      const norm = normalizeDeadline(d);
      if (norm.subjectId && subjIndex.has(norm.subjectId)) {
        norm.subjectId = subjIndex.get(norm.subjectId);
      }
      deadlineMap.set(norm.id, norm);
    }
    activeDeadlines = Array.from(deadlineMap.values());

    activeExtracurriculars = Array.isArray(BASE_DATA.extracurricularNodes)
      ? [...BASE_DATA.extracurricularNodes]
      : [];

    const extraSchedule = [
      ...serverState.scheduleItems.map((item) => ({
        dayKey: item.day_key || item.dayKey,
        category: item.category,
        time: item.time_label || item.time,
        title: item.title,
        subjectId: item.subject_id ?? item.subjectId ?? null,
        meta: item.meta || ""
      })),
      ...customEntries.scheduleItems
    ];

    activeWeeklyDays = BASE_DATA.weeklySchedule.days.map((day) => {
      const extraItems = extraSchedule.filter((item) => item.dayKey === day.key);
      return {
        ...day,
        items: [...day.items, ...extraItems]
      };
    });

    subjectById = new Map(activeSubjects.map((s) => [s.id, s]));
    topicById = new Map(activeTopics.map((t) => [t.id, t]));
    graphItemById = new Map([
      ...activeTopics.map((t) => [t.id, { ...t, isExtracurricular: false }]),
      ...activeExtracurriculars.map((e) => [
        e.id,
        { ...e, subjectId: "extracurricular", isExtracurricular: true }
      ])
    ]);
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
    const cramToggle = document.getElementById("cram-mode-toggle");
    const cramBanner = document.getElementById("cram-focus-banner");
    const cramList = document.getElementById("cram-focus-list");

    const blocksCount = Array.isArray(autoPlannedBlocks) ? autoPlannedBlocks.length : 0;

    if (statusEl) {
      if (cramModeEnabled) {
        const { cramTopics } = getCramTriageContext();
        statusEl.textContent = `Cram Mode active • ${cramTopics.length} urgent topics in next 72h`;
      } else if (blocksCount > 0) {
        const topTitle = autoPlannedBlocks[0].title.replace(/^Revise:\s*/, "");
        statusEl.textContent = `${blocksCount} priority blocks scheduled • Top urgency: ${topTitle}`;
      } else {
        statusEl.textContent = "No auto-planned study blocks active";
      }
    }

    if (cramToggle) {
      cramToggle.classList.toggle("active", cramModeEnabled);
      cramToggle.setAttribute("aria-pressed", String(cramModeEnabled));
    }

    if (cramBanner && cramList) {
      if (!cramModeEnabled) {
        cramBanner.classList.add("hidden");
        cramList.innerHTML = "";
      } else {
        const { cramTopics } = getCramTriageContext();
        cramBanner.classList.remove("hidden");
        if (cramTopics.length === 0) {
          cramList.innerHTML = `<span class="cram-topic-meta">No weak topics tied to exams in the next 72 hours.</span>`;
        } else {
          cramList.innerHTML = cramTopics
            .map((entry) => {
              const subj = entry.subject;
              const tier = getMasteryTier(entry.topic.score);
              return `
                <button type="button" class="cram-topic-chip" data-topic-id="${escapeHtml(entry.topic.id)}">
                  <span class="status-dot dot-${tier}" aria-hidden="true"></span>
                  <span>${escapeHtml(entry.topic.name)}</span>
                  <span class="cram-topic-meta">${entry.topic.score}% • ${subj ? escapeHtml(subj.code) : ""} • ${entry.daysToExam}d</span>
                </button>
              `;
            })
            .join("");
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Sticky Navbar & Hero Section
  // ---------------------------------------------------------------------------
  function initStickyNav() {
    const hero = document.getElementById("hero");
    const nav = document.getElementById("sticky-nav");
    const navLinks = Array.from(document.querySelectorAll(".nav-link"));

    if (hero && nav && "IntersectionObserver" in window) {
      const heroObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          nav.classList.toggle("visible", !entry.isIntersecting);
        },
        { threshold: 0.12 }
      );
      heroObserver.observe(hero);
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
    renderPinnedDeadlines();
    renderWeeklyGrid();
    renderDirectDeadlines();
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

  function renderPinnedDeadlines() {
    const container = document.getElementById("pinned-deadlines-list");
    if (!container) return;

    const sorted = getSortedDeadlines();
    const upcoming = sorted.filter((d) => d.daysLeft >= 0);
    const top3 = (upcoming.length >= 3 ? upcoming : sorted).slice(0, 3);

    container.innerHTML = top3
      .map((d) => {
        const subjCode = d.subject
          ? d.subject.code
          : d.type === "Telegram"
          ? "Telegram"
          : "General";
        const isDone = completedDeadlineIds.has(d.id);
        return `
          <label class="pinned-chip ${isDone ? "deadline-done" : ""}">
            <input
              type="checkbox"
              class="deadline-check"
              data-deadline-id="${escapeHtml(d.id)}"
              ${isDone ? "checked" : ""}
              aria-label="Mark ${escapeHtml(d.title)} as done"
            />
            <span class="pinned-days">${escapeHtml(formatDaysLeft(d.daysLeft))}</span>
            <span class="pinned-task deadline-strike">${escapeHtml(d.title)}</span>
            <span class="pinned-subj">${escapeHtml(subjCode)}</span>
          </label>
        `;
      })
      .join("");
  }

  function buildEnrichedWeeklyDays(offsetWeeks = 0) {
    const monday = getMondayOfWeek(TODAY, offsetWeeks);
    const studyBlocks = Array.isArray(autoPlannedBlocks) ? autoPlannedBlocks : [];

    return activeWeeklyDays.map((templateDay, idx) => {
      const dateObj = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + idx);
      const isoDate = formatIsoDate(dateObj);
      const dateLabel = dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const isPast = dateObj.getTime() < TODAY.getTime();
      const isToday = dateObj.getTime() === TODAY.getTime();

      const items = templateDay.items.map((item) => ({ ...item }));

      // Add auto-planned study blocks mapped to this day of week
      for (const block of studyBlocks) {
        if (block.dayKey === templateDay.key) {
          items.push({ ...block });
        }
      }

      // Inject deadlines whose dueDate matches this exact calendar day
      for (const dl of activeDeadlines) {
        if (dl.dueDate === isoDate) {
          items.push({
            id: dl.id,
            category: "deadline",
            time: dl.time || "11:59 PM",
            title: dl.title,
            subjectId: dl.subjectId,
            daysLeft: daysBetweenToday(dl.dueDate),
            isDeadline: true
          });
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

  function renderWeeklyGrid() {
    const grid = document.getElementById("weekly-grid");
    if (!grid) return;

    const days = buildEnrichedWeeklyDays(currentWeekOffset);
    updateWeekNavHeader(days);

    const { cramTopicIds, urgentSubjectIds } = cramModeEnabled
      ? getCramTriageContext()
      : { cramTopicIds: new Set(), urgentSubjectIds: new Set() };

    grid.innerHTML = days
      .map((day) => {
        let visibleItems = day.items.filter((item) => activeCategories.has(item.category));

        // In Cram Mode, hide low-priority study blocks & emphasize 72h triage items
        if (cramModeEnabled) {
          visibleItems = visibleItems.filter((item) => {
            if (item.category === "study") {
              return item.topicId && cramTopicIds.has(item.topicId);
            }
            return true;
          });
        }

        const cardsHtml = visibleItems.length
          ? visibleItems
              .map((item) => {
                const subj = item.subjectId ? subjectById.get(item.subjectId) : null;
                const codeText = item.autoPlanned ? "PRIO" : subj ? subj.code : "CLUB";
                const dotClass = getCategoryDotClass(item.category);
                const isDeadline = Boolean(item.isDeadline && item.id);
                const isDone = isDeadline && completedDeadlineIds.has(item.id);

                let cramClass = "";
                if (cramModeEnabled) {
                  const isCramStudy = item.category === "study" && cramTopicIds.has(item.topicId);
                  const isCramDeadline =
                    isDeadline && item.daysLeft >= 0 && item.daysLeft <= 3;
                  const isCramLecture =
                    item.category === "lecture" && urgentSubjectIds.has(item.subjectId);

                  if (isCramStudy || isCramDeadline) {
                    cramClass = "cram-highlight";
                  } else if (!isCramLecture) {
                    cramClass = "cram-dimmed";
                  }
                }

                if (isDeadline) {
                  return `
                    <div class="schedule-card ${isDone ? "deadline-done" : ""} ${cramClass}">
                      <div class="sched-top-row">
                        <span class="sched-time-group">
                          <span class="status-dot ${dotClass}" aria-hidden="true"></span>
                          <span class="sched-time">${escapeHtml(item.time)}</span>
                        </span>
                        <span class="sched-code">${escapeHtml(codeText)}</span>
                      </div>
                      <label class="sched-title-row">
                        <input
                          type="checkbox"
                          class="deadline-check"
                          data-deadline-id="${escapeHtml(item.id)}"
                          ${isDone ? "checked" : ""}
                          aria-label="Mark ${escapeHtml(item.title)} as done"
                        />
                        <span class="sched-title deadline-strike">${escapeHtml(item.title)}</span>
                      </label>
                    </div>
                  `;
                }

                return `
                  <div class="schedule-card ${cramClass}">
                    <div class="sched-top-row">
                      <span class="sched-time-group">
                        <span class="status-dot ${dotClass}" aria-hidden="true"></span>
                        <span class="sched-time">${escapeHtml(item.time)}</span>
                      </span>
                      <span class="sched-code">${escapeHtml(codeText)}</span>
                    </div>
                    <div class="sched-title">${escapeHtml(item.title)}</div>
                  </div>
                `;
              })
              .join("")
          : `<div class="day-empty">No items</div>`;

        const colClasses = ["day-column"];
        if (day.isPast) colClasses.push("is-past");
        if (day.isToday) colClasses.push("is-today");

        return `
          <div class="${colClasses.join(" ")}">
            <div class="day-header">
              <span class="day-name">${escapeHtml(day.label)}</span>
              <span class="day-date">${escapeHtml(day.dateLabel)}</span>
            </div>
            <div class="day-items">${cardsHtml}</div>
          </div>
        `;
      })
      .join("");
  }

  function renderMonthlyGrid() {
    const grid = document.getElementById("monthly-grid");
    const heading = document.getElementById("monthly-heading");
    if (!grid) return;

    const cal = BASE_DATA.monthlyCalendar;
    if (heading) heading.textContent = cal.monthLabel;

    // Include custom December 2026 deadlines in monthly view too
    const customDecEvents = customEntries.deadlines
      .filter((dl) => dl.dueDate && dl.dueDate.startsWith("2026-12-"))
      .map((dl) => ({
        day: Number(dl.dueDate.split("-")[2]),
        title: dl.title,
        type: dl.type === "Exam" ? "exam" : "submission",
        subjectId: dl.subjectId
      }));

    const allEvents = [...cal.events, ...customDecEvents];

    const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    let html = weekdays.map((w) => `<div class="monthly-weekday">${w}</div>`).join("");

    for (let i = 0; i < cal.startWeekdayOffset; i++) {
      html += `<div class="month-cell empty" aria-hidden="true"></div>`;
    }

    const isDec2026 = TODAY.getFullYear() === 2026 && TODAY.getMonth() === 11;

    for (let dayNum = 1; dayNum <= cal.daysCount; dayNum++) {
      const slotIndex = cal.startWeekdayOffset + dayNum - 1;
      const weekRow = Math.floor(slotIndex / 7) + 1;
      const isHeavy = cal.heavyWeeks.includes(weekRow);

      const isExamWindow = cal.examWindows.some(
        (win) => dayNum >= win.startDay && dayNum <= win.endDay
      );
      const isTodayCell = isDec2026 && TODAY.getDate() === dayNum;
      const dayEvents = allEvents.filter((ev) => ev.day === dayNum);

      const classes = ["month-cell"];
      if (isHeavy) classes.push("heavy-week");
      if (isExamWindow) classes.push("exam-window");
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

  function renderDirectDeadlines() {
    const container = document.getElementById("deadlines-list");
    if (!container) return;

    const sorted = getSortedDeadlines();
    container.innerHTML = sorted
      .map((dl) => {
        const dotClass = dl.daysLeft <= 3 ? "dot-red" : dl.daysLeft <= 7 ? "dot-amber" : "dot-zinc";
        const numLabel = dl.daysLeft === 0 ? "0d" : dl.daysLeft > 0 ? `${dl.daysLeft}d` : `-${Math.abs(dl.daysLeft)}d`;
        const unitLabel = dl.daysLeft < 0 ? "overdue" : dl.daysLeft === 0 ? "today" : "left";
        const subjName = dl.subject
          ? `${dl.subject.code} • ${dl.subject.shortName}`
          : dl.type === "Telegram"
          ? "Telegram"
          : "General";
        const isDone = completedDeadlineIds.has(dl.id);

        return `
          <div class="deadline-row ${isDone ? "deadline-done" : ""}">
            <input
              type="checkbox"
              class="deadline-check"
              data-deadline-id="${escapeHtml(dl.id)}"
              ${isDone ? "checked" : ""}
              aria-label="Mark ${escapeHtml(dl.title)} as done"
            />
            <div class="deadline-main">
              <div class="deadline-top-meta">
                <div class="countdown-box">
                  <span class="status-dot ${dotClass}" aria-hidden="true"></span>
                  <span class="countdown-num">${escapeHtml(numLabel)}</span>
                  <span class="countdown-unit">${escapeHtml(unitLabel)}</span>
                </div>
                <span class="deadline-weight">${escapeHtml(dl.weight || dl.type)}</span>
              </div>
              <div class="deadline-title deadline-strike">${escapeHtml(dl.title)}</div>
              <div class="deadline-meta">
                <span class="subject-pill">${escapeHtml(subjName)}</span>
                <span class="deadline-date-mono">${escapeHtml(formatShortDate(dl.dueDate))} • ${escapeHtml(dl.time || "11:59 PM")}</span>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function initWeeklyOverview() {
    if (autoPlannedBlocks === null) {
      autoPlannedBlocks = computeAutoPlanBlocks();
      writeStorage(STORAGE_KEYS.autoPlannedBlocks, JSON.stringify(autoPlannedBlocks));
    }

    updatePlannerUI();
    renderPinnedDeadlines();
    renderWeeklyGrid();
    renderMonthlyGrid();
    renderDirectDeadlines();

    const segButtons = Array.from(document.querySelectorAll(".seg-btn"));
    const pinnedStrip = document.getElementById("pinned-deadlines-strip");
    const weekNavGroup = document.getElementById("week-nav-group");
    const deadlinesToggleBtn = document.getElementById("deadlines-toggle-btn");
    const deadlinesPushPanel = document.getElementById("deadlines-push-panel");
    const closeDeadlinesPanelBtn = document.getElementById("close-deadlines-panel-btn");

    const panels = {
      weekly: document.getElementById("view-weekly"),
      monthly: document.getElementById("view-monthly")
    };

    function setDeadlinesPanelOpen(isOpen) {
      writeStorage(STORAGE_KEYS.deadlinesPanelOpen, JSON.stringify(Boolean(isOpen)));
      if (deadlinesPushPanel) {
        deadlinesPushPanel.classList.toggle("open", Boolean(isOpen));
      }
      if (deadlinesToggleBtn) {
        deadlinesToggleBtn.classList.toggle("active", Boolean(isOpen));
        deadlinesToggleBtn.setAttribute("aria-expanded", String(Boolean(isOpen)));
      }
    }

    if (deadlinesToggleBtn && deadlinesPushPanel) {
      deadlinesToggleBtn.addEventListener("click", () => {
        setDeadlinesPanelOpen(!deadlinesPushPanel.classList.contains("open"));
      });
    }

    if (closeDeadlinesPanelBtn) {
      closeDeadlinesPanelBtn.addEventListener("click", () => {
        setDeadlinesPanelOpen(false);
      });
    }

    setDeadlinesPanelOpen(readJsonStorage(STORAGE_KEYS.deadlinesPanelOpen, false) === true);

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

      if (pinnedStrip) {
        pinnedStrip.classList.toggle("hidden", validMode !== "weekly");
      }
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
    const cramToggleBtn = document.getElementById("cram-mode-toggle");
    const clearPlanBtn = document.getElementById("clear-plan-btn");
    const importTimetableBtn = document.getElementById("import-timetable-btn");
    const timetableFileInput = document.getElementById("timetable-file-input");
    const plannerStatusEl = document.getElementById("planner-status-text");
    const cramListEl = document.getElementById("cram-focus-list");

    if (importTimetableBtn && timetableFileInput) {
      importTimetableBtn.addEventListener("click", () => {
        timetableFileInput.click();
      });

      timetableFileInput.addEventListener("change", async () => {
        const file = timetableFileInput.files && timetableFileInput.files[0];
        if (!file) return;

        const originalLabel = importTimetableBtn.textContent;
        importTimetableBtn.disabled = true;
        importTimetableBtn.textContent = "Importing...";
        if (plannerStatusEl) {
          plannerStatusEl.textContent = `Parsing ${file.name} with Gemini AI...`;
        }

        try {
          const formData = new FormData();
          formData.append("file", file);

          const res = await fetch("/api/parse-timetable", {
            method: "POST",
            body: formData
          });

          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Import failed (${res.status}): ${errText.slice(0, 90)}`);
          }

          const result = await res.json();
          const importedCount = typeof result.count === "number" ? result.count : 0;

          if (!activeCategories.has("lecture")) {
            activeCategories.add("lecture");
            writeStorage(STORAGE_KEYS.categories, JSON.stringify(Array.from(activeCategories)));
            const lecChip = document.querySelector('#weekly-legend .legend-chip[data-cat="lecture"]');
            if (lecChip) lecChip.classList.add("active");
          }

          await syncFromBackend();
          if (plannerStatusEl) {
            plannerStatusEl.textContent = `Imported ${importedCount} classes from ${file.name}`;
          }
        } catch (err) {
          if (plannerStatusEl) {
            plannerStatusEl.textContent = err.message || "Failed to import timetable.";
          }
        } finally {
          importTimetableBtn.disabled = false;
          importTimetableBtn.textContent = originalLabel;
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
        updatePlannerUI();
        renderWeeklyGrid();
      });
    }

    if (cramToggleBtn) {
      cramToggleBtn.addEventListener("click", () => {
        cramModeEnabled = !cramModeEnabled;
        writeStorage(STORAGE_KEYS.cramMode, JSON.stringify(cramModeEnabled));
        updatePlannerUI();
        renderWeeklyGrid();
        renderGapFinder();
        applyCramModeToGraph();
      });
    }

    if (cramListEl) {
      cramListEl.addEventListener("click", (e) => {
        const chip = e.target.closest(".cram-topic-chip");
        if (!chip) return;
        locateTopicInGraph(chip.dataset.topicId);
      });
    }

    // Synced deadline checkbox delegation across all 3 views
    ["pinned-deadlines-list", "weekly-grid", "deadlines-list"].forEach((containerId) => {
      const el = document.getElementById(containerId);
      if (!el) return;
      el.addEventListener("change", (e) => {
        const cb = e.target.closest(".deadline-check");
        if (!cb) return;
        toggleDeadlineDone(cb.dataset.deadlineId);
      });
    });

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
      return {
        id: item.id,
        label: `${item.name}  •  ${item.score}%`,
        title: `${subj ? subj.code : ""} — ${item.name} (${item.score}%)`,
        color: getNodeColorStyle(item, false),
        hidden,
        shape: "box",
        margin: { top: 8, right: 14, bottom: 8, left: 14 },
        borderWidth: 1,
        borderWidthSelected: 1.8,
        font: { color: "#FAFAFA", size: 12, face: "Inter" }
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
    if (!select) return;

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
  // 4. Gap Finder
  // ---------------------------------------------------------------------------
  function renderGapFinder() {
    const listEl = document.getElementById("gap-cards-list");
    const summaryBadge = document.getElementById("gap-summary-badge");
    if (!listEl) return;

    let gaps = computeDiagnosticGaps();

    if (cramModeEnabled) {
      const { cramTopicIds } = getCramTriageContext();
      gaps = gaps.filter((g) => cramTopicIds.has(g.topic.id));
    }

    if (summaryBadge) {
      const directCount = gaps.filter((g) => g.isSelfWeak).length;
      const rippleCount = gaps.length - directCount;
      summaryBadge.textContent = cramModeEnabled
        ? `72h Cram Triage • ${gaps.length} Priority Topics`
        : `${directCount} Critical (<65%) • ${rippleCount} Prerequisite-Exposed`;
    }

    if (!gaps.length) {
      const msg = cramModeEnabled
        ? "No weak or prerequisite-exposed topics have exams in the next 72 hours."
        : "All topics and prerequisites are above 65% mastery.";
      listEl.innerHTML = `<div class="graph-info-bar"><div class="info-empty">${msg}</div></div>`;
      return;
    }

    listEl.innerHTML = gaps
      .map((gap) => {
        const { topic, subject, isSelfWeak, causeText } = gap;
        const tier = getMasteryTier(topic.score);
        const sevLabel = isSelfWeak ? "Critical Gap" : "Weak Foundation";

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
              </div>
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

            <div>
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
    if (!listEl) return;

    renderGapFinder();

    listEl.addEventListener("click", (e) => {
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

    const prevLeft = leftSelect.value;
    const prevRight = rightSelect.value;

    const optionsHtml = activeSubjects
      .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`)
      .join("");

    leftSelect.innerHTML = optionsHtml;
    rightSelect.innerHTML = optionsHtml;

    const savedLeft = readStorage(STORAGE_KEYS.compareLeft, activeSubjects[0].id);
    const savedRight = readStorage(
      STORAGE_KEYS.compareRight,
      activeSubjects[1] ? activeSubjects[1].id : activeSubjects[0].id
    );

    leftSelect.value = subjectById.has(prevLeft)
      ? prevLeft
      : subjectById.has(savedLeft)
      ? savedLeft
      : activeSubjects[0].id;
    rightSelect.value = subjectById.has(prevRight)
      ? prevRight
      : subjectById.has(savedRight)
      ? savedRight
      : activeSubjects[1].id;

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
    renderPinnedDeadlines();
    renderWeeklyGrid();
    renderMonthlyGrid();
    renderDirectDeadlines();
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

    // Deadline form fields
    const dlForm = document.getElementById("form-add-deadline");
    const dlTitleInput = document.getElementById("add-dl-title");
    const dlSubjSelect = document.getElementById("add-dl-subject");
    const dlTypeSelect = document.getElementById("add-dl-type");
    const dlDateInput = document.getElementById("add-dl-date");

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

    // Save Tab 2: Deadline / Exam
    if (dlForm) {
      dlForm.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();

        const title = dlTitleInput.value.trim();
        const dueDate = dlDateInput.value;
        const subjectId = dlSubjSelect.value || null;
        const type = dlTypeSelect.value;

        if (!title) {
          showError("Please enter a deadline or exam title.");
          return;
        }
        if (!dueDate) {
          showError("Please choose a due date.");
          return;
        }

        customEntries.deadlines.push({
          id: slugifyId("dl", title),
          title,
          subjectId,
          dueDate,
          time: type === "Exam" ? "09:30 AM" : "11:59 PM",
          type,
          weight: type
        });

        writeStorage(STORAGE_KEYS.customEntries, JSON.stringify(customEntries));

        dlTitleInput.value = "";
        refreshAllViews();
        closeModal();
      });
    }

    // Save Tab 3: Class / Extracurricular
    if (schedForm) {
      schedForm.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();

        const title = schedTitleInput.value.trim();
        const category = schedCatSelect.value;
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

        customEntries.scheduleItems.push({
          dayKey,
          category,
          time: `${start}–${end}`,
          title,
          subjectId: null,
          meta: category === "lecture" ? "Custom Class" : "Custom Club"
        });

        writeStorage(STORAGE_KEYS.customEntries, JSON.stringify(customEntries));

        if (!activeCategories.has(category)) {
          activeCategories.add(category);
          writeStorage(STORAGE_KEYS.categories, JSON.stringify(Array.from(activeCategories)));
          const chip = document.querySelector(`#weekly-legend .legend-chip[data-cat="${category}"]`);
          if (chip) chip.classList.add("active");
        }

        schedTitleInput.value = "";
        refreshAllViews();
        closeModal();
      });
    }
  }

  async function syncFromBackend() {
    try {
      const res = await fetch("/api/state");
      if (!res.ok) return;
      const data = await res.json();

      serverState = {
        subjects: Array.isArray(data.subjects) ? data.subjects : [],
        topics: Array.isArray(data.topics) ? data.topics : [],
        deadlines: Array.isArray(data.deadlines) ? data.deadlines : [],
        scheduleItems: Array.isArray(data.scheduleItems) ? data.scheduleItems : []
      };

      // Ensure any newly synced subjects from Neon are enabled in graph filters
      for (const s of serverState.subjects) {
        if (s.id && !activeGraphGroups.has(s.id)) {
          activeGraphGroups.add(s.id);
        }
      }

      // Sync completion state from backend deadlines
      for (const dl of serverState.deadlines) {
        if (dl.completed && dl.id) {
          completedDeadlineIds.add(dl.id);
        }
      }

      refreshAllViews();
    } catch {
      // Offline / file:// fallback: keep local data.js + localStorage seamlessly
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
    syncFromBackend();
  });
})();
