/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Offline metadata clean-up: the part of "fix my tags and details" that needs no
 * AI and no network, so it works for everyone, always.
 *
 * It only normalises what is already there (tag spelling and casing, a
 * difficulty written as "basic" or "school") and derives a missing topic from
 * the tags. It never invents tags, never touches a record the person edited by
 * hand, and never lowers information: a problem with no tags stays untagged and
 * is left to the background fetch or the AI audit.
 */

import { normalizeTag, resolvePrimaryTopic } from "./topic-resolver.js";
import { normalizeDifficulty } from "./difficulty-map.js";

const CANONICAL = new Set(["Easy", "Medium", "Hard"]);

/**
 * @param {object} p a problem record
 * @param {{ difficultyMap?: Record<string,string>, tagMap?: Record<string,string> }} [opts]
 * @returns {Partial<object>|null} the fields to change, or null when nothing needs it
 */
export function tidyProblem(p, opts = {}) {
  if (!p || p.manuallyEdited) return null;
  const patch = {};

  if (Array.isArray(p.tags) && p.tags.length) {
    const seen = new Set();
    const tags = [];
    for (const t of p.tags) {
      const n = normalizeTag(t, opts.tagMap || {}) || String(t || "").trim();
      if (n && !seen.has(n.toLowerCase())) {
        seen.add(n.toLowerCase());
        tags.push(n);
      }
    }
    if (tags.length && tags.join("\u0000") !== p.tags.join("\u0000")) patch.tags = tags;
  }

  const tagsNow = patch.tags || p.tags || [];
  if (!p.topic && tagsNow.length) {
    const topic = resolvePrimaryTopic(tagsNow, null, opts.tagMap || {});
    if (topic && topic !== "Untagged") patch.topic = topic;
  }

  if (!CANONICAL.has(p.difficulty) && p.difficulty) {
    const d = normalizeDifficulty(p.difficulty, opts.difficultyMap || {});
    if (CANONICAL.has(d)) patch.difficulty = d;
  }

  return Object.keys(patch).length ? patch : null;
}

/** @returns {Array<{ problem: object, patch: object }>} */
export function planTidy(problems, opts = {}) {
  const out = [];
  for (const problem of problems || []) {
    const patch = tidyProblem(problem, opts);
    if (patch) out.push({ problem, patch });
  }
  return out;
}

/** Problems that still lack tags or a canonical difficulty after tidying: these need a fetch or the AI. */
export function stillMissing(problems, ignored = new Set()) {
  return (problems || []).filter((p) => {
    if (ignored.has(p.id)) return false;
    const noTags = !p.tags || p.tags.length === 0;
    return noTags || !CANONICAL.has(p.difficulty);
  });
}
