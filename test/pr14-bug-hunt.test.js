/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Regressions found reviewing the ledger data paths: each test is a way the
 * ledger could lose or invent data.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

import { gfgSlugIds, gfgSlugsConflict } from "../src/core/gfg-utils.js";
import {
  planGfgDuplicateMerge,
  mergeGfgDuplicates,
  planGfgIncomingMerge,
} from "../src/core/gfg-dedupe.js";
import { planGfgDateRepair, reconcileGfgDatesFromRepo } from "../src/core/gfg-date-repair.js";
import {
  parseSubmissionDocument,
  signedInUser,
} from "../src/handlers/platforms/atcoder/submission-parser.js";
import { parseCsesTime } from "../src/handlers/platforms/cses/result-parser.js";
import { isProtectedRepoPath } from "../src/background/migration-manager.js";

const rec = (slug, extra = {}) => ({
  id: `gfg-${slug}`,
  platform: "geeksforgeeks",
  titleSlug: slug,
  timestamp: 1700000000000,
  ...extra,
});

describe("GFG: same name, different problem", () => {
  test("ids by generation", () => {
    assert.deepEqual(gfgSlugIds("sum-of-array2326"), { legacy: "2326", modern: "" });
    assert.deepEqual(gfgSlugIds("total-decoding-messages--1235"), { legacy: "1235", modern: "" });
    assert.deepEqual(gfgSlugIds("geeks-island--170646"), { legacy: "", modern: "170646" });
    assert.deepEqual(gfgSlugIds("/problems/compare-two-fractions4438--102404/1"), {
      legacy: "4438",
      modern: "102404",
    });
    assert.deepEqual(gfgSlugIds("buy-stock-2"), { legacy: "", modern: "" });
  });

  test("conflict only when the same generation disagrees", () => {
    assert.equal(gfgSlugsConflict("sum-of-array2326", "sum-of-array5512"), true);
    assert.equal(gfgSlugsConflict("x--170646", "x--141631"), true);
    assert.equal(gfgSlugsConflict("x4438", "x--102404"), false);
    assert.equal(gfgSlugsConflict("x4438", "x4438--102404"), false);
    assert.equal(gfgSlugsConflict("x", "x4438"), false);
  });

  test("duplicate merge never folds two different problems together", () => {
    const plans = planGfgDuplicateMerge([rec("sum-of-array2326"), rec("sum-of-array5512")]);
    assert.equal(plans.length, 0);
  });

  test("duplicate merge still folds spellings of one problem", () => {
    const plans = planGfgDuplicateMerge([
      rec("water-flow4438", { code: "x" }),
      rec("water-flow--102404"),
      rec("water-flow9999"),
    ]);
    assert.equal(plans.length, 1);
    assert.deepEqual(plans[0].remove, ["gfg-water-flow--102404"]);
  });

  test("re-import adds the second problem instead of hiding it", () => {
    const plan = planGfgIncomingMerge(
      [rec("sum-of-array2326", { code: "a" })],
      [rec("sum-of-array5512", { timestamp: null }), rec("sum-of-array2326", { timestamp: null })],
    );
    assert.deepEqual(
      plan.added.map((p) => p.titleSlug),
      ["sum-of-array5512"],
    );
  });

  test("a duplicate with different code survives as an alternative", () => {
    const merged = mergeGfgDuplicates(rec("a4438", { code: "one", lang: { name: "C++" } }), [
      rec("a--102404", { code: "two", lang: { name: "Python" } }),
      rec("a", { code: "one" }),
    ]);
    assert.equal(merged.code, "one");
    assert.deepEqual(
      merged.methods.map((m) => m.code),
      ["two"],
    );
  });
});

describe("GFG: real day-granular dates are not import stamps", () => {
  const day = Date.UTC(2026, 4, 3);
  const sameDay = [
    rec("a1111", { timestamp: day }),
    rec("b2222", { timestamp: day }),
    rec("c3333", { timestamp: day }),
  ];

  test("three problems solved on one day are left alone", () => {
    assert.equal(planGfgDateRepair(sameDay).changes.length, 0);
  });

  test("a real import run is still caught", () => {
    const at = 1700000000123;
    const run = ["a1111", "b2222", "c3333"].map((s) => rec(s, { timestamp: at }));
    assert.equal(planGfgDateRepair(run).changes.length, 3);
  });

  test("sync does not blank real dates because the repo has none", () => {
    const remote = sameDay.map((p) => ({ ...p, timestamp: null, solveDateUnknown: true }));
    assert.equal(reconcileGfgDatesFromRepo(sameDay, remote).length, 0);
  });
});

describe("AtCoder: whose submission is it", () => {
  const page = (user, me) =>
    parseHTML(`<!doctype html><html><head>
      <script>var contestScreenName = "abc300"; var userScreenName = "${me}";</script></head><body>
      <table>
       <tr><th>Submission Time</th><td><time>2026-12-29 15:50:52+0900</time></td></tr>
       <tr><th>Task</th><td><a href="/contests/abc300/tasks/abc300_a">A - X</a></td></tr>
       <tr><th>User</th><td><a href="/users/${user}">${user} <span class="glyphicon"></span></a></td></tr>
       <tr><th>Status</th><td><span class="label">AC</span></td></tr>
      </table><pre id="submission-code">x</pre></body></html>`).document;

  test("submitter and signed-in user are read", () => {
    const d = page("tourist", "vk");
    assert.equal(parseSubmissionDocument(d).user, "tourist");
    assert.equal(signedInUser(d), "vk");
  });

  test("signed out reads as empty", () => {
    assert.equal(signedInUser(page("tourist", "")), "");
  });
});

describe("CSES: submission time", () => {
  test("server offset is honoured", () => {
    assert.equal(
      parseCsesTime("2026-12-29 10:00:00 +0200"),
      Date.parse("2026-12-29T10:00:00+02:00"),
    );
    assert.equal(
      parseCsesTime("2026-12-29 10:00:00+0200"),
      Date.parse("2026-12-29T10:00:00+02:00"),
    );
  });
  test("no offset still parses", () => {
    assert.equal(parseCsesTime("2026-12-29 10:00:00"), Date.parse("2026-12-29T10:00:00"));
  });
  test("garbage is NaN", () => {
    assert.ok(Number.isNaN(parseCsesTime("soon")));
  });
});

describe("Rebuild and reset keep what problems cannot regenerate", () => {
  test("protected paths", () => {
    for (const p of [
      "backups/2026-12-29-10-00-00.json",
      "config/backup-2026-12-29.json",
      ".codeledger/config.json",
      ".github/workflows/deploy-pages.yml",
    ]) {
      assert.equal(isProtectedRepoPath(p), true, p);
    }
    assert.equal(isProtectedRepoPath("problems/gfg-x/Solution.cpp"), false);
    assert.equal(isProtectedRepoPath("index.json"), false);
  });
});
