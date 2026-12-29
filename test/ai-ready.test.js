/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  buildAIReadyFiles,
  buildLlmsTxt,
  buildProblemsJson,
  buildStatsJson,
  buildRobotsTxt,
  buildSitemapXml,
  catalogRow,
} from "../src/handlers/git/github/ai-ready.js";
import { getPagesHtml } from "../src/handlers/git/github/pages-template.js";

const INDEX = {
  stats: {
    total: 2,
    easy: 1,
    medium: 1,
    hard: 0,
    byTopic: { Array: 2 },
    byPlatform: { leetcode: 2 },
    byLang: { Python: 2 },
  },
  meta: { summary: null },
  problems: [
    {
      id: "lc-two-sum",
      title: "Two Sum",
      titleSlug: "two-sum",
      platform: "leetcode",
      difficulty: "Easy",
      tags: ["Array"],
      topic: "Array",
      lang: { name: "Python", ext: "py" },
      timestamp: Date.UTC(2026, 11, 1),
      code: "SECRET CODE BODY",
      aiReview: "x",
      files: [
        { path: "problems/two-sum/leetcode/lc-two-sum.py" },
        { path: "problems/two-sum/leetcode/README.md" },
      ],
    },
    {
      id: "ac-abc300_a",
      title: "A [x]",
      platform: "atcoder",
      tags: [],
      lang: { name: "C++" },
      timestamp: Date.UTC(2026, 11, 2),
      code: "c",
    },
  ],
};
const CTX = { owner: "me", repo: "ledger", pagesUrl: "https://dsa.example.me/" };

describe("AI-ready files", () => {
  test("problems.json carries links, never source code", () => {
    const json = buildProblemsJson(INDEX, CTX);
    assert.ok(!json.includes("SECRET CODE BODY"));
    const data = JSON.parse(json);
    assert.equal(data.total, 2);
    assert.equal(data.problems[0].id, "ac-abc300_a"); // newest first
    const two = data.problems.find((p) => p.id === "lc-two-sum");
    assert.equal(
      two.urls.rawSolution,
      "https://raw.githubusercontent.com/me/ledger/main/problems/two-sum/leetcode/lc-two-sum.py",
    );
    assert.equal(two.paths.readme, "problems/two-sum/leetcode/README.md");
    assert.equal(two.hasAIReview, true);
  });

  test("a record with no stored paths falls back to the layout", () => {
    const row = catalogRow(INDEX.problems[1], CTX);
    assert.equal(row.paths.directory, "problems/ac-abc300_a");
    assert.equal(row.urls.solution, null);
  });

  test("llms.txt follows the convention and links the site when known", () => {
    const t = buildLlmsTxt(INDEX, CTX);
    assert.match(t, /^# me's DSA ledger\n/);
    assert.match(t, /\n> 2 data-structures/);
    assert.match(t, /\(https:\/\/dsa\.example\.me\/problems\.json\)/);
    const noSite = buildLlmsTxt(INDEX, { ...CTX, pagesUrl: "" });
    assert.match(noSite, /github\.com\/me\/ledger\/blob\/main\/problems\.json/);
  });

  test("stats.json is numbers only", () => {
    const s = JSON.parse(buildStatsJson(INDEX, CTX));
    assert.equal(s.total, 2);
    assert.equal(s.byDifficulty.easy, 1);
    assert.deepEqual(s.byTopic, { Array: 2 });
  });

  test("sitemap only when the address is known; robots names the AI crawlers", () => {
    assert.equal(buildSitemapXml({ ...CTX, pagesUrl: "" }), null);
    assert.match(buildSitemapXml(CTX), /<loc>https:\/\/dsa\.example\.me\/llms\.txt<\/loc>/);
    assert.match(buildRobotsTxt(CTX), /User-agent: GPTBot\nAllow: \//);
    assert.match(buildRobotsTxt(CTX), /Sitemap: https:\/\/dsa\.example\.me\/sitemap\.xml/);
  });

  test("buildAIReadyFiles emits every file as a tree item and accepts JSON text", () => {
    const items = buildAIReadyFiles(JSON.stringify(INDEX), CTX);
    const paths = items.map((i) => i.path).sort();
    assert.deepEqual(paths, [
      "AGENTS.md",
      "embed/README.md",
      "embed/codeledger-embed.js",
      "embed/example.html",
      "llms-full.txt",
      "llms.txt",
      "problems.json",
      "robots.txt",
      "sitemap.xml",
      "stats.json",
    ]);
    assert.ok(items.every((i) => i.mode === "100644" && i.type === "blob" && i.content.length > 0));
  });

  test("the dashboard HTML is readable without JavaScript and links the files, escaped", () => {
    const html = getPagesHtml({
      owner: "me",
      repo: "ledger",
      pagesUrl: "https://dsa.example.me/",
      stats: INDEX.stats,
      recent: [{ title: "<script>alert(1)</script>", platform: "leetcode", difficulty: "Easy" }],
      topics: { Array: 2 },
    });
    assert.match(html, /rel="alternate" type="text\/plain" href="llms\.txt"/);
    assert.match(html, /id="ai-readable"/);
    assert.match(html, /href="problems\.json"/);
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.match(html, /&lt;script&gt;alert\(1\)/);
  });
});

describe("portfolio embed", () => {
  test("embed files are emitted and the script is syntactically valid", async () => {
    const files = buildAIReadyFiles(INDEX, {
      owner: "me",
      repo: "dsa",
      pagesUrl: "https://dsa.example.com",
    });
    const paths = files.map((f) => f.path);
    assert.ok(paths.includes("embed/codeledger-embed.js"));
    assert.ok(paths.includes("embed/README.md"));
    const script = files.find((f) => f.path === "embed/codeledger-embed.js").content;
    new Function(script); // throws on a syntax error
    assert.ok(!script.includes("innerHTML"), "the widget never uses innerHTML");
    const readme = files.find((f) => f.path === "embed/README.md").content;
    assert.ok(readme.includes("https://dsa.example.com/embed/codeledger-embed.js"));
  });
});
