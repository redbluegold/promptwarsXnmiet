const API_BASE = "https://promptwarsxnmiet.vercel.app";

async function syncBadgeFromStorage() {
  const { pendingConflicts = [] } = await chrome.storage.local.get(["pendingConflicts"]);
  const count = Array.isArray(pendingConflicts) ? pendingConflicts.length : 0;
  await chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
  if (count > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "studyos-scan-poster",
    title: "Scan poster to StudyOS",
    contexts: ["image"]
  });
  syncBadgeFromStorage();
});

chrome.runtime.onStartup.addListener(() => {
  syncBadgeFromStorage();
});

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function notifyConflictOrSuccess(result) {
  const conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
  const events = Array.isArray(result.events) ? result.events : [];

  if (conflicts.length > 0) {
    const first = conflicts[0];
    const { pendingConflicts = [] } = await chrome.storage.local.get(["pendingConflicts"]);
    const updated = [...pendingConflicts, ...conflicts];
    await chrome.storage.local.set({ pendingConflicts: updated });
    await syncBadgeFromStorage();

    const notifId = `studyos_conflict_${Date.now()}`;
    await chrome.storage.local.set({
      [`notif_${notifId}`]: {
        ids: conflicts.map((c) => c.new_id).filter(Boolean)
      }
    });

    chrome.notifications.create(notifId, {
      type: "basic",
      iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      title: "StudyOS: Added with Conflict",
      message: `${first.new_title || "New event"} (${first.date} ${first.new_time || ""}) overlaps ${first.conflict_title || "existing block"}. Kept overlapped until you review.`,
      requireInteraction: true,
      buttons: [{ title: "Open & Resolve" }, { title: "Keep Overlap" }]
    });
    return;
  }

  const msg = events.length
    ? `Added ${events[0].title} (${events[0].date}) to StudyOS.`
    : result.summary || "Synced to StudyOS.";
  chrome.notifications.create(`studyos_ok_${Date.now()}`, {
    type: "basic",
    iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    title: "StudyOS Omni-Sync",
    message: msg
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "studyos-scan-poster" || !info.srcUrl) return;

  try {
    const { linkCode = "" } = await chrome.storage.local.get(["linkCode"]);
    const resp = await fetch(info.srcUrl);
    if (!resp.ok) throw new Error("Image fetch blocked");
    const blob = await resp.blob();
    const buf = await blob.arrayBuffer();
    const b64 = arrayBufferToBase64(buf);

    const apiRes = await fetch(`${API_BASE}/api/omni-parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_base64: b64,
        mime_type: blob.type || "image/jpeg",
        link_code: linkCode,
        source_url: info.pageUrl || (tab && tab.url) || ""
      })
    });
    if (!apiRes.ok) {
      throw new Error(`API ${apiRes.status}`);
    }
    const result = await apiRes.json();
    await notifyConflictOrSuccess(result);
  } catch {
    chrome.notifications.create(`studyos_cors_${Date.now()}`, {
      type: "basic",
      iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      title: "StudyOS: Click Extension Icon",
      message: "Site blocked direct image fetch. Click the StudyOS extension icon and use 'Scan Poster / Screenshot'."
    });
  }
});

chrome.notifications.onClicked.addListener((notifId) => {
  if (notifId.startsWith("studyos_conflict_")) {
    chrome.tabs.create({ url: `${API_BASE}/?openConflicts=1` });
    chrome.notifications.clear(notifId);
  }
});

chrome.notifications.onButtonClicked.addListener(async (notifId, buttonIndex) => {
  if (!notifId.startsWith("studyos_conflict_")) return;
  if (buttonIndex === 0) {
    chrome.tabs.create({ url: `${API_BASE}/?openConflicts=1` });
    chrome.notifications.clear(notifId);
    return;
  }
  if (buttonIndex === 1) {
    const key = `notif_${notifId}`;
    const stored = await chrome.storage.local.get([key, "linkCode", "pendingConflicts"]);
    const ids = (stored[key] && stored[key].ids) || [];
    const linkCode = stored.linkCode || "";
    if (ids.length > 0) {
      try {
        await fetch(`${API_BASE}/api/acknowledge-conflict`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: linkCode, ids })
        });
      } catch {
        // Best-effort acknowledge
      }
    }
    const remaining = (stored.pendingConflicts || []).filter((c) => !ids.includes(c.new_id));
    await chrome.storage.local.set({ pendingConflicts: remaining });
    await chrome.storage.local.remove([key]);
    await syncBadgeFromStorage();
    chrome.notifications.clear(notifId);
  }
});
