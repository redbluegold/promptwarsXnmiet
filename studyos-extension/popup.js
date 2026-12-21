const API_BASE = "https://promptwarsxnmiet.vercel.app";
const OMNI_ENDPOINT = `${API_BASE}/api/omni-parse`;

const linkCodeInput = document.getElementById("link-code-input");
const saveCodeBtn = document.getElementById("save-code-btn");
const scanPageBtn = document.getElementById("scan-page-btn");
const scanShotBtn = document.getElementById("scan-screenshot-btn");
const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const pasteTextEl = document.getElementById("paste-text");
const parseTextBtn = document.getElementById("parse-text-btn");
const statusBox = document.getElementById("status-box");
const statusDot = document.getElementById("status-dot");
const statusText = document.getElementById("status-text");
const resultPreview = document.getElementById("result-preview");

function setStatus(state, message) {
  statusBox.classList.remove("is-success", "is-error");
  statusDot.classList.remove("dot-idle", "dot-loading", "dot-success", "dot-error");
  if (state === "loading") statusDot.classList.add("dot-loading");
  else if (state === "success") {
    statusBox.classList.add("is-success");
    statusDot.classList.add("dot-success");
  } else if (state === "error") {
    statusBox.classList.add("is-error");
    statusDot.classList.add("dot-error");
  } else statusDot.classList.add("dot-idle");
  statusText.textContent = message;
}

async function getSavedCode() {
  const { linkCode = "" } = await chrome.storage.local.get(["linkCode"]);
  return String(linkCode || "").trim().toUpperCase();
}

chrome.storage.local.get(["linkCode"]).then(({ linkCode = "" }) => {
  if (linkCodeInput && linkCode) linkCodeInput.value = linkCode;
});

saveCodeBtn.addEventListener("click", async () => {
  const code = (linkCodeInput.value || "").trim().toUpperCase();
  await chrome.storage.local.set({ linkCode: code });
  setStatus("success", code ? `Saved pairing code ${code}` : "Cleared pairing code");
});

function scrapePageContent() {
  const tables = Array.from(document.querySelectorAll("table"))
    .slice(0, 8)
    .map((t) => t.outerHTML)
    .join("\n")
    .slice(0, 8000);
  const text = (document.body && document.body.innerText ? document.body.innerText : "")
    .trim()
    .slice(0, 15000);
  return { html_tables: tables, text, source_url: window.location.href };
}

async function compressDataUrl(dataUrl) {
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = dataUrl;
  });
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.82);
}

async function renderOmniResult(data) {
  const types = (data.detected_types || []).join(", ") || "general";
  const conflicts = Array.isArray(data.conflicts) ? data.conflicts : [];
  if (conflicts.length > 0) {
    const { pendingConflicts = [] } = await chrome.storage.local.get(["pendingConflicts"]);
    const updated = [...pendingConflicts, ...conflicts];
    await chrome.storage.local.set({ pendingConflicts: updated });
    await chrome.action.setBadgeText({ text: String(updated.length) });
    await chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" });
  }

  resultPreview.classList.remove("hidden");
  const conflictHtml = conflicts.length
    ? `<div class="conflict-warn">⚠ ${conflicts.length} conflict(s): ${conflicts[0].summary}</div>`
    : "";
  resultPreview.innerHTML = `
    <div class="preview-meta">Detected: <strong>${types}</strong> • ${data.provider || "AI"}</div>
    <div class="preview-summary">${data.summary || "Parsed successfully."}</div>
    ${conflictHtml}
  `;
  setStatus("success", `Synced (${types})`);
}

scanPageBtn.addEventListener("click", async () => {
  scanPageBtn.disabled = true;
  setStatus("loading", "Scanning active tab...");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error("No active tab");
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: scrapePageContent
    });
    const linkCode = await getSavedCode();
    const res = await fetch(OMNI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...result, link_code: linkCode })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await renderOmniResult(await res.json());
  } catch (err) {
    setStatus("error", err.message || "Scan failed");
  } finally {
    scanPageBtn.disabled = false;
  }
});

scanShotBtn.addEventListener("click", async () => {
  scanShotBtn.disabled = true;
  setStatus("loading", "Capturing screenshot & scanning...");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const rawDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const jpegUrl = await compressDataUrl(rawDataUrl);
    const linkCode = await getSavedCode();
    const res = await fetch(OMNI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_base64: jpegUrl,
        mime_type: "image/jpeg",
        link_code: linkCode,
        source_url: (tab && tab.url) || ""
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await renderOmniResult(await res.json());
  } catch (err) {
    setStatus("error", err.message || "Screenshot scan failed");
  } finally {
    scanShotBtn.disabled = false;
  }
});

async function handleFileUpload(file) {
  if (!file) return;
  setStatus("loading", `Parsing ${file.name}...`);
  try {
    const linkCode = await getSavedCode();
    const form = new FormData();
    form.append("file", file);
    if (linkCode) form.append("link_code", linkCode);
    const res = await fetch(OMNI_ENDPOINT, { method: "POST", body: form });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await renderOmniResult(await res.json());
  } catch (err) {
    setStatus("error", err.message || "Upload failed");
  }
}

dropZone.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  if (fileInput.files[0]) handleFileUpload(fileInput.files[0]);
  fileInput.value = "";
});
dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("is-dragover");
});
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("is-dragover"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("is-dragover");
  if (e.dataTransfer.files[0]) handleFileUpload(e.dataTransfer.files[0]);
});

parseTextBtn.addEventListener("click", async () => {
  const text = (pasteTextEl.value || "").trim();
  if (!text) return setStatus("error", "Paste some text first");
  parseTextBtn.disabled = true;
  setStatus("loading", "Parsing pasted text...");
  try {
    const linkCode = await getSavedCode();
    const res = await fetch(OMNI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, link_code: linkCode })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    pasteTextEl.value = "";
    await renderOmniResult(await res.json());
  } catch (err) {
    setStatus("error", err.message || "Parse failed");
  } finally {
    parseTextBtn.disabled = false;
  }
});
