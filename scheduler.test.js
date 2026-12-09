import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseUtcTime, formatUtc, formatClock, formatDuration, formatHMS, formatMS, formatHM, utcSecondsOfDay,
  clampBuffer, clampShort, computeWindow, splitEvenly, buildSchedule, liveStatus,
} from './scheduler.js';

const hm = (h, m = 0) => h * 60 + m;
const rests = (s) => s.items.filter((i) => i.type === 'rest');
const swaps = (s) => s.items.filter((i) => i.type === 'swap');
const sum = (a) => a.reduce((x, y) => x + y, 0);

/* ---------------- parsing & formatting ---------------- */
test('parseUtcTime accepts HHMM, HH:MM, H:MM, trailing Z, case-insensitive', () => {
  assert.equal(parseUtcTime('1845'), hm(18, 45));
  assert.equal(parseUtcTime('18:45'), hm(18, 45));
  assert.equal(parseUtcTime('18:45Z'), hm(18, 45));
  assert.equal(parseUtcTime(' 1:30z '), hm(1, 30));
  assert.equal(parseUtcTime('930'), hm(9, 30));
  assert.equal(parseUtcTime('00:00Z'), 0);
  assert.equal(parseUtcTime('23:59'), 1439);
});
test('parseUtcTime rejects bad input', () => {
  for (const bad of ['', '24:00', '12:60', '1', '123456', 'ab:cd', '12:3', null, undefined, 1830]) {
    assert.equal(parseUtcTime(bad), null, 'should reject ' + String(bad));
  }
});
test('format helpers', () => {
  assert.equal(formatUtc(0), '00:00Z');
  assert.equal(formatUtc(hm(18, 5)), '18:05Z');
  assert.equal(formatUtc(1440 + 30), '00:30Z');
  assert.equal(formatUtc(-10), '23:50Z');
  assert.equal(formatClock(0), '00:00:00Z');
  assert.equal(formatClock(86399), '23:59:59Z');
  assert.equal(formatClock(86400 + 61), '00:01:01Z');
  assert.equal(formatDuration(630), '10h 30m');
  assert.equal(formatDuration(120), '2h 00m');
  assert.equal(formatDuration(45), '45m');
  assert.equal(formatDuration(0), '0m');
  assert.equal(formatHMS(5058), '01:24:18');
  assert.equal(formatMS(402), '06:42');
  assert.equal(formatHM(90), '1:30');
  assert.equal(formatHM(180), '3:00');
  assert.equal(utcSecondsOfDay(new Date('2026-12-09T20:18:07Z')), 20 * 3600 + 18 * 60 + 7);
});
test('clamps: buffer 0..10 integer; short 90..180 step 5', () => {
  assert.equal(clampBuffer(-3), 0);
  assert.equal(clampBuffer(99), 10);
  assert.equal(clampBuffer(4.4), 4);
  assert.equal(clampBuffer('x'), 10);
  assert.equal(clampShort(60), 90);
  assert.equal(clampShort(500), 180);
  assert.equal(clampShort(122), 120);
  assert.equal(clampShort(123), 125);
  assert.equal(clampShort(NaN), 120);
});

/* ---------------- window ---------------- */
test('computeWindow same-day, midnight rollover, equal start/end', () => {
  assert.deepEqual(computeWindow(hm(10), hm(20, 30)), { valid: true, total: 630, crossesMidnight: false });
  assert.deepEqual(computeWindow(hm(22), hm(4, 30)), { valid: true, total: 390, crossesMidnight: true });
  assert.deepEqual(computeWindow(hm(23, 59), 0), { valid: true, total: 1, crossesMidnight: true });
  const eq = computeWindow(hm(12), hm(12));
  assert.equal(eq.valid, false);
  assert.match(eq.error, /equals/i);
  assert.equal(computeWindow(null, 10).valid, false);
  assert.equal(computeWindow(10, 1440).valid, false);
});
test('splitEvenly puts remainder minutes on earliest parts', () => {
  assert.deepEqual(splitEvenly(600, 3), [200, 200, 200]);
  assert.deepEqual(splitEvenly(601, 3), [201, 200, 200]);
  assert.deepEqual(splitEvenly(602, 3), [201, 201, 200]);
  assert.deepEqual(splitEvenly(7, 2), [4, 3]);
});

