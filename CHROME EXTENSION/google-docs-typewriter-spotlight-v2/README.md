# Typewriter Spotlight for Google Docs

Recreates the spotlight typewriter writing experience directly inside Google Docs:
- Moving metallic carriage lamp & horizontal rail anchored right beneath your active typing line
- Warm upward spotlight beam that keeps the active text sharp while dimming the surrounding screen
- Procedural Web Audio API mechanical typewriter clacks, spacebar thump, and brass carriage-return bell (100% offline, zero external audio files)
- Optional Typewriter Scroll (anchors your active typing line near the lower third of the screen as you write)
- Optional Zen Mode (hides Google Docs toolbars, rulers, and sidebars)

## Install in Chromium Browsers (Brave, Chrome, Edge, Arc)
1. Unzip this folder somewhere permanent (e.g., `Documents/google-docs-typewriter-spotlight`).
2. Open `chrome://extensions` (or `brave://extensions`).
3. Toggle **Developer mode** ON (top right).
4. Click **Load unpacked** and select the unzipped folder.
5. Open any Google Doc and start typing.

## Install in Firefox / LibreWolf (via Userscript)
1. Install **Violentmonkey** or **Tampermonkey**.
2. Create a new script and paste the contents of `docs-typewriter-spotlight.user.js`.
3. Open any Google Doc and start typing.

## Best Visual Match to the Reel
In Google Docs:
- Go to **File -> Page setup -> Pageless** so the page becomes one continuous sheet.
- Switch your font to **Courier Prime** or **Special Elite**.
- Click **Zen** in the top-right floating pill (or press `Alt+Shift+Z`).

## Shortcuts
- `Alt + Shift + L`: Toggle Spotlight Lamp on/off
- `Alt + Shift + Z`: Toggle Zen Mode on/off
