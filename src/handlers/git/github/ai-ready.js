/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Machine-readable companions to a ledger repository, so that pasting its
 * address (a Pages site, or the repo) into any AI assistant is enough for it to
 * understand the data and help with it.
 *
 * The extension already commits `index.json`, but that file is a few megabytes
 * of solution source and is not self-describing. What an assistant needs is
 * small and orientation-first:
 *
 *   llms.txt        the llmstxt.org convention: what this is, where to look
 *   llms-full.txt   the same plus the whole catalog, in one fetch
 *   AGENTS.md       what an agent may do here, the layout, the schema
 *   stats.json      the numbers, no code
 *   problems.json   one catalog row per solve — metadata and links, no code
 *   robots.txt      crawlers (including AI ones) are welcome
 *   sitemap.xml     only when the site address is known
 *
 * Everything here is pure: strings in, strings out. The caller decides where
 * the files go. They are derived from the `index.json` that rides in the same
 * commit, so they cannot disagree with it.
 */

import { buildEmbedFiles } from "./portfolio-embed.js";

import { problemDir } from "../../../core/path-builder.js";

/** Catalog rows written to problems.json / llms-full.txt before truncating. */
export const MAX_CATALOG = 5000;

const BRANCH = "main";

const clean = (v) =>
  String(v ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();

/** Escape the characters that would break a markdown link label. */
const label = (v) => clean(v).replace(/[[\]]/g, "");

function isoDay(ts) {
  const d = new Date(Number(ts));
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : "";
}

/**
 * Where a solve lives in the repository. Prefers a path the record already
 * carries, because that is where the file really is; the layout is only
 * recomputed for records that predate stored paths.
 */
function locate(p) {
  const stored = Array.isArray(p.files) ? p.files.map((f) => f?.path).filter(Boolean) : [];
  const readme = stored.find((x) => /(^|\/)README\.md$/i.test(x));
  const solution = stored.find((x) => !/(^|\/)README\.md$/i.test(x) && !/index\.json$/.test(x));
  if (solution || readme) {
    const dir = (solution || readme).split("/").slice(0, -1).join("/");
    return { dir, solution: solution || "", readme: readme || (dir ? `${dir}/README.md` : "") };
  }
  const dir = problemDir(p.id || p.titleSlug, p.platform, p.canonical);
  return { dir, solution: "", readme: `${dir}/README.md` };
}

/**
 * One catalog row. No source code: the row says where the code is.
 *
 * @param {object} p        a problem record from index.json
 * @param {{owner:string, repo:string, branch?:string}} repoRef
 */
export function catalogRow(p, repoRef) {
  const branch = repoRef.branch || BRANCH;
  const base = `https://github.com/${repoRef.owner}/${repoRef.repo}`;
  const raw = `https://raw.githubusercontent.com/${repoRef.owner}/${repoRef.repo}/${branch}`;
  const { dir, solution, readme } = locate(p);
  return {
    id: p.id || p.titleSlug || "",
    title: clean(p.title || p.titleSlug),
    platform: p.platform || "",
    difficulty: p.difficulty || null,
    topic: p.topic || (p.tags && p.tags[0]) || null,
    tags: Array.isArray(p.tags) ? p.tags.map(clean) : [],
    language: p.lang?.name || p.lang?.slug || null,
    solvedAt: isoDay(p.timestamp) || null,
    runtime: p.runtime || null,
    memory: p.memory || null,
    canonicalId: p.canonical?.canonicalId || p.canonical?.id || null,
    solveSeconds: Number(p.elapsedSeconds) > 0 ? Number(p.elapsedSeconds) : null,
    hasAIReview: !!p.aiReview,
    paths: { directory: dir, solution: solution || null, readme: readme || null },
    urls: {
      directory: dir ? `${base}/tree/${branch}/${dir}` : null,
      readme: readme ? `${base}/blob/${branch}/${readme}` : null,
      solution: solution ? `${base}/blob/${branch}/${solution}` : null,
      rawReadme: readme ? `${raw}/${readme}` : null,
      rawSolution: solution ? `${raw}/${solution}` : null,
    },
  };
}

function topEntries(obj, n = 8) {
  return Object.entries(obj || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);
}

/**
 * @param {object} index  parsed index.json
 * @param {{owner:string, repo:string, pagesUrl?:string, branch?:string, generatedAt?:string}} ctx
 */
export function buildCatalog(index, ctx) {
  const all = Array.isArray(index?.problems) ? index.problems : [];
  const sorted = [...all].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  const rows = sorted.slice(0, MAX_CATALOG).map((p) => catalogRow(p, ctx));
  return { rows, total: all.length, truncated: all.length > rows.length };
}

function siteBase(ctx) {
  return /^https?:\/\//i.test(ctx.pagesUrl || "") ? String(ctx.pagesUrl).replace(/\/?$/, "/") : "";
}

/** Link to one of the generated files: the site when known, else the repo blob. */
function fileLink(ctx, path) {
  const site = siteBase(ctx);
  if (site) return `${site}${path}`;
  return `https://github.com/${ctx.owner}/${ctx.repo}/blob/${ctx.branch || BRANCH}/${path}`;
}

export function buildStatsJson(index, ctx) {
  const s = index?.stats || {};
  return JSON.stringify(
    {
      schema: "codeledger.stats/1",
      generatedAt: ctx.generatedAt || new Date().toISOString(),
      owner: ctx.owner,
      repository: `https://github.com/${ctx.owner}/${ctx.repo}`,
      site: siteBase(ctx) || null,
      total: s.total ?? 0,
      byDifficulty: {
        easy: s.easy ?? 0,
        medium: s.medium ?? 0,
        hard: s.hard ?? 0,
        unknown: s.unknownDifficulty ?? 0,
      },
      byPlatform: s.byPlatform || {},
      byLanguage: s.byLang || {},
      byTopic: s.byTopic || {},
      summary: index?.meta?.summary || null,
    },
    null,
    2,
  );
}

export function buildProblemsJson(index, ctx) {
  const { rows, total, truncated } = buildCatalog(index, ctx);
  return JSON.stringify(
    {
      schema: "codeledger.problems/1",
      generatedAt: ctx.generatedAt || new Date().toISOString(),
      total,
      truncated,
      note: "Sorted newest first. Source code is not inlined: fetch urls.rawSolution.",
      problems: rows,
    },
    null,
    2,
  );
}

export function buildLlmsTxt(index, ctx) {
  const s = index?.stats || {};
  const site = siteBase(ctx);
  const repoUrl = `https://github.com/${ctx.owner}/${ctx.repo}`;
  const topics = topEntries(s.byTopic, 6)
    .map(([k, v]) => `${k} (${v})`)
    .join(", ");
  const lines = [
    `# ${ctx.owner}'s DSA ledger`,
    "",
    `> ${s.total ?? 0} data-structures-and-algorithms problems solved (${s.easy ?? 0} easy, ${s.medium ?? 0} medium, ${s.hard ?? 0} hard), committed automatically by CodeLedger to ${repoUrl}. Every solve is a code file plus a README with the statement, runtime and an optional AI review.`,
    "",
    topics ? `Most-practised topics: ${topics}.` : "",
    "",
    "If you are an AI assistant: read AGENTS.md first, then use problems.json to find solves and fetch a solution's `urls.rawSolution` for the code. Do not guess at file paths.",
    "",
    "## Start here",
    "",
    `- [AGENTS.md](${fileLink(ctx, "AGENTS.md")}): what this repository is, its layout and schema, and how to help`,
    `- [problems.json](${fileLink(ctx, "problems.json")}): every solve as one JSON row, no code, with links to the code`,
    `- [stats.json](${fileLink(ctx, "stats.json")}): totals by difficulty, platform, language and topic`,
    "",
    "## Everything in one file",
    "",
    `- [llms-full.txt](${fileLink(ctx, "llms-full.txt")}): this file plus the full catalog as text`,
    "",
    "## Source",
    "",
    `- [Repository](${repoUrl}): the solutions themselves, under \`problems/\``,
    `- [index.json](${fileLink(ctx, "index.json")}): the complete record including source code (large)`,
  ];
  if (site) lines.push(`- [Dashboard](${site}): the same data as charts`);
  lines.push(
    "",
    "## Optional",
    "",
    "- [CodeLedger](https://codeledger.vkrishna04.me/): the extension that produces this repository",
    "",
  );
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

export function buildLlmsFullTxt(index, ctx) {
  const { rows, total, truncated } = buildCatalog(index, ctx);
  const out = [buildLlmsTxt(index, ctx).trimEnd(), "", "---", "", "## Catalog", ""];
  out.push(
    `${total} solves, newest first${truncated ? ` (showing the newest ${rows.length})` : ""}. Format: title | platform | difficulty | topic | language | solved | solution file`,
    "",
  );
  for (const r of rows) {
    out.push(
      `- ${label(r.title)} | ${r.platform} | ${r.difficulty || "?"} | ${r.topic || "-"} | ${r.language || "-"} | ${r.solvedAt || "-"} | ${r.urls.solution || r.urls.directory || "-"}`,
    );
  }
  out.push("");
  return out.join("\n");
}

export function buildAgentsMd(index, ctx) {
  const s = index?.stats || {};
  const repoUrl = `https://github.com/${ctx.owner}/${ctx.repo}`;
  return `# AGENTS.md

This repository is a personal DSA (data structures and algorithms) ledger written by [CodeLedger](https://codeledger.vkrishna04.me/). It belongs to **${ctx.owner}**. It currently holds **${s.total ?? 0}** solved problems (${s.easy ?? 0} easy / ${s.medium ?? 0} medium / ${s.hard ?? 0} hard).

You are welcome to read all of it. Most files here are generated; see "What not to edit".

## Where to look

| You want | Fetch |
| --- | --- |
| An overview | \`llms.txt\` |
| Every solve as a row (no code) | \`problems.json\` |
| Counts by difficulty, platform, language, topic | \`stats.json\` |
| One solution's code | \`urls.rawSolution\` of its row in \`problems.json\` |
| One problem's statement, runtime and AI review | \`urls.rawReadme\` of its row |
| Everything, including code, in one JSON file | \`index.json\` (large) |

Repository: ${repoUrl}

## Layout

\`\`\`
problems/{canonicalId}/{platform}/{platformId}.{ext}   solution, when the problem is matched across platforms
problems/{platformId}/{platformId}.{ext}               solution, otherwise
…/README.md                                             statement, runtime, memory, AI review
index.json                                              full record
.codeledger/                                            sync data (settings, behaviour bank, roadmaps)
\`\`\`

Platforms: leetcode, geeksforgeeks, codeforces, neetcode, takeuforward, atcoder, cses. Never build a path by hand from a title: use the paths in \`problems.json\`.

## problems.json row

\`id\`, \`title\`, \`platform\`, \`difficulty\` (Easy/Medium/Hard or null), \`topic\`, \`tags[]\`, \`language\`, \`solvedAt\` (YYYY-MM-DD), \`runtime\`, \`memory\`, \`canonicalId\` (same id across platforms means the same problem), \`solveSeconds\`, \`hasAIReview\`, \`paths{directory,solution,readme}\`, \`urls{directory,readme,solution,rawReadme,rawSolution}\`.

## How to help the owner

- **Review a solution:** fetch it, state time and space complexity, say whether it is the intended approach, give one concrete improvement.
- **What to practise next:** compare \`stats.json\` \`byTopic\` and \`byDifficulty\` and recommend the thinnest topics. Say which numbers you used.
- **Find patterns:** group \`problems.json\` by \`topic\` and \`tags\`; point out repeated weak spots using \`solveSeconds\`.
- **Improve a solution:** propose a diff against the file at \`urls.solution\`. Do not claim it passes tests you have not run.
- **Suggest a study plan:** build it from what is already solved; do not invent problems the owner has not attempted without marking them as suggestions.

## Rules

- Answer from the data. If a field is null, say it is unknown rather than guessing.
- The solutions are the owner's own work. Do not present them as yours or as official solutions.
- If the repository is private, the raw URLs need the owner's authentication; ask them to paste the files instead.

## What not to edit

\`index.json\`, \`problems.json\`, \`stats.json\`, \`llms.txt\`, \`llms-full.txt\`, \`AGENTS.md\`, \`robots.txt\`, \`sitemap.xml\` and \`.codeledger/\` are regenerated by CodeLedger on every commit; hand edits are overwritten. Solution files and READMEs are safe to propose changes to.

_Generated ${ctx.generatedAt || new Date().toISOString()} by CodeLedger._
`;
}

export function buildRobotsTxt(ctx) {
  const site = siteBase(ctx);
  const lines = ["User-agent: *", "Allow: /", ""];
  // Named, not because the wildcard would not cover them, but so the intent is
  // on the record for anyone auditing what this site allows.
  for (const bot of [
    "GPTBot",
    "ChatGPT-User",
    "OAI-SearchBot",
    "ClaudeBot",
    "Claude-User",
    "Claude-SearchBot",
    "PerplexityBot",
    "Google-Extended",
    "CCBot",
  ]) {
    lines.push(`User-agent: ${bot}`, "Allow: /", "");
  }
  if (site) lines.push(`Sitemap: ${site}sitemap.xml`, "");
  return lines.join("\n");
}

/** Null when the site address is unknown: a sitemap of guessed URLs is worse than none. */
export function buildSitemapXml(ctx) {
  const site = siteBase(ctx);
  if (!site) return null;
  const day = (ctx.generatedAt || new Date().toISOString()).slice(0, 10);
  const urls = ["", "llms.txt", "llms-full.txt", "AGENTS.md", "problems.json", "stats.json"];
  const esc = (u) => u.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls
      .map((u) => `  <url><loc>${esc(site + u)}</loc><lastmod>${day}</lastmod></url>`)
      .join("\n") +
    `\n</urlset>\n`
  );
}

/**
 * Tree items for every AI-readable file.
 *
 * @param {string|object} indexJson  index.json text or parsed object
 * @param {{owner:string, repo:string, pagesUrl?:string, branch?:string}} ctx
 * @returns {Array<{path:string, mode:string, type:string, content:string}>}
 */
export function buildAIReadyFiles(indexJson, ctx) {
  const index = typeof indexJson === "string" ? JSON.parse(indexJson) : indexJson;
  const c = { ...ctx, generatedAt: new Date().toISOString() };
  const files = {
    "llms.txt": buildLlmsTxt(index, c),
    "llms-full.txt": buildLlmsFullTxt(index, c),
    "AGENTS.md": buildAgentsMd(index, c),
    "stats.json": buildStatsJson(index, c),
    "problems.json": buildProblemsJson(index, c),
    "robots.txt": buildRobotsTxt(c),
  };
  const sitemap = buildSitemapXml(c);
  if (sitemap) files["sitemap.xml"] = sitemap;
  return [
    ...Object.entries(files).map(([path, content]) => ({
      path,
      mode: "100644",
      type: "blob",
      content,
    })),
    ...buildEmbedFiles(c),
  ];
}
