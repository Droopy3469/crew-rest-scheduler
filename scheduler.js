// Heavy-Crew Rest Break Scheduler — pure scheduling math (no DOM, no Date side effects).
// All times are UTC. Internally: minutes since 00:00Z (0..1439) and whole seconds since 00:00Z.

export const DAY_MIN = 1440;
export const DAY_SEC = 86400;
export const MIN_BUFFER = 0;
export const MAX_BUFFER = 10;
export const DEFAULT_BUFFER = 10;
export const MIN_SHORT = 90;
export const MAX_SHORT = 180;
export const SHORT_STEP = 5;
export const DEFAULT_SHORT = 120;

export const MODES = Object.freeze({
  p3: { id: 'p3', name: '3-Pilot Standard', slots: 3 },
  p4: { id: 'p4', name: '4-Pilot Standard', slots: 2 },
  split: { id: 'split', name: '4-Pilot Split', slots: 4 },
});

const pad2 = (n) => String(n).padStart(2, '0');
const mod = (a, n) => ((a % n) + n) % n;

/* ---------- parsing / formatting ---------- */

/** Parse "1845", "18:45", "18:45Z", "1:30z", "930" -> minutes since 00:00Z, or null if invalid. */
export function parseUtcTime(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().toUpperCase().replace(/Z$/, '').trim();
  const m = /^(\d{1,2}):?(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Minutes (any integer, wraps at 24 h) -> "HH:MMZ". */
export function formatUtc(minutes) {
  const t = mod(Math.round(minutes), DAY_MIN);
  return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60) + 'Z';
}

/** Whole seconds since 00:00Z -> "HH:MM:SSZ". */
export function formatClock(seconds) {
  const t = mod(Math.floor(seconds), DAY_SEC);
  return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor((t % 3600) / 60)) + ':' + pad2(t % 60) + 'Z';
}

/** Minutes -> "10h 30m", "2h 00m", "45m". */
export function formatDuration(minutes) {
  const t = Math.max(0, Math.round(minutes));
  const h = Math.floor(t / 60);
  const m = t % 60;
  return h > 0 ? h + 'h ' + pad2(m) + 'm' : m + 'm';
}

/** Seconds -> "HH:MM:SS" (hours may exceed 24 is not expected; clamps at 0). */
export function formatHMS(seconds) {
  const t = Math.max(0, Math.floor(seconds));
  return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor((t % 3600) / 60)) + ':' + pad2(t % 60);
}

/** Seconds -> "MM:SS". */
export function formatMS(seconds) {
  const t = Math.max(0, Math.floor(seconds));
  return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60);
}

/** Minutes -> "1:30" (short-break preset label). */
export function formatHM(minutes) {
  return Math.floor(minutes / 60) + ':' + pad2(minutes % 60);
}

