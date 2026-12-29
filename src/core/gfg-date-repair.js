/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Repair for GeeksForGeeks records the old profile importer stamped with the
 * import time instead of the solve time.
 *
 * The profile lists what you solved but not when, and the importer used
 * `Date.now()` to fill the gap. A whole back catalogue therefore landed on one
 * instant: dozens of records sharing the same second, which skews streaks,
 * heatmap, best day and points-per-day. A record solved live carries a real
 * submission time, so a lone timestamp is never touched.
 *
 * Pure functions only — no storage, no network — so the extension (service
 * worker) and the CLI in dev/repair-gfg-dates.js share one definition of
 * "damaged" and one definition of the fix. Callers decide whether to apply.
 */

/** How many records must share one second before it reads as an import run. */
export const MIN_CLUSTER = 3;

/** `importedAt` and `timestamp` this close together means the stamp is the import time. */
const IMPORT_WINDOW_MS = 5 * 60_000;

const isGfg = (p) => p?.platform === "geeksforgeeks" || /^gfg-/.test(String(p?.id || ""));

/** Epoch ms from either ms or seconds, or NaN. */
function toMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return n > 1e10 ? n : n * 1000;
}

/** Same slug normalisation the importer uses to match a record to a GFG date. */
function slugOf(p) {
  return String(p.titleSlug || String(p.id || "").replace(/^gfg-/, ""))
    .toLowerCase()
    .replace(/--\d+$/, "")
    .replace(/\d+$/, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Work out what the repair would change. Does not mutate its input.
 *
 * @param {Array<object>} problems every record (non-GFG ones are ignored)
 * @param {Record<string, number>} [realDates] `{slug: epochMs}` from GFG's
 *   submissions endpoint, if the caller could fetch it. Slugs are matched
 *   after the same normalisation the importer applies.
 * @returns {{ changes: Array<{id:string,title:string,from:number,to:number|null,source:"gfg"|"unknown"}>,
 *            clusters: Array<{at:number,size:number}> }}
 */
export function planGfgDateRepair(problems, realDates = {}) {
  const gfg = (problems || []).filter(isGfg);

  const bySecond = new Map();
  for (const p of gfg) {
    const ms = toMs(p.timestamp);
    if (Number.isNaN(ms)) continue;
    const sec = Math.floor(ms / 1000);
    (bySecond.get(sec) ?? bySecond.set(sec, []).get(sec)).push(p);
  }

  const dates = new Map(Object.entries(realDates).map(([s, ms]) => [slugOf({ titleSlug: s }), ms]));
  const changes = [];
  const clusters = [];
  const seen = new Set();

  const flag = (p, ms) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    const real = dates.get(slugOf(p));
    const usable = Number.isFinite(real) && real > 0 && real <= Date.now();
    changes.push({
      id: p.id,
      title: p.title || p.titleSlug || p.id,
      from: ms,
      to: usable ? real : null,
      source: usable ? "gfg" : "unknown",
    });
  };

  for (const [sec, group] of bySecond) {
    if (group.length < MIN_CLUSTER) continue;
    clusters.push({ at: sec * 1000, size: group.length });
    for (const p of group) flag(p, toMs(p.timestamp));
  }

  // Older or smaller imports: the record itself says when it was imported.
  for (const p of gfg) {
    const ms = toMs(p.timestamp);
    const imp = toMs(p.importedAt);
    if (p._importedFromProfile && !Number.isNaN(ms) && !Number.isNaN(imp)) {
      if (Math.abs(ms - imp) <= IMPORT_WINDOW_MS) flag(p, ms);
    }
  }

  return { changes, clusters };
}

/**
 * Apply one planned change to a record, returning a new record.
 * `to: null` marks the solve date unknown — the shape gamification.js already
 * counts for points but keeps off the calendar. The bogus stamp is also removed
 * from `solveHistory` so it cannot come back through the re-solve path.
 */
export function applyGfgDateChange(record, change) {
  const bogus = toMs(change.from);
  const history = Array.isArray(record.solveHistory)
    ? record.solveHistory.filter((h) => toMs(h?.timestamp ?? h) !== bogus)
    : record.solveHistory;
  const next = { ...record, timestamp: change.to, _solveDateUnknown: change.to == null };
  if (history !== undefined) next.solveHistory = history;
  if (change.to != null) delete next._solveDateUnknown;
  return next;
}
