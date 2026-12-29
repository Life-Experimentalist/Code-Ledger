/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Merge GeeksForGeeks records that are one problem under several URL spellings
 * (`x`, `x102404`, `x--102404`, …). Pure planner + merger; the service worker
 * decides whether to apply, and previews first.
 */
import { cleanGfgSlug, gfgIdentityKey } from "./gfg-utils.js";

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
    plans.push({
      key,
      keep: sorted[0].id,
      remove: sorted.slice(1).map((p) => p.id),
      ids: sorted.map((p) => p.id),
    });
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

  const seen = new Set();
  out.methods = all
    .flatMap((p) => p.methods || [])
    .filter((m) => {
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
  out.manuallyEdited = all.some((p) => p.manuallyEdited);
  return out;
}