/* ---------------- 3-pilot ---------------- */
test('3-pilot B=10, even split: 10:00Z-20:00Z', () => {
  const s = buildSchedule({ mode: 'p3', start: hm(10), end: hm(20), buffer: 10 });
  assert.equal(s.ok, true);
  assert.equal(s.T, 600);
  assert.deepEqual(rests(s).map((r) => r.label), ['Pilot 1', 'Pilot 2', 'Pilot 3']);
  assert.deepEqual(rests(s).map((r) => r.duration), [194, 193, 193]); // net 580 = 193*3 + 1
  assert.equal(swaps(s).length, 2);
  assert.ok(swaps(s).every((x) => x.duration === 10));
  assert.deepEqual(s.items.map((i) => [i.startOffset, i.endOffset]), [[0, 194], [194, 204], [204, 397], [397, 407], [407, 600]]);
  assert.equal(s.items.at(-1).end, hm(20)); // ends exactly at Rest End
  assert.equal(s.items[0].start, hm(10));
});
test('3-pilot remainder 0/1/2 minutes: earliest slots get +1, schedule ends exactly at End, B=0', () => {
  for (const [T, expected] of [[600, [200, 200, 200]], [601, [201, 200, 200]], [602, [201, 201, 200]]]) {
    const s = buildSchedule({ mode: 'p3', start: hm(8), end: hm(8) + T, buffer: 0 });
    assert.deepEqual(rests(s).map((r) => r.duration), expected, 'T=' + T);
    assert.equal(swaps(s).length, 0);
    assert.equal(s.items.at(-1).endOffset, T);
    assert.equal(s.items.at(-1).end, (hm(8) + T) % 1440);
  }
});
test('3-pilot: too-short window errors; minimum viable window works', () => {
  const bad = buildSchedule({ mode: 'p3', start: 0, end: 22, buffer: 10 }); // 22 < 2*10+3
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /too short/i);
  assert.equal(bad.items.length, 0);
  const min = buildSchedule({ mode: 'p3', start: 0, end: 23, buffer: 10 });
  assert.equal(min.ok, true);
  assert.deepEqual(rests(min).map((r) => r.duration), [1, 1, 1]);
});

/* ---------------- 4-pilot standard ---------------- */
test('4-pilot standard B=10: 2 groups, 1 swap, remainder to Group A', () => {
  const even = buildSchedule({ mode: 'p4', start: hm(10), end: hm(20, 10), buffer: 10 }); // T=610, net 600
  assert.deepEqual(rests(even).map((r) => [r.label, r.duration]), [['Group A', 300], ['Group B', 300]]);
  assert.equal(swaps(even).length, 1);
  const odd = buildSchedule({ mode: 'p4', start: hm(10), end: hm(20), buffer: 10 }); // net 590? T=600 net=590 -> 295/295
  assert.deepEqual(rests(odd).map((r) => r.duration), [295, 295]);
  const rem = buildSchedule({ mode: 'p4', start: hm(10), end: hm(20, 1), buffer: 10 }); // T=601 net 591
  assert.deepEqual(rests(rem).map((r) => r.duration), [296, 295]);
  assert.equal(rem.items.at(-1).endOffset, 601);
});
test('4-pilot standard B=0: no swap items, contiguous', () => {
  const s = buildSchedule({ mode: 'p4', start: hm(1), end: hm(2, 1), buffer: 0 }); // T=61
  assert.deepEqual(rests(s).map((r) => r.duration), [31, 30]);
  assert.equal(s.items.length, 2);
  assert.equal(s.items[0].endOffset, s.items[1].startOffset);
  assert.equal(buildSchedule({ mode: 'p4', start: 0, end: 11, buffer: 10 }).ok, false); // net 1 <2
  assert.equal(buildSchedule({ mode: 'p4', start: 0, end: 12, buffer: 10 }).ok, true); // net 2
});

