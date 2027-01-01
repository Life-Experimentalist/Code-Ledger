/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Merge GeeksForGeeks records that are one problem under several URL spellings
 * (`x`, `x102404`, `x--102404`, …). Pure planner + merger; the service worker
 * decides whether to apply, and previews first.
 */
import { cleanGfgSlug, gfgIdentityKey, gfgSlugsConflict } from "./gfg-utils.js";

const isGfg = (p) => p?.platform === "geeksforgeeks" || /^gfg-/.test(String(p?.id || ""));
const slugOf = (p) => String(p.titleSlug || String(p.id || "").replace(/^gfg-/, ""));
const ms = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? (n > 1e10 ? n : n * 1000) : NaN;
};

/** Higher = better survivor: has code, canonical slug, a real solve, then id order. */
function score(p) {
  const slug = slugOf(p);
  return (
    ((p.code || "").trim() ? 4 : 0) +
    (cleanGfgSlug(slug) === slug ? 2 : 0) +
    (p._importedFromProfile ? 0 : 1)
  );
}

/**
 * @param {Array<object>} problems
 * @returns {Array<{key:string, keep:string, remove:string[], ids:string[]}>}
 */
export function planGfgDuplicateMerge(problems) {
  const groups = new Map();
  for (const p of (problems || []).filter(isGfg)) {
    const key = gfgIdentityKey(slugOf(p));
    if (!key) continue;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(p);
  }
  const plans = [];
  for (const [key, g] of groups) {
    if (g.length < 2) continue;
    const sorted = [...g].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
    // Same name is not always the same problem: records whose ids disagree go
    // into separate clusters and are never folded into each other.
    const clusters = [];
    for (const p of sorted) {
      const home = clusters.find((c) => c.every((q) => !gfgSlugsConflict(slugOf(p), slugOf(q))));
      if (home) home.push(p);
      else clusters.push([p]);
    }
    for (const c of clusters) {
      if (c.length < 2) continue;
      plans.push({
        key,
        keep: c[0].id,
        remove: c.slice(1).map((p) => p.id),
        ids: c.map((p) => p.id),
      });
    }
  }
  return plans;
}

/**
 * Fold the duplicates into the survivor without losing anything the user made:
 * empty fields fill from the others, every solve moment is kept (newest becomes
 * `timestamp`, the rest `solveHistory`), notes and alternative solutions union.
 * Save the result with `Storage.saveProblem(rec, { replace: true })`.
 */
