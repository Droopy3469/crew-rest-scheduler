import {
  MIN_BUFFER, MAX_BUFFER, DEFAULT_BUFFER, DEFAULT_SHORT, MIN_SHORT, MAX_SHORT, SHORT_STEP, MODES,
  parseUtcTime, formatUtc, formatClock, formatDuration, formatHMS, formatMS,
  clampBuffer, clampShort, computeWindow, buildSchedule, liveStatus, utcSecondsOfDay,
} from './scheduler.js';

const STORAGE_KEY = 'crewRestScheduler.v1';
const THEMES = ['amber', 'red', 'day'];
const $ = (id) => document.getElementById(id);
const el = {
  clock: $('clock'), banner: $('banner'), bannerKicker: $('bannerKicker'), bannerTitle: $('bannerTitle'),
  bannerCount: $('bannerCount'), bannerUnit: $('bannerUnit'), bannerBar: $('bannerBar'), bannerNext: $('bannerNext'),
  startInput: $('startInput'), endInput: $('endInput'), nowBtn: $('nowBtn'),
  winDuration: $('winDuration'), winBadge: $('winBadge'),
  bufferValue: $('bufferValue'), bufferMinus: $('bufferMinus'), bufferPlus: $('bufferPlus'), bufferRange: $('bufferRange'),
  splitControls: $('splitControls'), shortValue: $('shortValue'), shortMinus: $('shortMinus'), shortPlus: $('shortPlus'),
  messages: $('messages'), schedule: $('schedule'), scheduleTitle: $('scheduleTitle'), scheduleMeta: $('scheduleMeta'),
  summary: $('summary'), summaryRows: $('summaryRows'), offlineStatus: $('offlineStatus'),
};

/* ---------- state + persistence ---------- */
const state = { mode: 'p3', start: null, end: null, buffer: DEFAULT_BUFFER, shortBreak: DEFAULT_SHORT, theme: 'amber' };
let schedule = null;

function nowMinuteUtc() {
  const d = new Date();
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function loadState() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) { saved = null; }
  if (saved && typeof saved === 'object') {
    if (MODES[saved.mode]) state.mode = saved.mode;
    if (Number.isInteger(saved.start) && saved.start >= 0 && saved.start < 1440) state.start = saved.start;
    if (Number.isInteger(saved.end) && saved.end >= 0 && saved.end < 1440) state.end = saved.end;
    if (saved.buffer != null) state.buffer = clampBuffer(saved.buffer);
    if (saved.shortBreak != null) state.shortBreak = clampShort(saved.shortBreak);
    if (THEMES.includes(saved.theme)) state.theme = saved.theme;
  }
  if (state.start == null || state.end == null) {
    // first run: window starting now, 6 h long
    state.start = nowMinuteUtc();
    state.end = (state.start + 360) % 1440;
  }
}

function saveState() {
  // Only valid (parsed) values are stored; an invalid half-typed field keeps the last good value.
  try {
    const prev = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') || {};
    const out = {
      mode: state.mode,
      start: state.start != null ? state.start : prev.start,
      end: state.end != null ? state.end : prev.end,
      buffer: state.buffer,
      shortBreak: state.shortBreak,
      theme: state.theme,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
  } catch (_) { /* storage unavailable: run without persistence */ }
}

/* ---------- rendering ---------- */
function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  document.querySelectorAll('.theme-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === state.theme)));
}

function syncControls() {
  document.querySelectorAll('.mode-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
  el.bufferValue.textContent = state.buffer + 'm';
  el.bufferRange.value = String(state.buffer);
  el.bufferMinus.disabled = state.buffer <= MIN_BUFFER;
  el.bufferPlus.disabled = state.buffer >= MAX_BUFFER;
  el.splitControls.hidden = state.mode !== 'split';
  el.shortValue.textContent = formatDuration(state.shortBreak);
  el.shortMinus.disabled = state.shortBreak <= MIN_SHORT;
  el.shortPlus.disabled = state.shortBreak >= MAX_SHORT;
  document.querySelectorAll('.pill').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.min) === state.shortBreak)));
  el.startInput.setAttribute('aria-invalid', String(state.start == null));
  el.endInput.setAttribute('aria-invalid', String(state.end == null));
}