/* ---------------- 4-pilot split ---------------- */
test('split: strict alternating order A-Short, B-Short, A-Long, B-Long with 3 swaps', () => {
  const s = buildSchedule({ mode: 'split', start: hm(10), end: hm(20), buffer: 10, shortBreak: 120 });
  assert.equal(s.ok, true);
  assert.deepEqual(rests(s).map((r) => r.label + ' ' + r.tag), ['Group A Short', 'Group B Short', 'Group A Long', 'Group B Long']);
  assert.deepEqual(s.items.map((i) => i.type), ['rest', 'swap', 'rest', 'swap', 'rest', 'swap', 'rest']);
  // pool = 600 - 30 - 240 = 330 -> L=165
  assert.deepEqual(rests(s).map((r) => r.duration), [120, 120, 165, 165]);
  assert.equal(swaps(s).length, 3);
  assert.equal(s.items.at(-1).end, hm(20));
  assert.deepEqual(s.totals, [{ label: 'Group A', minutes: 285 }, { label: 'Group B', minutes: 285 }]);
  assert.equal(s.warnings.length, 0);
});
test('split: odd long pool -> first Long gets the extra minute; totals differ by 1', () => {
  const s = buildSchedule({ mode: 'split', start: hm(10), end: hm(20, 1), buffer: 10, shortBreak: 120 }); // pool 331
  assert.deepEqual(rests(s).map((r) => r.duration), [120, 120, 166, 165]);
  assert.equal(s.items.at(-1).endOffset, 601);
  assert.equal(sum(rests(s).map((r) => r.duration)) + sum(swaps(s).map((r) => r.duration)), 601);
  assert.deepEqual(s.totals.map((t) => t.minutes), [286, 285]);
});
test('split: short range 90..180 supported, B=0 has no swaps', () => {
  for (const S of [90, 120, 150, 180]) {
    const s = buildSchedule({ mode: 'split', start: 0, end: hm(16), buffer: 0, shortBreak: S });
    assert.equal(s.ok, true);
    assert.equal(s.items.length, 4);
    assert.equal(rests(s)[0].duration, S);
    assert.equal(rests(s)[1].duration, S);
    assert.equal(rests(s)[2].duration, (960 - 2 * S) / 2);
  }
  // out-of-range short is clamped
  assert.equal(rests(buildSchedule({ mode: 'split', start: 0, end: hm(16), buffer: 0, shortBreak: 30 }))[0].duration, 90);
  assert.equal(rests(buildSchedule({ mode: 'split', start: 0, end: hm(16), buffer: 0, shortBreak: 999 }))[0].duration, 180);
});
test('split boundary: error when T-3B-2S < 2, OK exactly at 2 (L=1)', () => {
  // B=10, S=120 -> need 30 + 240 + 2 = 272
  const bad = buildSchedule({ mode: 'split', start: 0, end: 271, buffer: 10, shortBreak: 120 });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /too short/i);
  assert.match(bad.errors[0], /4h 32m/);
  assert.equal(bad.items.length, 0);
  const edge = buildSchedule({ mode: 'split', start: 0, end: 272, buffer: 10, shortBreak: 120 });
  assert.equal(edge.ok, true);
  assert.deepEqual(rests(edge).map((r) => r.duration), [120, 120, 1, 1]);
  assert.equal(edge.warnings.length, 1); // L < S
  const edge3 = buildSchedule({ mode: 'split', start: 0, end: 273, buffer: 10, shortBreak: 120 }); // pool 3
  assert.deepEqual(rests(edge3).map((r) => r.duration), [120, 120, 2, 1]);
});
test('split warning: L < S is non-blocking; L === S has no warning', () => {
  const warn = buildSchedule({ mode: 'split', start: 0, end: hm(10), buffer: 10, shortBreak: 180 }); // pool 600-30-360=210, L=105
  assert.equal(warn.ok, true);
  assert.equal(warn.warnings.length, 1);
  assert.match(warn.warnings[0], /shorter than the short break/);
  // pool = 2S exactly: T = 3*10 + 4*120 = 510 -> L = 120 = S
  const eq = buildSchedule({ mode: 'split', start: 0, end: 510, buffer: 10, shortBreak: 120 });
  assert.deepEqual(rests(eq).map((r) => r.duration), [120, 120, 120, 120]);
  assert.equal(eq.warnings.length, 0);
  // pool = 2S - 1 -> L = S-1 < S warns
  const lt = buildSchedule({ mode: 'split', start: 0, end: 509, buffer: 10, shortBreak: 120 });
  assert.equal(lt.warnings.length, 1);
});

