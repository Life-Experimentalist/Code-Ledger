import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { coachBriefing, nextDue, buildHintPrompt, HINT_LEVELS } from "../src/core/coach.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 10);
const p = (slug, daysAgo, extra = {}) => ({
  titleSlug: slug,
  title: slug,
  difficulty: "Easy",
  tags: ["Array"],
  timestamp: NOW - daysAgo * DAY,
  ...extra,
});

describe("coach", () => {
  test("a problem solved long ago is due, a fresh one is not", () => {
    const b = coachBriefing([p("two-sum", 150), p("fresh", 0)], { now: NOW });
    assert.deepEqual(
      b.due.map((d) => d.slug),
      ["two-sum"],
    );
  });

  test("a re-solve moves the problem up the ladder", () => {
    const once = nextDue([NOW - 10 * DAY], NOW);
    const twice = nextDue([NOW - 40 * DAY, NOW - 10 * DAY], NOW);
    assert.ok(twice.dueAt > once.dueAt);
  });

  test("returning after a break warms up with Easy first", () => {
    const b = coachBriefing([p("hard-one", 200, { difficulty: "Hard" }), p("easy-one", 100)], {
      now: NOW,
    });
    assert.equal(b.warmUp, true);
    assert.equal(b.due[0].slug, "easy-one");
  });

  test("reports untouched core topics as gaps", () => {
    const b = coachBriefing([p("a", 1)], { now: NOW });
    assert.ok(b.gaps.some((g) => g.topic === "Hash Table"));
    assert.ok(b.plan.length <= 3);
  });

  test("hint level 4 may include a solution, lower levels say not to", () => {
    assert.match(buildHintPrompt({ title: "Two Sum" }, 1), /Do not write the final solution/);
    assert.doesNotMatch(
      buildHintPrompt({ title: "Two Sum" }, 4),
      /Do not write the final solution/,
    );
    assert.equal(HINT_LEVELS.length, 4);
  });
});
