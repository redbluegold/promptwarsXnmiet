// ==UserScript==
// @name         Typewriter Spotlight for Google Docs
// @namespace    local.typewriter.spotlight
// @version      1.0.0
// @description  Adds a moving typewriter carriage rail, upward warm spotlight cone, mechanical keystroke audio, carriage-return bell, and Zen mode to Google Docs.
// @match        https://docs.google.com/document/*
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function() {
  const css = "/* Typewriter Spotlight for Google Docs */\n\n#tw-spotlight-root {\n  position: fixed;\n  inset: 0;\n  pointer-events: none;\n  z-index: 99990;\n  opacity: 0;\n  transition: opacity 0.35s ease;\n}\n\n#tw-spotlight-root.tw-active {\n  opacity: 1;\n}\n\n#tw-spotlight-canvas {\n  position: fixed;\n  inset: 0;\n  width: 100vw;\n  height: 100vh;\n  pointer-events: none;\n}\n\n/* Horizontal typewriter rail beneath the active line */\n#tw-rail {\n  position: fixed;\n  top: 0;\n  left: 0;\n  height: 1.5px;\n  pointer-events: none;\n  background: linear-gradient(\n    90deg,\n    rgba(255, 255, 255, 0) 0%,\n    rgba(195, 200, 210, 0.45) 8%,\n    rgba(235, 238, 245, 0.78) 50%,\n    rgba(195, 200, 210, 0.45) 92%,\n    rgba(255, 255, 255, 0) 100%\n  );\n  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.5);\n  transform: translateY(-50%);\n  transition: opacity 0.25s ease;\n}\n\n/* Sliding metallic lamp carriage */\n#tw-carriage {\n  position: fixed;\n  top: 0;\n  left: 0;\n  width: 34px;\n  height: 9px;\n  margin-left: -17px;\n  margin-top: -4.5px;\n  border-radius: 999px;\n  pointer-events: none;\n  background: linear-gradient(\n    180deg,\n    #fffdf5 0%,\n    #e5e7ec 32%,\n    #9fa5b2 74%,\n    #666c78 100%\n  );\n  box-shadow:\n    0 0 14px 3px rgba(255, 238, 198, 0.72),\n    0 -3px 16px 4px rgba(255, 228, 175, 0.55),\n    0 2px 6px rgba(0, 0, 0, 0.55),\n    inset 0 1px 1px rgba(255, 255, 255, 0.95);\n  will-change: transform;\n}\n\n/* Tiny glowing filament strip on top edge of carriage */\n#tw-carriage::before {\n  content: \"\";\n  position: absolute;\n  top: -1px;\n  left: 6px;\n  right: 6px;\n  height: 2.5px;\n  border-radius: 999px;\n  background: #fff9e6;\n  box-shadow: 0 0 8px 2px rgba(255, 240, 200, 0.95);\n}\n\n/* Minimalist striker / cursor guide tick directly above the carriage */\n#tw-guide-tick {\n  position: fixed;\n  top: 0;\n  left: 0;\n  width: 10px;\n  height: 7px;\n  margin-left: -5px;\n  pointer-events: none;\n  transition: margin-top 0.055s cubic-bezier(0.22, 1, 0.36, 1);\n  will-change: transform;\n}\n\n#tw-guide-tick::before {\n  content: \"\";\n  position: absolute;\n  top: 0;\n  left: 1px;\n  right: 1px;\n  height: 1.5px;\n  background: rgba(35, 38, 44, 0.85);\n  border-radius: 1px;\n}\n\n#tw-guide-tick::after {\n  content: \"\";\n  position: absolute;\n  top: 1px;\n  left: 4.25px;\n  width: 1.5px;\n  height: 5px;\n  background: rgba(35, 38, 44, 0.85);\n  border-radius: 1px;\n}\n\n#tw-guide-tick.tw-strike {\n  margin-top: -2.5px;\n}\n\n/* Minimalist floating control HUD in top-right */\n#tw-hud {\n  position: fixed;\n  top: 12px;\n  right: 16px;\n  z-index: 99999;\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 5px 8px;\n  border-radius: 999px;\n  background: rgba(20, 24, 31, 0.72);\n  backdrop-filter: blur(10px);\n  -webkit-backdrop-filter: blur(10px);\n  border: 1px solid rgba(255, 255, 255, 0.12);\n  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.25);\n  font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif;\n  font-size: 11px;\n  color: rgba(240, 242, 247, 0.9);\n  opacity: 0.32;\n  transition: opacity 0.25s ease, transform 0.25s ease;\n  user-select: none;\n}\n\n#tw-hud:hover,\n#tw-hud.tw-hud-pinned {\n  opacity: 0.98;\n}\n\n#tw-hud button {\n  appearance: none;\n  border: none;\n  background: transparent;\n  color: rgba(235, 238, 245, 0.72);\n  padding: 4px 8px;\n  border-radius: 999px;\n  font-size: 11px;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background 0.15s ease, color 0.15s ease;\n  letter-spacing: 0.01em;\n}\n\n#tw-hud button:hover {\n  background: rgba(255, 255, 255, 0.12);\n  color: #ffffff;\n}\n\n#tw-hud button.tw-on {\n  background: rgba(255, 224, 160, 0.22);\n  color: #ffe8b8;\n}\n\n#tw-hud .tw-sep {\n  width: 1px;\n  height: 14px;\n  background: rgba(255, 255, 255, 0.14);\n}\n\n#tw-hud input[type=\"range\"] {\n  width: 54px;\n  height: 3px;\n  accent-color: #f3d299;\n  cursor: pointer;\n}\n\n/* Zen Mode: hide Google Docs chrome for pure distraction-free sheet */\nbody.tw-zen-mode #docs-chrome,\nbody.tw-zen-mode #docs-ruler-container,\nbody.tw-zen-mode .left-sidebar-container,\nbody.tw-zen-mode .docs-companion-app-switcher-container,\nbody.tw-zen-mode .companion-collapser-button-container,\nbody.tw-zen-mode .kix-appview-editor-container > .docs-explore-widget {\n  display: none !important;\n}\n\nbody.tw-zen-mode #docs-editor-container {\n  height: 100vh !important;\n  top: 0 !important;\n}\n\nbody.tw-zen-mode .kix-appview-editor {\n  height: 100vh !important;\n  background-color: #eef0f4 !important;\n}\n";
  if (typeof GM_addStyle === "function") {
    GM_addStyle(css);
  } else {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
  }
})();