/* ---------------- invariants / swaps ---------------- */
test('invariants: contiguous, sums to T, swaps equal B, every mode x B 0..10 x several T', () => {
  let checked = 0;
  for (const mode of ['p3', 'p4', 'split']) {
    for (let B = 0; B <= 10; B++) {
      for (const S of [90, 120, 180]) {
        for (let T = 1; T <= 1439; T += 37) {
          const start = (T * 7) % 1440;
          const end = (start + T) % 1440;
          const s = buildSchedule({ mode, start, end, buffer: B, shortBreak: S });
          if (!s.ok) { assert.equal(s.items.length, 0); continue; }
          checked++;
          assert.equal(s.T, T);
          let off = 0;
          for (const it of s.items) {
            assert.equal(it.startOffset, off);
            assert.ok(it.duration >= 1);
            off = it.endOffset;
            assert.equal(it.start, (start + it.startOffset) % 1440);
            assert.equal(it.end, (start + it.endOffset) % 1440);
          }
          assert.equal(off, T);
          assert.equal(s.items.at(-1).end, end);
          for (const w of swaps(s)) assert.equal(w.duration, B);
          assert.equal(swaps(s).length, B === 0 ? 0 : rests(s).length - 1);
          const r = rests(s).map((x) => x.duration);
          if (mode !== 'split') assert.ok(Math.max(...r) - Math.min(...r) <= 1);
        }
      }
    }
  }
  assert.ok(checked > 300, 'checked ' + checked);
});
test('invalid window yields no items and a clear message', () => {
  const s = buildSchedule({ mode: 'p3', start: hm(5), end: hm(5), buffer: 10 });
  assert.equal(s.ok, false);
  assert.match(s.errors[0], /equals/i);
  const n = buildSchedule({ mode: 'p3', start: null, end: hm(5), buffer: 10 });
  assert.equal(n.ok, false);
});

/* ---------------- midnight rollover in schedule ---------------- */
test('midnight rollover: 22:00Z -> 04:30Z split B=10 S=120', () => {
  const s = buildSchedule({ mode: 'split', start: hm(22), end: hm(4, 30), buffer: 10, shortBreak: 90 });
  assert.equal(s.T, 390);
  assert.equal(s.crossesMidnight, true);
  // pool = 390-30-180 = 180 -> L=90
  assert.deepEqual(rests(s).map((r) => r.duration), [90, 90, 90, 90]);
  const [aS, , aL, bL] = rests(s);
  assert.equal(aS.start, hm(22));
  assert.equal(aS.startDay, 0);
  assert.equal(aL.startOffset, 200);
  assert.equal(formatUtc(aL.start), '01:20Z'); // 22:00 + 3h20m
  assert.equal(aL.startDay, 1);
  assert.equal(bL.end, hm(4, 30));
  assert.equal(bL.endDay, 1);
});
test('window ending exactly 00:00Z', () => {
  const s = buildSchedule({ mode: 'p4', start: hm(18), end: 0, buffer: 0 });
  assert.equal(s.T, 360);
  assert.equal(s.crossesMidnight, true);
  assert.equal(s.items.at(-1).end, 0);
});

