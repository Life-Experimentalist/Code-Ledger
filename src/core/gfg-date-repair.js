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
 * GFG publishes solve dates by day, and the importer stores them as midnight
 * UTC. Several problems solved on one day therefore share a stamp exactly the
 * way an import run does, but they are real dates. `Date.now()` never lands on
 * a whole day, so a midnight stamp is never an import stamp.
 */
const isDayStamp = (m) => m % 86_400_000 === 0;

const stampsOf = (p) => [
  toMs(p.timestamp),
  ...(Array.isArray(p.solveHistory) ? p.solveHistory : []).map((h) => toMs(h?.timestamp ?? h)),
];

/**
 * Work out what the repair would change. Does not mutate its input.
 *
 * Re-solves keep older solves in `solveHistory` (Storage.saveProblem folds the
 * previous `timestamp` into it), so an import stamp can sit there rather than in
 * `timestamp`; both places are checked, and only the import stamp is removed —
 * real re-solve times are left alone.
 *
 * @param {Array<object>} problems every record (non-GFG ones are ignored)
 * @param {Record<string, number>} [realDates] `{slug: epochMs}` from GFG's
 *   submissions endpoint, if the caller could fetch it.
 * @returns {{ changes: Array<{id:string,title:string,from:number,bogus:number[],to:number|null,source:"gfg"|"unknown"}>,
 *            clusters: Array<{at:number,size:number}> }}
 */
export function planGfgDateRepair(problems, realDates = {}) {
  const gfg = (problems || []).filter(isGfg);

  // second -> records holding a stamp in that second (timestamp or history)
  const bySecond = new Map();
  for (const p of gfg) {
    const secs = new Set(
      stampsOf(p)
        .filter((m) => !Number.isNaN(m) && !isDayStamp(m))
        .map((m) => Math.floor(m / 1000)),
    );
    for (const sec of secs) (bySecond.get(sec) ?? bySecond.set(sec, []).get(sec)).push(p);
  }

  const dates = new Map(Object.entries(realDates).map(([s, ms]) => [slugOf({ titleSlug: s }), ms]));
  const clusters = [];
  const clusterSecs = new Set();
  for (const [sec, group] of bySecond) {
    if (group.length < MIN_CLUSTER) continue;
    clusters.push({ at: sec * 1000, size: group.length });
    clusterSecs.add(sec);
  }

  const changes = [];
  for (const p of gfg) {
    const imp = toMs(p.importedAt);
    const bogus = [
      ...new Set(
        stampsOf(p).filter((m) => {
          if (Number.isNaN(m) || isDayStamp(m)) return false;
          if (clusterSecs.has(Math.floor(m / 1000))) return true;
          return (
            !!p._importedFromProfile && !Number.isNaN(imp) && Math.abs(m - imp) <= IMPORT_WINDOW_MS
          );
        }),
      ),
    ];
    if (!bogus.length) continue;
    const real = dates.get(slugOf(p));
    const usable = Number.isFinite(real) && real > 0 && real <= Date.now();
    changes.push({
      id: p.id,
      title: p.title || p.titleSlug || p.id,
      from: bogus[0],
      bogus,
      to: usable ? real : null,
      source: usable ? "gfg" : "unknown",
    });
  }
  return { changes, clusters };
}

/**
 * Apply one planned change to a record, returning a new record.
 *
 * Import stamps are dropped from `timestamp` and `solveHistory`; the real GFG
 * date, if any, is added as a solve. Whatever genuine solves remain stay, the
 * newest becoming `timestamp`. If nothing is left the solve date is unknown —
 * `timestamp: null` with `_solveDateUnknown`, which gamification.js counts for
 * points but keeps off the calendar, streak and heatmap. Never "now".
 *
 * The result must be saved with `Storage.saveProblem(rec, { replace: true })`:
 * the normal save path merges the old `timestamp` back into `solveHistory`.
 */
export function applyGfgDateChange(record, change) {
  const bogus = new Set((change.bogus || [change.from]).map(toMs));
  const kept = stampsOf(record).filter((m) => !Number.isNaN(m) && !bogus.has(m));
  if (change.to != null) kept.push(toMs(change.to));
  const sorted = [...new Set(kept)].sort((a, b) => a - b);

  const next = { ...record };
  if (sorted.length) {
    next.timestamp = sorted[sorted.length - 1];
    next.solveHistory = sorted.slice(0, -1);
    delete next._solveDateUnknown;
    delete next.solveDateUnknown;
  } else {
    next.timestamp = null;
    // Both spellings: `_solveDateUnknown` is local bookkeeping and is stripped
    // from index.json on import, so the repo needs the public one to say it.
    next._solveDateUnknown = true;
    next.solveDateUnknown = true;
    if (Array.isArray(record.solveHistory)) next.solveHistory = [];
  }
  return next;
}

/**
 * The repo's index.json is the source of truth for dates. Given this device's
 * records and the repo's, work out which local GFG records still carry an
 * import-time stamp that the repo has already corrected, and return the fixed
 * records. A remote date is trusted only if the repo's own copy is not itself
 * flagged as an import stamp; a remote with no date (null / `solveDateUnknown`)
 * wins as "unknown".
 *
 * @param {Array<object>} local
 * @param {Array<object>} remote
 * @returns {Array<object>} corrected local records to save with `replace: true`
 */
export function reconcileGfgDatesFromRepo(local, remote) {
  const remoteById = new Map((remote || []).map((p) => [p.id, p]));
  const remoteBogus = new Set(planGfgDateRepair(remote || []).changes.map((c) => c.id));
  const out = [];
  for (const c of planGfgDateRepair(local).changes) {
    const r = remoteById.get(c.id);
    if (!r || remoteBogus.has(r.id)) continue;
    const rec = local.find((p) => p.id === c.id);
    const t = toMs(r.timestamp);
    const unknown = Number.isNaN(t) && (r.timestamp == null || r.solveDateUnknown);
    if (Number.isNaN(t) && !unknown) continue;
    out.push(applyGfgDateChange(rec, { ...c, to: unknown ? null : t }));
  }
  return out;
}