function msg(kind, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + kind;
  d.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  d.textContent = (kind === 'error' ? '⚠ ' : '△ ') + text;
  return d;
}

function timeSpan(min, day) {
  return formatUtc(min) + (day > 0 ? '<span class="d1">+1d</span>' : '');
}

function renderSchedule() {
  const s = schedule;
  const win = computeWindow(state.start, state.end);
  // window summary
  if (win.valid) {
    el.winDuration.textContent = formatDuration(win.total);
    el.winBadge.hidden = !win.crossesMidnight;
  } else {
    el.winDuration.textContent = '—';
    el.winBadge.hidden = true;
  }
  // messages
  el.messages.replaceChildren(...s.errors.map((e) => msg('error', e)), ...s.warnings.map((w) => msg('warn', w)));

  el.scheduleTitle.textContent = MODES[state.mode].name;
  el.scheduleMeta.textContent = s.ok ? formatUtc(s.start) + ' → ' + formatUtc(s.end) : '';

  const frag = document.createDocumentFragment();
  s.items.forEach((it, i) => {
    const d = document.createElement('div');
    d.dataset.index = String(i);
    if (it.type === 'swap') {
      d.className = 'swap num';
      d.innerHTML = it.duration + 'm swap · ' + timeSpan(it.start, 0) + '–' + timeSpan(it.end, it.endDay);
    } else {
      d.className = 'rest';
      const tag = it.tag ? '<span class="tag ' + it.tag.toLowerCase() + '">' + it.tag + '</span>' : '';
      d.innerHTML =
        '<div class="rest-name">' + it.label + tag + '</div>' +
        '<div class="rest-time num">' + timeSpan(it.start, it.startDay) + ' – ' + timeSpan(it.end, it.endDay) + '</div>' +
        '<div class="rest-dur num">' + formatDuration(it.duration) + '</div>' +
        '<div class="rest-state" data-role="state"></div>';
    }
    frag.appendChild(d);
  });
  el.schedule.replaceChildren(frag);

  // per-pilot totals
  if (s.ok) {
    el.summary.hidden = false;
    el.summaryRows.replaceChildren(...s.totals.map((t) => {
      const c = document.createElement('div');
      c.className = 'sum-cell';
      c.innerHTML = '<div class="sum-name"></div><div class="sum-val num"></div>';
      c.firstChild.textContent = t.label;
      c.lastChild.textContent = formatDuration(t.minutes);
      return c;
    }));
  } else {
    el.summary.hidden = true;
  }
}

function itemName(it) { return it.label + (it.tag ? ' · ' + it.tag : ''); }

function setBanner(stateName, kicker, title, count, unit, progress, nextHtml) {
  el.banner.dataset.state = stateName;
  el.bannerKicker.textContent = kicker;
  el.bannerTitle.textContent = title;
  el.bannerCount.textContent = count;
  el.bannerUnit.textContent = unit;
  el.bannerBar.style.width = progress == null ? '0%' : Math.max(0, Math.min(100, progress * 100)).toFixed(1) + '%';
  el.bannerNext.innerHTML = nextHtml || '';
}