/* ---------------- live status ---------------- */
const sec = (h, m = 0, s = 0) => h * 3600 + m * 60 + s;
// Split, 18:30Z -> 04:30Z (T=600), B=10, S=120: A-Short 18:30-20:30, swap 20:30-20:40, B-Short 20:40-22:40,
// swap 22:40-22:50, A-Long 22:50-01:35, swap 01:35-01:45, B-Long 01:45-04:30
const SPLIT = buildSchedule({ mode: 'split', start: hm(18, 30), end: hm(4, 30), buffer: 10, shortBreak: 120 });
test('live: active rest shows label, remaining, progress, next swap time', () => {
  assert.equal(SPLIT.ok, true);
  const st = liveStatus(SPLIT, sec(19, 5, 42)); // 35m42s into A-Short, 84m18s left -> 01:24:18
  assert.equal(st.state, 'rest');
  assert.equal(st.item.label, 'Group A');
  assert.equal(st.item.tag, 'Short');
  assert.equal(st.remainingSec, 84 * 60 + 18);
  assert.equal(formatHMS(st.remainingSec), '01:24:18');
  assert.equal(formatUtc(st.nextAt), '20:30Z');
  assert.equal(st.next.type, 'swap');
  assert.ok(Math.abs(st.progress - (35 * 60 + 42) / 7200) < 1e-9);
});
test('live: boundaries are half-open — at 20:30:00 the swap is active, at 20:40:00 B-Short', () => {
  assert.equal(liveStatus(SPLIT, sec(20, 29, 59)).state, 'rest');
  const sw = liveStatus(SPLIT, sec(20, 30, 0));
  assert.equal(sw.state, 'swap');
  assert.equal(sw.remainingSec, 600);
  assert.equal(sw.next.label, 'Group B');
  assert.equal(sw.next.tag, 'Short');
  const b = liveStatus(SPLIT, sec(20, 40, 0));
  assert.equal(b.state, 'rest');
  assert.equal(b.item.label, 'Group B');
});
test('live: swap-out countdown 06:42 until next block', () => {
  const st = liveStatus(SPLIT, sec(20, 33, 18)); // 3m18s elapsed of 10m -> 6m42s left
  assert.equal(st.state, 'swap');
  assert.equal(formatMS(st.remainingSec), '06:42');
  assert.equal(st.next.label + ' · ' + st.next.tag, 'Group B · Short');
});
test('live: midnight UTC rollover mid-window (clock reads 00:xxZ, window started 18:30Z)', () => {
  const a = liveStatus(SPLIT, sec(23, 59, 59)); // A-Long (22:50-01:35)
  assert.equal(a.state, 'rest');
  assert.equal(a.item.label + a.item.tag, 'Group ALong');
  const b = liveStatus(SPLIT, sec(0, 0, 0));
  assert.equal(b.state, 'rest');
  assert.equal(b.item.label + b.item.tag, 'Group ALong');
  assert.equal(b.remainingSec, 95 * 60); // 00:00 -> 01:35
  assert.equal(formatUtc(b.nextAt), '01:35Z');
  const sw = liveStatus(SPLIT, sec(1, 40, 0));
  assert.equal(sw.state, 'swap');
  assert.equal(sw.remainingSec, 5 * 60);
  const last = liveStatus(SPLIT, sec(3, 0, 0));
  assert.equal(last.item.label + last.item.tag, 'Group BLong');
  assert.equal(last.next, null);
  assert.equal(last.windowRemainingSec, 90 * 60);
});
test('live: window start and end edges; before / after', () => {
  assert.equal(liveStatus(SPLIT, sec(18, 30, 0)).state, 'rest');
  assert.equal(liveStatus(SPLIT, sec(18, 30, 0)).elapsedSec, 0);
  assert.equal(liveStatus(SPLIT, sec(4, 29, 59)).state, 'rest');
  const after = liveStatus(SPLIT, sec(4, 30, 0)); // gap 14h: just ended -> complete
  assert.equal(after.state, 'after');
  assert.equal(after.sinceEndSec, 0);
  const before = liveStatus(SPLIT, sec(17, 47, 45)); // 42m15s before start
  assert.equal(before.state, 'before');
  assert.equal(formatHMS(before.untilStartSec), '00:42:15');
  // nearer-event rule: 3h after end -> after; 3h before start -> before
  assert.equal(liveStatus(SPLIT, sec(7, 30)).state, 'after');
  assert.equal(liveStatus(SPLIT, sec(15, 30)).state, 'before');
});
test('live: 0m buffer has no swap state; invalid schedule -> invalid', () => {
  const s = buildSchedule({ mode: 'p3', start: hm(22), end: hm(4), buffer: 0 }); // 360 -> 120 each
  for (let t = 0; t < 360; t += 7) {
    const st = liveStatus(s, ((hm(22) + t) % 1440) * 60);
    assert.equal(st.state, 'rest');
  }
  assert.equal(liveStatus(s, sec(0, 0)).item.label, 'Pilot 2'); // 22:00 + 2h = 00:00 -> Pilot 2 begins
});
test('live: 3-pilot across midnight picks Pilot 2 at 00:00Z', () => {
  const s = buildSchedule({ mode: 'p3', start: hm(22), end: hm(4), buffer: 0 });
  assert.equal(liveStatus(s, 0).item.label, 'Pilot 2');
  assert.equal(liveStatus(s, sec(23, 59, 59)).item.label, 'Pilot 1');
  assert.equal(liveStatus({ ok: false }, 0).state, 'invalid');
});
test('live: every second of a 24h-1m rollover window maps to exactly one item', () => {
  const s = buildSchedule({ mode: 'split', start: hm(23, 59), end: hm(23, 58), buffer: 7, shortBreak: 150 });
  assert.equal(s.T, 1439);
  let prev = -1;
  for (let t = 0; t < s.T * 60; t += 61) {
    const st = liveStatus(s, (hm(23, 59) * 60 + t) % 86400);
    assert.ok(st.state === 'rest' || st.state === 'swap');
    assert.ok(st.index >= prev);
    prev = st.index;
  }
});