/** Whole seconds since 00:00Z for a Date (or epoch ms). */
export function utcSecondsOfDay(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

/* ---------- clamps ---------- */

export function clampBuffer(b) {
  const n = Math.round(Number(b));
  if (!Number.isFinite(n)) return DEFAULT_BUFFER;
  return Math.min(MAX_BUFFER, Math.max(MIN_BUFFER, n));
}

/** Clamp to 90..180 and snap to the 5-minute step. */
export function clampShort(s) {
  const n = Number(s);
  if (!Number.isFinite(n)) return DEFAULT_SHORT;
  const snapped = Math.round(n / SHORT_STEP) * SHORT_STEP;
  return Math.min(MAX_SHORT, Math.max(MIN_SHORT, snapped));
}

/* ---------- window ---------- */

/**
 * Rest window from Start/End (minutes since 00:00Z).
 * End < Start rolls over midnight (+24 h). End === Start is rejected.
 */
export function computeWindow(start, end) {
  const ok = (v) => Number.isInteger(v) && v >= 0 && v < DAY_MIN;
  if (!ok(start) || !ok(end)) {
    return { valid: false, error: 'Enter Rest Start and Rest End as 24-hour UTC (HH:MM).' };
  }
  if (start === end) {
    return {
      valid: false,
      error: 'Rest End equals Rest Start (0m window). Set an End time different from Start.',
    };
  }
  const crossesMidnight = end < start;
  const total = crossesMidnight ? end + DAY_MIN - start : end - start;
  return { valid: true, total, crossesMidnight };
}

/** Split total into n integer parts differing by at most 1; extra minutes go to the earliest parts. */
export function splitEvenly(total, n) {
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

/* ---------- schedule ---------- */

/**
 * Build the rest schedule.
 * opts: { mode: 'p3'|'p4'|'split', start, end, buffer, shortBreak }
 * Returns { ok, errors[], warnings[], T, crossesMidnight, buffer, items[], totals[], ... }
 * items: ordered rest blocks and swap-outs, contiguous from offset 0 to T:
 *   { type:'rest'|'swap', label, tag, startOffset, endOffset, duration, start, end, startDay, endDay, restIndex }
 *   start/end = minutes since 00:00Z (wrapped); startDay/endDay = 0 or 1 (+1d past 00:00Z from window start).
 */
export function buildSchedule(opts) {
  const mode = MODES[opts && opts.mode] ? opts.mode : 'p3';
  const buffer = clampBuffer(opts ? opts.buffer : DEFAULT_BUFFER);
  const shortBreak = clampShort(opts && opts.shortBreak != null ? opts.shortBreak : DEFAULT_SHORT);
  const base = { mode, buffer, shortBreak, errors: [], warnings: [], items: [], totals: [], ok: false };

  const win = computeWindow(opts && opts.start, opts && opts.end);
  if (!win.valid) return { ...base, errors: [win.error], T: null, crossesMidnight: false, start: null, end: null };

  const T = win.total;
  const out = { ...base, T, crossesMidnight: win.crossesMidnight, start: opts.start, end: opts.end };

  /** rests: [{label, tag, duration}] in order */
  let rests;
  if (mode === 'p3') {
    const net = T - 2 * buffer;
    if (net < 3) {
      out.errors.push('Window too short for 3 pilots: needs at least ' + formatDuration(2 * buffer + 3) +
        ' with a ' + buffer + 'm swap (have ' + formatDuration(T) + ').');
      return out;
    }
    const d = splitEvenly(net, 3);
    rests = d.map((duration, i) => ({ label: 'Pilot ' + (i + 1), tag: null, who: 'Pilot ' + (i + 1), duration }));
  } else if (mode === 'p4') {
    const net = T - buffer;
    if (net < 2) {
      out.errors.push('Window too short for 2 groups: needs at least ' + formatDuration(buffer + 2) +
        ' with a ' + buffer + 'm swap (have ' + formatDuration(T) + ').');
      return out;
    }
    const d = splitEvenly(net, 2);
    rests = d.map((duration, i) => {
      const g = 'Group ' + 'AB'[i];
      return { label: g, tag: null, who: g, duration };
    });
  } else {
    const S = shortBreak;
    const pool = T - 3 * buffer - 2 * S;
    if (pool < 2) {
      out.errors.push('Window too short for split mode: needs at least ' + formatDuration(3 * buffer + 2 * S + 2) +
        ' (3 × ' + buffer + 'm swap + 2 × ' + formatDuration(S) + ' short + 2 long). Have ' + formatDuration(T) +
        '. Shorten the short break or widen the window.');
      return out;
    }
    const [longA, longB] = splitEvenly(pool, 2);
    if (Math.floor(pool / 2) < S) {
      out.warnings.push('Long break (' + formatDuration(Math.floor(pool / 2)) + ') is shorter than the short break (' +
        formatDuration(S) + '). Consider a shorter short break or a wider window.');
    }
    rests = [
      { label: 'Group A', tag: 'Short', who: 'Group A', duration: S },
      { label: 'Group B', tag: 'Short', who: 'Group B', duration: S },
      { label: 'Group A', tag: 'Long', who: 'Group A', duration: longA },
      { label: 'Group B', tag: 'Long', who: 'Group B', duration: longB },
    ];
  }

  let offset = 0;
  const startMin = opts.start;
  const push = (item) => {
    const absStart = startMin + offset;
    const absEnd = startMin + offset + item.duration;
    out.items.push({
      ...item,
      startOffset: offset,
      endOffset: offset + item.duration,
      start: mod(absStart, DAY_MIN),
      end: mod(absEnd, DAY_MIN),
      startDay: Math.floor(absStart / DAY_MIN),
      // an end exactly at 00:00Z belongs to the new day only if the item is not ending the previous day's minute 1440
      endDay: Math.floor(absEnd / DAY_MIN),
    });
    offset += item.duration;
  };
  rests.forEach((r, i) => {
    if (i > 0 && buffer > 0) {
      const next = r;
      push({ type: 'swap', label: 'Swap', tag: null, duration: buffer, nextLabel: next.label + (next.tag ? ' · ' + next.tag : ''), restIndex: null });
    }
    push({ type: 'rest', label: r.label, tag: r.tag, who: r.who, duration: r.duration, restIndex: i });
  });

  if (offset !== T) {
    // Should be impossible; guard against silent drift.
    out.errors.push('Internal error: schedule length ' + offset + 'm does not match window ' + T + 'm.');
    return out;
  }

  // Per-pilot rest totals (each group = 2 pilots resting together).
  const byWho = new Map();
  for (const it of out.items) if (it.type === 'rest') byWho.set(it.who, (byWho.get(it.who) || 0) + it.duration);
  out.totals = [...byWho.entries()].map(([label, minutes]) => ({ label, minutes }));
  out.ok = true;
  return out;
}

/* ---------- live status ---------- */

/**
 * Evaluate the schedule against the current UTC time of day.
 * nowSec: whole seconds since 00:00Z (use utcSecondsOfDay(new Date())).
 * Handles midnight rollover by working modulo 24 h relative to the window start.
 * Intervals are half-open [start, end): at the exact boundary the next item is active.
 * state: 'invalid' | 'rest' | 'swap' | 'before' | 'after'
 * Outside the window the date is unknown, so the nearer event wins: if the next Start is
 * closer than the last End was, the window is 'before' (upcoming); otherwise 'after' (complete).
 */
export function liveStatus(schedule, nowSec) {
  if (!schedule || !schedule.ok) return { state: 'invalid' };
  const totalSec = schedule.T * 60;
  const elapsed = mod(Math.floor(nowSec) - schedule.start * 60, DAY_SEC);
  if (elapsed < totalSec) {
    const idx = schedule.items.findIndex((it) => elapsed >= it.startOffset * 60 && elapsed < it.endOffset * 60);
    const item = schedule.items[idx];
    const itemElapsed = elapsed - item.startOffset * 60;
    const itemTotal = item.duration * 60;
    const next = schedule.items[idx + 1] || null;
    return {
      state: item.type === 'swap' ? 'swap' : 'rest',
      index: idx,
      item,
      next,
      elapsedSec: elapsed,
      itemElapsedSec: itemElapsed,
      remainingSec: itemTotal - itemElapsed,
      windowRemainingSec: totalSec - elapsed,
      progress: itemElapsed / itemTotal,
      nextAt: item.end,
    };
  }
  const untilStart = DAY_SEC - elapsed;
  const sinceEnd = elapsed - totalSec;
  if (untilStart <= sinceEnd) return { state: 'before', untilStartSec: untilStart };
  return { state: 'after', sinceEndSec: sinceEnd };
}
