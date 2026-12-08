const API_ENDPOINT = "https://promptwarsxnmiet.vercel.app/api/sync-scores";

const syncBtn = document.getElementById("sync-btn");
const statusBox = document.getElementById("status-box");
const statusDot = document.getElementById("status-dot");
const statusText = document.getElementById("status-text");

function setStatus(state, message) {
  statusBox.classList.remove("is-success", "is-error");
  statusDot.classList.remove("dot-idle", "dot-loading", "dot-success", "dot-error");

  if (state === "loading") {
    statusDot.classList.add("dot-loading");
  } else if (state === "success") {
    statusBox.classList.add("is-success");
    statusDot.classList.add("dot-success");
  } else if (state === "error") {
    statusBox.classList.add("is-error");
    statusDot.classList.add("dot-error");
  } else {
    statusDot.classList.add("dot-idle");
  }

  statusText.textContent = message;
}

/**
 * Injected into the active tab to scrape marks tables from the DOM.
 */
function scrapeMarksFromDom() {
  function parseScore(raw) {
    if (!raw) return null;
    const text = raw.replace(/\s+/g, " ").trim();

    // Handle "X/Y" or "X / Y"
    const fracMatch = text.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
    if (fracMatch) {
      const num = parseFloat(fracMatch[1]);
      const den = parseFloat(fracMatch[2]);
      if (den > 0) {
        return Math.min(100, Math.max(0, Math.round((num / den) * 100)));
      }
    }

    // Handle "42%" or "42"
    const numMatch = text.match(/(\d+(?:\.\d+)?)/);
    if (numMatch) {
      return Math.min(100, Math.max(0, Math.round(parseFloat(numMatch[1]))));
    }

    return null;
  }

  function parseDays(raw) {
    if (!raw) return 7;
    const m = raw.match(/(\d+)/);
    return m ? Math.max(1, parseInt(m[1], 10)) : 7;
  }

  const tables = Array.from(document.querySelectorAll("table"));
  const scores = [];

  for (const table of tables) {
    let rows = Array.from(table.querySelectorAll("tbody tr"));
    if (!rows.length) {
      rows = Array.from(table.querySelectorAll("tr")).filter(
        (tr) => tr.querySelectorAll("td").length >= 3
      );
    }

    for (const row of rows) {
      const cells = Array.from(row.querySelectorAll("td"));
      if (cells.length < 3) continue;

      const subject = cells[0].textContent.trim();
      const topic = cells[1].textContent.trim();
      const score = parseScore(cells[2].textContent);
      const daysToExam = cells.length >= 4 ? parseDays(cells[3].textContent) : 7;

      if (!subject || !topic || score === null) continue;

      scores.push({
        subject,
        topic,
        score,
        days_to_exam: daysToExam
      });
    }
  }

  if (scores.length > 0) {
    return { scores };
  }

  const rawText = (document.body && document.body.innerText ? document.body.innerText : "")
    .trim()
    .slice(0, 15000);

  if (!rawText) {
    return { error: "No marks table or readable text found on this page." };
  }

  return { raw_text: rawText };
}

syncBtn.addEventListener("click", async () => {
  syncBtn.disabled = true;
  setStatus("loading", "Scanning active tab for marks...");

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      throw new Error("No active browser tab detected.");
    }

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: scrapeMarksFromDom
    });

    const scraped = injectionResults && injectionResults[0] ? injectionResults[0].result : null;
    if (!scraped) {
      throw new Error("Unable to read DOM from this tab.");
    }
    if (scraped.error) {
      throw new Error(scraped.error);
    }

    const isAiFallback = Boolean(scraped.raw_text);
    setStatus(
      "loading",
      isAiFallback
        ? "Extracting marks with Gemini AI..."
        : `Syncing ${scraped.scores.length} topics to StudyOS...`
    );

    const requestBody = isAiFallback
      ? { raw_text: scraped.raw_text }
      : { scores: scraped.scores };

    const response = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Sync failed (${response.status}): ${errBody.slice(0, 80)}`);
    }

    const data = await response.json();
    const count =
      typeof data.count === "number"
        ? data.count
        : scraped.scores
        ? scraped.scores.length
        : 0;
    setStatus("success", `✓ Synced ${count} topics to StudyOS`);
  } catch (err) {
    setStatus("error", err.message || "Failed to sync scores.");
  } finally {
    syncBtn.disabled = false;
  }
});