export function mergeGfgDuplicates(keep, others) {
  const all = [keep, ...others];
  const out = { ...keep, titleSlug: cleanGfgSlug(slugOf(keep)) };

  for (const f of ["code", "aiReview", "problemStatement", "difficulty", "lang"]) {
    if (!out[f] || (typeof out[f] === "string" && !out[f].trim())) {
      const donor = others.find((o) => o[f] && (typeof o[f] !== "string" || o[f].trim()));
      if (donor) out[f] = donor[f];
    }
  }
  out.tags = [...new Set(all.flatMap((p) => p.tags || []))];

  const notes = [...new Set(all.map((p) => (p.notes || "").trim()).filter(Boolean))];
  if (notes.length) out.notes = notes.join("\n\n");

  // A duplicate holding different code is another solution, not a copy: it
  // becomes an alternative on the survivor instead of being dropped.
  const alternates = others
    .filter((o) => (o.code || "").trim() && (o.code || "").trim() !== (out.code || "").trim())
    .map((o) => ({
      title: `Merged solution (${o.lang?.name || "unknown"})`,
      code: o.code,
      language: o.lang?.name || "",
      lang: o.lang || null,
      timestamp: o.timestamp || null,
      description: `Merged from duplicate record ${o.id}`,
    }));
  const seen = new Set([(out.code || "").trim()]);
  out.methods = [...all.flatMap((p) => p.methods || []), ...alternates].filter((m) => {
    const k = (m?.code || "").trim();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const stamps = [
    ...new Set(
      all
        .flatMap((p) => [p.timestamp, ...(p.solveHistory || []).map((h) => h?.timestamp ?? h)])
        .map(ms)
        .filter((n) => !Number.isNaN(n)),
    ),
  ].sort((a, b) => a - b);
  if (stamps.length) {
    out.timestamp = stamps[stamps.length - 1];
    out.solveHistory = stamps.slice(0, -1);
    delete out._solveDateUnknown;
    delete out.solveDateUnknown;
  } else {
    out.timestamp = null;
    out._solveDateUnknown = true;
    out.solveDateUnknown = true;
  }
  // The duplicates' repo folders: handing their paths to the survivor makes the
  // maintenance pass (which deletes any path a problem no longer writes) clear
  // the stale folders on the next sync, as a normal commit.
  const paths = [...new Set(all.flatMap((p) => p._committedPaths || []))];
  if (paths.length) out._committedPaths = paths;
  out.manuallyEdited = all.some((p) => p.manuallyEdited);
  return out;
}

const DAY = 86_400_000;
const empty = (v) =>
  v == null ||
  (typeof v === "string" && (!v.trim() || v === "Unknown")) ||
  (Array.isArray(v) && !v.length);

/**
 * Fold a freshly imported profile record into the one already stored for the
 * same problem. Field by field, whichever side has the detail wins; neither
 * side's work is dropped:
 *
 * - text fields (code, title, difficulty, statement, review, topic, lang):
 *   keep the existing value, fill from the import when it is missing/"Unknown"
 * - tags: union
 * - notes, methods, solve history, `_committedPaths`: untouched (import has none)
 * - date: a real GFG date beats an import stamp or "unknown"; next to a real
 *   existing solve it is kept as an earlier solve unless it is the same day.
 *   An import never supplies "now" — `incoming.timestamp` is null when GFG
 *   published no date, and null adds nothing.
 *
 * @returns {{ record: object, changed: boolean }}
 */
export function mergeIncomingGfg(existing, incoming) {
  const out = { ...existing };
  let changed = false;

  for (const f of ["code", "title", "difficulty", "problemStatement", "aiReview", "topic"]) {
    if (empty(out[f]) && !empty(incoming[f])) {
      out[f] = incoming[f];
      changed = true;
    }
  }
  if ((empty(out.lang) || out.lang?.name === "Unknown") && incoming.lang?.name !== "Unknown") {
    if (incoming.lang) {
      out.lang = incoming.lang;
      changed = true;
    }
  }
  const tags = [...new Set([...(out.tags || []), ...(incoming.tags || [])])];
  if (tags.length !== (out.tags || []).length) {
    out.tags = tags;
    changed = true;
  }

  const real = ms(incoming.timestamp);
  if (!Number.isNaN(real) && real <= Date.now()) {
    const imp = ms(existing.importedAt);
    const cur = ms(existing.timestamp);
    const curIsImportStamp =
      !Number.isNaN(cur) && !Number.isNaN(imp) && Math.abs(cur - imp) < 5 * 60_000;
    const all = [cur, ...(existing.solveHistory || []).map((h) => ms(h?.timestamp ?? h))].filter(
      (n) => !Number.isNaN(n),
    );
    if (Number.isNaN(cur) || curIsImportStamp) {
      const history = all.filter((n) => n !== cur);
      const stamps = [...new Set([...history, real])].sort((a, b) => a - b);
      out.timestamp = stamps[stamps.length - 1];
      out.solveHistory = stamps.slice(0, -1);
      delete out._solveDateUnknown;
      delete out.solveDateUnknown;
      changed = true;
    } else if (!all.some((n) => Math.abs(n - real) < DAY)) {
      const stamps = [...new Set([...all, real])].sort((a, b) => a - b);
      out.timestamp = stamps[stamps.length - 1];
      out.solveHistory = stamps.slice(0, -1);
      changed = true;
    }
  }
  return { record: out, changed };
}

/**
 * Match incoming profile records to stored ones by identity key.
 * @returns {{ updates: Array<{id:string, record:object}>, unchanged: number, added: object[] }}
 */
export function planGfgIncomingMerge(stored, incoming) {
  const byKey = new Map();
  for (const p of (stored || []).filter(isGfg)) {
    const k = gfgIdentityKey(slugOf(p));
    if (k) (byKey.get(k) ?? byKey.set(k, []).get(k)).push(p);
  }
  const updates = [];
  const added = [];
  let unchanged = 0;
  for (const inc of incoming || []) {
    // Same name with a different id is a different problem, so it is added
    // rather than merged into (and hidden behind) the stored one.
    const hit = (byKey.get(gfgIdentityKey(slugOf(inc))) || []).find(
      (p) => !gfgSlugsConflict(slugOf(p), slugOf(inc)),
    );
    if (!hit) {
      added.push(inc);
      continue;
    }
    const { record, changed } = mergeIncomingGfg(hit, inc);
    if (changed) updates.push({ id: hit.id, record });
    else unchanged++;
  }
  return { updates, unchanged, added };
}
