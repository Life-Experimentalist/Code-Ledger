/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The coach: turns a ledger into "what should I do today".
 *
 * Everything here is deterministic and offline. The AI is used only for the two
 * things a table cannot do, giving a hint and explaining a mistake, and those
 * prompts are built here so the rules about them live in one place.
 *
 * The design assumes the person has been away: they once knew this, the knowledge
 * has decayed, and the fastest way back is re-solving what they already solved,
 * easiest first, before touching anything new.
 */

import { normalizeTag } from "./topic-resolver.js";

const DAY = 86_400_000;

/** Days after the last solve at which a problem is due again (an expanding schedule). */
export const REVIEW_LADDER = Object.freeze([1, 3, 7, 14, 30, 60, 120]);

/** Topics a returning candidate is expected to be able to do. Used to spot gaps. */
export const CORE_TOPICS = Object.freeze([
  "Array",
  "Hash Table",
  "Two Pointers",
  "Sliding Window",
  "Stack",
  "Binary Search",
  "Linked List",
  "Tree",
  "Heap",
  "Graph",
  "Dynamic Programming",
  "Backtracking",
  "Greedy",
]);

/** The hint ladder: each rung gives away more. The UI walks it one step at a time. */
export const HINT_LEVELS = Object.freeze([
  {
    level: 1,
    name: "Nudge",
    gives: "a question that points at the key observation, no technique named",
  },
  { level: 2, name: "Approach", gives: "the technique and why it fits, in words, no code" },
  { level: 3, name: "Outline", gives: "step-by-step pseudocode with the complexity, no real code" },
  { level: 4, name: "Solution", gives: "a full worked solution with explanation" },
]);

const stampsOf = (p) =>
  [Number(p.timestamp), ...(p.solveHistory || []).map((h) => Number(h?.timestamp ?? h))].filter(
    (t) => Number.isFinite(t) && t > 0,
  );

const topicOf = (p) =>
  normalizeTag(p.tags?.[0] || p.topic || "") || p.tags?.[0] || p.topic || "Unsorted";

/**
 * Which rung of the ladder a problem is on and when it is next due.
 * Solving it again moves it up a rung (the stamps list grows), so a problem
 * solved three times is not asked for again after a week.
 */
export function nextDue(stamps, now = Date.now()) {
  const sorted = [...stamps].sort((a, b) => a - b);
  const last = sorted[sorted.length - 1];
  const rung = Math.min(Math.max(sorted.length - 1, 0), REVIEW_LADDER.length - 1);
  const dueAt = last + REVIEW_LADDER[rung] * DAY;
  return { last, dueAt, overdueDays: Math.floor((now - dueAt) / DAY), rung, solves: sorted.length };
}

/**
 * @param {Array<object>} problems  ledger records
 * @param {{ now?: number, limit?: number }} [opts]
 */
