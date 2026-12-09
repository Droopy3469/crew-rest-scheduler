# Crew Rest Scheduler (Phase 1: offline PWA)

Heavy-crew rest break scheduler for long-haul flying. UTC, 24-hour, 100% offline once added to the iPhone Home Screen. No external requests, fonts, libraries or accounts.

## Modes
| Mode | Slots (in order) | Swap-outs | Math |
|---|---|---|---|
| 3-Pilot Standard | Pilot 1, 2, 3 | 2 (2B) | each = (T − 2B) / 3 |
| 4-Pilot Standard | Group A, Group B | 1 (B) | each = (T − B) / 2 |
| 4-Pilot Split | A·Short → B·Short → A·Long → B·Long | 3 (3B) | Short = S (90–180 min, 5-min steps, default 120); Long = floor((T − 3B − 2S) / 2) |

T = Rest End − Rest Start (End < Start rolls over midnight UTC; End = Start is rejected). B = swap-out 0–10 min (default 10).
Remainder minutes go to the earliest slot(s) so the schedule ends exactly at Rest End (3-pilot: +1m to slot 1, then 2; 4-pilot: Group A; split: first Long = A·Long).
Split errors if T − 3B − 2S < 2; warns (non-blocking) if Long < Short.

## Files
- `scheduler.js` – pure ES module: parsing/formatting, `buildSchedule`, `liveStatus` (testable in Node)
- `app.js`, `index.html`, `styles.css` – UI (themes: Amber default, Night Red, Day Dark)
- `sw.js` – cache-first service worker, pre-caches every local asset (bump `CACHE_VERSION` per release)
- `manifest.json`, `icons/` – PWA metadata and PNG icons (180/192/512)
- `scheduler.test.js` – unit tests; `verify/verify-pwa.mjs` – headless Chromium offline/PWA verification
- `screenshots/` – iPhone-viewport (390x844 @2x) captures

## Run / test
```
node --test scheduler.test.js                       # unit tests
python3 -m http.server 8080                         # serve locally, open http://localhost:8080
PLAYWRIGHT_DIR=/path/with/playwright-core node verify/verify-pwa.mjs   # needs Chrome; starts/stops its own server
```
All paths are relative, so it can be hosted at any URL path (e.g. a GitHub Pages project site). A service worker needs HTTPS (or localhost).

## Install on iPhone (once hosted)
Safari → open the URL → Share → Add to Home Screen. Launch it once online so the cache fills; after that it runs in Airplane Mode.
iOS can evict site data for rarely used web apps; open it online occasionally. The ticking clock/countdown only runs while the app is in the foreground (no locked-screen alarms in a PWA).

## Live banner rules
Intervals are half-open [start, end). Outside the window the date is unknown, so the nearer event wins: if the next Start is closer than the last End was, it shows "starts in"; otherwise "outside rest window / complete".