(() => {
  if (window.__twSpotlightInitialized) return;
  window.__twSpotlightInitialized = true;

  const STORAGE_KEY = "tw_spotlight_prefs_v1";

  const state = {
    enabled: true,
    sound: true,
    zen: false,
    typewriterScroll: true,
    dimLevel: 0.56, // 0.25 .. 0.82
    lampX: window.innerWidth * 0.35,
    lampY: window.innerHeight * 0.65,
    targetX: window.innerWidth * 0.35,
    targetY: window.innerHeight * 0.65,
    railLeft: window.innerWidth * 0.2,
    railWidth: window.innerWidth * 0.6,
    caretHeight: 18,
    hasCaret: false,
    prevCaretX: null,
    prevCaretY: null,
    strikeTimer: null,
    lastBellAt: 0,
    lastKeyAt: 0
  };

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    if (typeof saved.enabled === "boolean") state.enabled = saved.enabled;
    if (typeof saved.sound === "boolean") state.sound = saved.sound;
    if (typeof saved.zen === "boolean") state.zen = saved.zen;
    if (typeof saved.typewriterScroll === "boolean") state.typewriterScroll = saved.typewriterScroll;
    if (typeof saved.dimLevel === "number") state.dimLevel = saved.dimLevel;
  } catch (_) {}

  function savePrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          enabled: state.enabled,
          sound: state.sound,
          zen: state.zen,
          typewriterScroll: state.typewriterScroll,
          dimLevel: state.dimLevel
        })
      );
    } catch (_) {}
  }

  // =========================================================================
  // 1. PROCEDURAL MECHANICAL TYPEWRITER AUDIO (Web Audio API — 100% Local)
  // =========================================================================
  let audioCtx = null;
  let noiseBuffer = null;

  function ensureAudio() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
      const sampleRate = audioCtx.sampleRate;
      const length = Math.floor(sampleRate * 0.5);
      noiseBuffer = audioCtx.createBuffer(1, length, sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playKeyClack(variant = "normal") {
    if (!state.enabled || !state.sound) return;
    const ctx = ensureAudio();
    if (!ctx || !noiseBuffer) return;

    const now = ctx.currentTime;
    const jitter = 0.92 + Math.random() * 0.16;

    // A) Crisp high-frequency typebar strike
    const snap = ctx.createBufferSource();
    snap.buffer = noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(
      variant === "space" ? 1050 * jitter : variant === "backspace" ? 3100 * jitter : 2450 * jitter,
      now
    );
    bp.Q.setValueAtTime(variant === "space" ? 1.4 : 2.1, now);

    const snapGain = ctx.createGain();
    const peak = variant === "space" ? 0.26 : variant === "backspace" ? 0.17 : 0.22;
    snapGain.gain.setValueAtTime(0.001, now);
    snapGain.gain.linearRampToValueAtTime(peak * jitter, now + 0.002);
    snapGain.gain.exponentialRampToValueAtTime(0.0008, now + (variant === "space" ? 0.036 : 0.022));

    snap.connect(bp);
    bp.connect(snapGain);
    snapGain.connect(ctx.destination);
    snap.start(now, Math.random() * 0.2, 0.05);

    // B) Subtle metallic click transient
    const click = ctx.createBufferSource();
    click.buffer = noiseBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(4200 * jitter, now);

    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.11 * jitter, now);
    clickGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.009);

    click.connect(hp);
    hp.connect(clickGain);
    clickGain.connect(ctx.destination);
    click.start(now, Math.random() * 0.2, 0.02);

    // C) Mechanical chassis / platen thump
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    const baseFreq = variant === "space" ? 145 : variant === "backspace" ? 210 : 185;
    osc.frequency.setValueAtTime(baseFreq * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.028);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(variant === "space" ? 0.17 : 0.12, now);
    oscGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.032);

    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.035);
  }

  function playCarriageReturn() {
    if (!state.enabled || !state.sound) return;
    const nowMs = performance.now();
    if (nowMs - state.lastBellAt < 180) return;
    state.lastBellAt = nowMs;

    const ctx = ensureAudio();
    if (!ctx || !noiseBuffer) return;

    const now = ctx.currentTime;

    // A) Classic typewriter brass bell ("ding!") using inharmonic metallic partials
    const partials = [
      { freq: 2180, gain: 0.16, decay: 0.68 },
      { freq: 4385, gain: 0.075, decay: 0.42 },
      { freq: 6610, gain: 0.035, decay: 0.24 }
    ];

    for (const p of partials) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(p.freq, now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(p.gain, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0006, now + p.decay);

      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + p.decay + 0.02);
    }

    // B) Quick carriage slide / ratchet zip
    for (let i = 0; i < 4; i++) {
      const t = now + 0.045 + i * 0.022;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1600 + i * 260, t);
      bp.Q.setValueAtTime(2.5, t);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.075, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.018);

      src.connect(bp);
      bp.connect(g);
      g.connect(ctx.destination);
      src.start(t, Math.random() * 0.2, 0.025);
    }
  }

  // =========================================================================
  // 2. OVERLAY DOM + CANVAS SETUP
  // =========================================================================
  const root = document.createElement("div");
  root.id = "tw-spotlight-root";

  const canvas = document.createElement("canvas");
  canvas.id = "tw-spotlight-canvas";

  const railEl = document.createElement("div");
  railEl.id = "tw-rail";

  const carriageEl = document.createElement("div");
  carriageEl.id = "tw-carriage";

  const guideTickEl = document.createElement("div");
  guideTickEl.id = "tw-guide-tick";

  root.appendChild(canvas);
  root.appendChild(railEl);
  root.appendChild(carriageEl);
  root.appendChild(guideTickEl);
  document.documentElement.appendChild(root);

  const ctx2d = canvas.getContext("2d");

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeCanvas();
  window.addEventListener("resize", resizeCanvas);

  // Floating minimalist HUD
  const hud = document.createElement("div");
  hud.id = "tw-hud";
  hud.innerHTML = `
    <button id="tw-btn-spotlight" title="Toggle Spotlight (Alt+Shift+L)">Lamp</button>
    <button id="tw-btn-zen" title="Toggle Zen Mode (Alt+Shift+Z)">Zen</button>
    <button id="tw-btn-sound" title="Toggle Typewriter Audio">Sound</button>
    <button id="tw-btn-scroll" title="Keep active line near lower third">TypeScroll</button>
    <span class="tw-sep"></span>
    <input id="tw-dim-slider" type="range" min="25" max="82" step="1" title="Ambient darkness" />
  `;
  document.documentElement.appendChild(hud);

  const btnSpotlight = hud.querySelector("#tw-btn-spotlight");
  const btnZen = hud.querySelector("#tw-btn-zen");
  const btnSound = hud.querySelector("#tw-btn-sound");
  const btnScroll = hud.querySelector("#tw-btn-scroll");
  const dimSlider = hud.querySelector("#tw-dim-slider");

  function syncUI() {
    root.classList.toggle("tw-active", state.enabled);
    document.body.classList.toggle("tw-zen-mode", state.zen);
    btnSpotlight.classList.toggle("tw-on", state.enabled);
    btnZen.classList.toggle("tw-on", state.zen);
    btnSound.classList.toggle("tw-on", state.sound);
    btnScroll.classList.toggle("tw-on", state.typewriterScroll);
    dimSlider.value = String(Math.round(state.dimLevel * 100));
  }

  btnSpotlight.addEventListener("click", () => {
    state.enabled = !state.enabled;
    syncUI();
    savePrefs();
  });

  btnZen.addEventListener("click", () => {
    state.zen = !state.zen;
    syncUI();
    savePrefs();
    window.dispatchEvent(new Event("resize"));
  });

  btnSound.addEventListener("click", () => {
    state.sound = !state.sound;
    if (state.sound) ensureAudio();
    syncUI();
    savePrefs();
  });

  btnScroll.addEventListener("click", () => {
    state.typewriterScroll = !state.typewriterScroll;
    syncUI();
    savePrefs();
  });

  dimSlider.addEventListener("input", (e) => {
    state.dimLevel = Number(e.target.value) / 100;
    savePrefs();
  });

  syncUI();

  // =========================================================================
  // 3. GOOGLE DOCS CARET & PAGE BOUNDARY TRACKING
  // =========================================================================
  function getOwnCaretRect() {
    const cursors = document.querySelectorAll(".kix-cursor");
    for (const cursor of cursors) {
      const nameBadge = cursor.querySelector(".kix-cursor-name");
      const isCollaborator = nameBadge && nameBadge.textContent && nameBadge.textContent.trim().length > 0;
      if (isCollaborator) continue;

      const caret = cursor.querySelector(".kix-cursor-caret");
      if (!caret) continue;
      const rect = caret.getBoundingClientRect();
      if (rect.height > 2 && rect.left > 0 && rect.top > 0 && rect.top < window.innerHeight) {
        return rect;
      }
    }

    const fallback = document.querySelector(".kix-cursor-caret");
    if (fallback) {
      const rect = fallback.getBoundingClientRect();
      if (rect.height > 2 && rect.left > 0 && rect.top > 0 && rect.top < window.innerHeight) {
        return rect;
      }
    }
    return null;
  }

  function getRailBounds(caretRect) {
    const pages = document.querySelectorAll(".kix-page-paginated");
    for (const page of pages) {
      const r = page.getBoundingClientRect();
      if (caretRect.top >= r.top - 40 && caretRect.bottom <= r.bottom + 40 && r.width > 200) {
        return { left: r.left + 32, width: Math.max(240, r.width - 64) };
      }
    }
    const editor = document.querySelector(".kix-appview-editor");
    if (editor) {
      const r = editor.getBoundingClientRect();
      const targetWidth = Math.min(820, r.width - 80);
      return { left: r.left + (r.width - targetWidth) / 2, width: targetWidth };
    }
    return { left: window.innerWidth * 0.18, width: window.innerWidth * 0.64 };
  }

  function triggerGuideStrike() {
    guideTickEl.classList.add("tw-strike");
    if (state.strikeTimer) clearTimeout(state.strikeTimer);
    state.strikeTimer = setTimeout(() => {
      guideTickEl.classList.remove("tw-strike");
    }, 55);
  }

  function applyTypewriterScroll(caretRect) {
    if (!state.enabled || !state.typewriterScroll) return;
    const scroller = document.querySelector(".kix-appview-editor");
    if (!scroller) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const desiredY = scrollerRect.top + scrollerRect.height * 0.72;
    const delta = caretRect.bottom - desiredY;

    if (Math.abs(delta) > 12) {
      const nextTop = Math.max(0, scroller.scrollTop + delta);
      if (Math.abs(nextTop - scroller.scrollTop) > 4) {
        scroller.scrollTo({ top: nextTop, behavior: "smooth" });
      }
    }
  }

  // =========================================================================
  // 4. KEYSTROKE CAPTURE (BOTH MAIN DOCUMENT & DOCS TEXT-EVENT IFRAME)
  // =========================================================================
  const attachedDocs = new WeakSet();

  function handleKeyDown(e) {
    if (e.altKey && e.shiftKey && (e.key === "L" || e.key === "l")) {
      e.preventDefault();
      state.enabled = !state.enabled;
      syncUI();
      savePrefs();
      return;
    }
    if (e.altKey && e.shiftKey && (e.key === "Z" || e.key === "z")) {
      e.preventDefault();
      state.zen = !state.zen;
      syncUI();
      savePrefs();
      window.dispatchEvent(new Event("resize"));
      return;
    }

    if (!state.enabled) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const now = performance.now();
    if (now - state.lastKeyAt < 14) return;
    state.lastKeyAt = now;

    const key = e.key;
    if (key === "Enter") {
      playCarriageReturn();
      triggerGuideStrike();
      setTimeout(() => {
        const rect = getOwnCaretRect();
        if (rect) applyTypewriterScroll(rect);
      }, 45);
    } else if (key === " ") {
      playKeyClack("space");
      triggerGuideStrike();
    } else if (key === "Backspace" || key === "Delete") {
      playKeyClack("backspace");
      triggerGuideStrike();
    } else if (key.length === 1 || key === "Tab") {
      playKeyClack("normal");
      triggerGuideStrike();
    }
  }

  function attachKeyListeners() {
    if (!attachedDocs.has(document)) {
      document.addEventListener("keydown", handleKeyDown, true);
      attachedDocs.add(document);
    }

    const iframe = document.querySelector("iframe.docs-texteventtarget-iframe");
    if (iframe) {
      try {
        const iDoc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
        if (iDoc && !attachedDocs.has(iDoc)) {
          iDoc.addEventListener("keydown", handleKeyDown, true);
          attachedDocs.add(iDoc);
        }
      } catch (_) {}
    }
  }

  attachKeyListeners();
  const domObserver = new MutationObserver(() => attachKeyListeners());
  domObserver.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true
  });

  // =========================================================================
  // 5. 60FPS FEATHERED SPOTLIGHT CONE + CARRIAGE ANIMATION LOOP
  // =========================================================================
  function renderSpotlight() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx2d.clearRect(0, 0, w, h);

    if (!state.enabled) return;

    const caretRect = getOwnCaretRect();
    if (caretRect) {
      const nextX = caretRect.left;
      const nextY = caretRect.bottom + 14;
      state.caretHeight = caretRect.height;

      // Automatic line-wrap carriage return detection
      if (
        state.prevCaretX !== null &&
        state.prevCaretY !== null &&
        state.prevCaretX - nextX > 160 &&
        nextY - state.prevCaretY > caretRect.height * 0.55 &&
        nextY - state.prevCaretY < caretRect.height * 2.5
      ) {
        playCarriageReturn();
        applyTypewriterScroll(caretRect);
      }

      state.prevCaretX = nextX;
      state.prevCaretY = nextY;

      if (!state.hasCaret) {
        state.lampX = nextX;
        state.lampY = nextY;
        state.hasCaret = true;
      }

      state.targetX = nextX;
      state.targetY = nextY;

      const bounds = getRailBounds(caretRect);
      state.railLeft = bounds.left;
      state.railWidth = bounds.width;
    }

    const dx = state.targetX - state.lampX;
    const dy = state.targetY - state.lampY;
    const easeX = Math.abs(dx) > 120 ? 0.24 : 0.34;
    const easeY = 0.22;

    state.lampX += dx * easeX;
    state.lampY += dy * easeY;

    const lx = state.lampX;
    const ly = state.lampY;
    const dim = state.dimLevel;

    // --- Layer 1: Cool twilight ambient shadow (darker below the rail) ---
    const upperDim = dim * 0.88;
    const lowerDim = Math.min(0.88, dim * 1.16);

    ctx2d.globalCompositeOperation = "source-over";
    ctx2d.filter = "none";
    ctx2d.fillStyle = `rgba(14, 19, 28, ${upperDim.toFixed(3)})`;
    ctx2d.fillRect(0, 0, w, Math.max(0, ly));

    ctx2d.fillStyle = `rgba(10, 14, 22, ${lowerDim.toFixed(3)})`;
    ctx2d.fillRect(0, Math.max(0, ly), w, Math.max(0, h - ly));

    // --- Layer 2: Soft-feathered upward beam cutout (keeps Docs text razor sharp) ---
    const beamHeight = Math.max(460, h * 0.72);
    const spreadX = beamHeight * 1.15;

    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(0, 0, w, ly + 4);
    ctx2d.clip();

    ctx2d.globalCompositeOperation = "destination-out";
    ctx2d.filter = "blur(28px)";

    const coneGrad = ctx2d.createRadialGradient(lx, ly - 4, 8, lx, ly - beamHeight * 0.22, beamHeight * 0.92);
    coneGrad.addColorStop(0.0, "rgba(0, 0, 0, 1)");
    coneGrad.addColorStop(0.35, "rgba(0, 0, 0, 0.96)");
    coneGrad.addColorStop(0.65, "rgba(0, 0, 0, 0.54)");
    coneGrad.addColorStop(0.88, "rgba(0, 0, 0, 0.14)");
    coneGrad.addColorStop(1.0, "rgba(0, 0, 0, 0)");

    ctx2d.fillStyle = coneGrad;
    ctx2d.beginPath();
    ctx2d.moveTo(lx - 20, ly + 8);
    ctx2d.lineTo(lx - spreadX, ly - beamHeight);
    ctx2d.lineTo(lx + spreadX, ly - beamHeight);
    ctx2d.lineTo(lx + 20, ly + 8);
    ctx2d.closePath();
    ctx2d.fill();

    // Close-range bright pool directly illuminating the active words
    ctx2d.filter = "blur(12px)";
    const nearPool = ctx2d.createRadialGradient(lx, ly - 16, 8, lx, ly - 24, 240);
    nearPool.addColorStop(0.0, "rgba(0, 0, 0, 1)");
    nearPool.addColorStop(0.5, "rgba(0, 0, 0, 0.85)");
    nearPool.addColorStop(0.85, "rgba(0, 0, 0, 0.25)");
    nearPool.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    ctx2d.fillStyle = nearPool;
    ctx2d.beginPath();
    ctx2d.arc(lx, ly - 24, 240, 0, Math.PI * 2);
    ctx2d.fill();

    ctx2d.restore();

    // --- Layer 3: Subtle warm incandescent amber wash inside the beam ---
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(0, 0, w, ly + 3);
    ctx2d.clip();

    ctx2d.globalCompositeOperation = "source-over";
    ctx2d.filter = "blur(22px)";
    const warmGlow = ctx2d.createRadialGradient(lx, ly - 6, 4, lx, ly - 115, 380);
    warmGlow.addColorStop(0.0, "rgba(255, 236, 186, 0.25)");
    warmGlow.addColorStop(0.38, "rgba(255, 214, 140, 0.12)");
    warmGlow.addColorStop(0.76, "rgba(245, 195, 115, 0.04)");
    warmGlow.addColorStop(1.0, "rgba(245, 195, 115, 0)");

    ctx2d.fillStyle = warmGlow;
    ctx2d.beginPath();
    ctx2d.moveTo(lx - 20, ly + 6);
    ctx2d.lineTo(lx - spreadX * 0.9, ly - beamHeight * 0.9);
    ctx2d.lineTo(lx + spreadX * 0.9, ly - beamHeight * 0.9);
    ctx2d.lineTo(lx + 20, ly + 6);
    ctx2d.closePath();
    ctx2d.fill();
    ctx2d.restore();

    // --- Update DOM rail, sliding carriage & guide tick ---
    railEl.style.left = `${state.railLeft}px`;
    railEl.style.width = `${state.railWidth}px`;
    railEl.style.top = `${ly}px`;

    carriageEl.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
    guideTickEl.style.transform = `translate3d(${lx}px, ${ly - 13}px, 0)`;
  }

  function loop() {
    renderSpotlight();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();