export function coachBriefing(problems, opts = {}) {
  const now = opts.now ?? Date.now();
  const limit = opts.limit ?? 5;
  const list = (problems || []).filter((p) => p && (p.titleSlug || p.title));

  // One entry per problem: the same problem on two platforms is one thing to relearn.
  const seen = new Set();
  const unique = list.filter((p) => {
    const k = p.canonicalId || p.canonical?.id || `${p.platform}:${p.titleSlug || p.title}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const items = unique
    .map((p) => {
      const stamps = stampsOf(p);
      if (!stamps.length) return null;
      const due = nextDue(stamps, now);
      return {
        slug: p.titleSlug || p.title,
        title: p.title || p.titleSlug,
        platform: p.platform || "",
        difficulty: p.difficulty || "Unknown",
        topic: topicOf(p),
        url: p.url || "",
        ...due,
      };
    })
    .filter(Boolean);

  const lastActive = items.reduce((m, i) => Math.max(m, i.last), 0);
  const daysAway = lastActive ? Math.max(0, Math.floor((now - lastActive) / DAY)) : null;

  // Due now, most overdue first. When the person has been away a while, the easy
  // ones go first: a confidence-building warm-up, not a wall of Hards.
  const rank = { Easy: 0, Medium: 1, Hard: 2, Unknown: 1 };
  const warmUp = daysAway !== null && daysAway >= 14;
  const due = items
    .filter((i) => i.overdueDays >= 0)
    .sort((a, b) =>
      warmUp
        ? (rank[a.difficulty] ?? 1) - (rank[b.difficulty] ?? 1) || b.overdueDays - a.overdueDays
        : b.overdueDays - a.overdueDays,
    );

  // Topic health
  const topics = new Map();
  for (const i of items) {
    const t = topics.get(i.topic) || { topic: i.topic, solved: 0, hard: 0, last: 0, solves: 0 };
    t.solved += 1;
    t.solves += i.solves;
    if (i.difficulty === "Hard") t.hard += 1;
    t.last = Math.max(t.last, i.last);
    topics.set(i.topic, t);
  }
  const coreNames = new Set(CORE_TOPICS.map((t) => normalizeTag(t) || t));
  const gaps = [];
  for (const core of CORE_TOPICS) {
    const key = normalizeTag(core) || core;
    const t = topics.get(key);
    if (!t) gaps.push({ topic: core, reason: "not started", solved: 0, staleDays: null });
    else if (t.solved < 5)
      gaps.push({
        topic: core,
        reason: `only ${t.solved} solved`,
        solved: t.solved,
        staleDays: Math.floor((now - t.last) / DAY),
      });
    else if ((now - t.last) / DAY > 45)
      gaps.push({
        topic: core,
        reason: `untouched for ${Math.floor((now - t.last) / DAY)} days`,
        solved: t.solved,
        staleDays: Math.floor((now - t.last) / DAY),
      });
  }
  const rusty = [...topics.values()]
    .filter((t) => coreNames.has(t.topic) && (now - t.last) / DAY > 30 && t.solved >= 5)
    .sort((a, b) => a.last - b.last)
    .slice(0, 3)
    .map((t) => ({
      topic: t.topic,
      staleDays: Math.floor((now - t.last) / DAY),
      solved: t.solved,
    }));

  // Today's plan: at most 3 things. Re-solves first, then one step into a gap.
  const plan = [];
  for (const d of due.slice(0, 2)) {
    plan.push({
      kind: "resolve",
      title: d.title,
      slug: d.slug,
      platform: d.platform,
      url: d.url,
      why: `Solved ${Math.max(1, Math.floor((now - d.last) / DAY))} day${Math.floor((now - d.last) / DAY) <= 1 ? "" : "s"} ago. Do it again from scratch, no peeking.`,
    });
  }
  if (gaps[0]) {
    plan.push({
      kind: "learn",
      title: `One ${gaps[0].topic} problem`,
      topic: gaps[0].topic,
      why: `${gaps[0].topic}: ${gaps[0].reason}. Start with an Easy.`,
    });
  }

  return {
    daysAway,
    warmUp,
    totalProblems: items.length,
    dueCount: due.length,
    due: due.slice(0, limit),
    gaps: gaps.slice(0, 4),
    rusty,
    plan,
    message: coachMessage({ daysAway, dueCount: due.length, total: items.length, gap: gaps[0] }),
  };
}

function coachMessage({ daysAway, dueCount, total, gap }) {
  if (!total)
    return "Nothing in the ledger yet. Solve one Easy problem today and I'll take it from there.";
  if (daysAway !== null && daysAway >= 30)
    return `You have been away ${daysAway} days. That is fine. Re-solve ${Math.min(dueCount, 3) || "a few"} old problems before anything new; they come back faster than they did the first time.`;
  if (daysAway !== null && daysAway >= 7)
    return `${daysAway} days since your last solve. Start with an old Easy to get moving, then ease up.`;
  if (dueCount)
    return `${dueCount} problem${dueCount === 1 ? " is" : "s are"} due for a re-solve. Do those before anything new.`;
  if (gap) return `Nothing is due. Best use of today: ${gap.topic} (${gap.reason}).`;
  return "You are on top of it. Pick something one level harder than usual.";
}

/** The system prompt for hints. Shared so the page card and the library behave the same. */
export function coachSystemPrompt() {
  return `You are a patient DSA coach for someone returning to practice after a long break. They have forgotten details, not how to think. Never shame, never lecture. Give exactly the amount of help asked for and no more. If asked for a hint, do not reveal the full solution. Keep answers under 150 words unless a full solution is requested. Plain text and short code blocks only.`;
}

/**
 * @param {{ title: string, difficulty?: string, topic?: string, platform?: string, code?: string }} problem
 * @param {number} level 1-4, see HINT_LEVELS
 */
export function buildHintPrompt(problem, level = 1) {
  const l = HINT_LEVELS[Math.min(Math.max(Math.round(level), 1), 4) - 1];
  const code = String(problem.code || "").slice(0, 4000);
  return `${coachSystemPrompt()}

Problem: "${String(problem.title || "").slice(0, 120)}"${problem.difficulty ? ` (${problem.difficulty})` : ""}${problem.topic ? `, topic: ${problem.topic}` : ""}${problem.platform ? `, on ${problem.platform}` : ""}.
${code ? `Their current attempt:\n${code}\n` : "They have not written anything yet.\n"}
Hint level ${l.level} of 4, "${l.name}". Give: ${l.gives}.
${l.level < 4 ? "Do not write the final solution." : ""}`;
}
