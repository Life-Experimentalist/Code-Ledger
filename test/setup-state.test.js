import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { computeChecks, setupOutstanding } from "../src/core/setup-state.js";

const base = {
  token: true,
  repo: true,
  hasAI: false,
  localProblems: 0,
  committed: 0,
  repoSolves: 0,
  skipped: {},
};

describe("setup state", () => {
  test("linking a repo alone leaves setup outstanding", () => {
    assert.equal(setupOutstanding(computeChecks(base)), true);
  });
  test("a repo that already holds solves completes import and first solve", () => {
    const c = computeChecks({ ...base, repoSolves: 120 });
    assert.equal(c.import, true);
    assert.equal(c.solve, true);
    assert.equal(c.ai, false);
  });
  test("skip counts, and only the skipped step", () => {
    const c = computeChecks({ ...base, repoSolves: 5, skipped: { ai: true } });
    assert.equal(setupOutstanding(c), false);
    assert.equal(computeChecks({ ...base, skipped: { ai: true } }).import, false);
  });
  test("an unknown repo count (offline) does not complete anything", () => {
    assert.equal(computeChecks({ ...base, repoSolves: null }).solve, false);
  });
});