function tick() {
  const now = new Date();
  const nowSec = utcSecondsOfDay(now);
  el.clock.textContent = formatClock(nowSec);

  const st = liveStatus(schedule, nowSec);
  const rows = el.schedule.children;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const active = st.index === i && (st.state === 'rest' || st.state === 'swap');
    r.classList.toggle('active', active);
    r.classList.toggle('done', (st.state === 'rest' || st.state === 'swap') ? i < st.index : st.state === 'after');
    const stateEl = r.querySelector('[data-role="state"]');
    if (stateEl) stateEl.textContent = active ? 'NOW' : '';
  }

  switch (st.state) {
    case 'rest': {
      const nextRest = schedule.items.slice(st.index + 1).find((x) => x.type === 'rest');
      let nxt;
      if (st.next && st.next.type === 'swap') {
        nxt = 'Swap at <b class="num">' + formatUtc(st.nextAt) + '</b> → ' + itemName(nextRest);
      } else if (st.next) {
        nxt = 'Next: <b>' + itemName(st.next) + '</b> at <b class="num">' + formatUtc(st.nextAt) + '</b>';
      } else {
        nxt = 'Last break · rest window ends <b class="num">' + formatUtc(st.nextAt) + '</b>';
      }
      setBanner('rest', 'NOW RESTING', itemName(st.item), formatHMS(st.remainingSec), 'remaining', st.progress, nxt);
      break;
    }
    case 'swap':
      setBanner('swap', 'SWAP-OUT', 'SWAP IN PROGRESS', formatMS(st.remainingSec), 'until ' + itemName(st.next), st.progress,
        'Resting crew relieved at <b class="num">' + formatUtc(st.nextAt) + '</b>');
      break;
    case 'before':
      setBanner('before', 'UPCOMING', 'Rest window starts in', formatHMS(st.untilStartSec), '',
        null, 'First break: <b>' + itemName(schedule.items[0]) + '</b> at <b class="num">' + formatUtc(schedule.start) + '</b>');
      break;
    case 'after':
      setBanner('after', 'COMPLETE', 'Outside rest window', formatHMS(st.sinceEndSec), 'since window ended', null,
        'Window was ' + formatUtc(schedule.start) + ' → ' + formatUtc(schedule.end));
      break;
    default:
      setBanner('invalid', 'LIVE', 'No active schedule', '--:--:--', '', null, 'Enter a valid Rest Start and Rest End (UTC).');
  }
}

function recompute() {
  schedule = buildSchedule(state);
  syncControls();
  renderSchedule();
  tick();
  saveState();
}

/* ---------- events ---------- */
function bindTimeInput(input, key) {
  input.addEventListener('input', () => {
    state[key] = parseUtcTime(input.value);
    recompute();
  });
  input.addEventListener('focus', () => setTimeout(() => { if (document.activeElement === input) input.select(); }, 0));
  input.addEventListener('blur', () => {
    if (state[key] != null) input.value = formatUtc(state[key]);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}
bindTimeInput(el.startInput, 'start');
bindTimeInput(el.endInput, 'end');

el.nowBtn.addEventListener('click', () => {
  state.start = nowMinuteUtc();
  el.startInput.value = formatUtc(state.start);
  recompute();
});

document.querySelectorAll('.mode-btn').forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.mode; recompute(); }));
document.querySelectorAll('.theme-btn').forEach((b) => b.addEventListener('click', () => { state.theme = b.dataset.theme; applyTheme(); saveState(); }));
document.querySelectorAll('.pill').forEach((b) => b.addEventListener('click', () => { state.shortBreak = clampShort(Number(b.dataset.min)); recompute(); }));
el.bufferMinus.addEventListener('click', () => { state.buffer = clampBuffer(state.buffer - 1); recompute(); });
el.bufferPlus.addEventListener('click', () => { state.buffer = clampBuffer(state.buffer + 1); recompute(); });
el.bufferRange.addEventListener('input', () => { state.buffer = clampBuffer(Number(el.bufferRange.value)); recompute(); });
el.shortMinus.addEventListener('click', () => { state.shortBreak = clampShort(state.shortBreak - SHORT_STEP); recompute(); });
el.shortPlus.addEventListener('click', () => { state.shortBreak = clampShort(state.shortBreak + SHORT_STEP); recompute(); });

/* ---------- boot ---------- */
loadState();
applyTheme();
el.startInput.value = state.start != null ? formatUtc(state.start) : '';
el.endInput.value = state.end != null ? formatUtc(state.end) : '';
recompute();

// 1 Hz tick aligned to the UTC second boundary; also refresh on wake from background.
(function loop() {
  setTimeout(() => { tick(); loop(); }, 1000 - (Date.now() % 1000) + 5);
})();
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

/* ---------- service worker (offline) ---------- */
if ('serviceWorker' in navigator) {
  const setOffline = (ready, text) => {
    el.offlineStatus.textContent = text;
    el.offlineStatus.classList.toggle('ready', ready);
  };
  navigator.serviceWorker.register('./sw.js', { scope: './' })
    .then(() => navigator.serviceWorker.ready)
    .then(() => setOffline(true, '✓ Offline ready'))
    .catch(() => setOffline(false, 'Offline cache unavailable'));
} else {
  el.offlineStatus.textContent = 'Offline cache unsupported here';
}
