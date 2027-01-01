/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * AtCoder platform handler.
 *
 * AtCoder is server-rendered, so there is nothing to tap: a submission's
 * detail page (/contests/{c}/submissions/{id}) holds the source, verdict,
 * language, time and memory. Two entry points feed one pipeline:
 *
 *   - the detail page itself, if it shows an AC that is recent
 *   - the "my submissions" list, polled while open; any row that turns AC
 *     after the page loaded has its detail page fetched same-origin
 *
 * Rows already AC when the list loads are history and are never committed —
 * opening the page must not replay a contest.
 */

import { BasePlatformHandler } from "../../_base/BasePlatformHandler.js";
import { detectPage, PAGE_TYPES } from "./page-detector.js";
import {
  parseSubmissionDocument,
  parseSubmissionList,
  isFinalStatus,
  signedInUser,
} from "./submission-parser.js";
import { resolveLanguageLabel } from "../../../core/lang-resolver.js";
import { registerPlatformPrompt } from "../../../core/ai-prompts.js";
import { Storage } from "../../../core/storage.js";
import { createDebugger } from "../../../lib/debug.js";
import { resolvePrimaryTopic } from "../../../core/topic-resolver.js";
import { solutionPath, readmePath } from "../../../core/path-builder.js";

const dbg = createDebugger("AtCoderHandler");

/** A detail page older than this is history, not a solve in progress. */
const FRESH_MS = 15 * 60 * 1000;
const POLL_MS = 3000;

export class AtCoderHandler extends BasePlatformHandler {
  constructor() {
    super("atcoder", "AtCoder", {});
    this._enableKey = "atcoder_enabled";
    this._processingLock = false;
    this._poll = null;
    this._seen = new Set();
    registerPlatformPrompt("atcoder", this.getDefaultPrompt());
  }

  getDefaultPrompt() {
    return `Review this {language} solution to '{title}' from AtCoder.

Provide:
1. Time & space complexity (Big-O), checked against typical AtCoder limits
2. Whether this is the intended approach
3. One concrete improvement, if there is one worth making
4. The technique this problem is testing

Be concise. Max 200 words.`;
  }

  getSettingsSchema() {
    return {
      id: this.id,
      title: "AtCoder",
      order: 27,
      fields: [
        {
          key: "atcoder_enabled",
          label: "Enable tracking",
          type: "toggle",
          default: true,
          description: "Save accepted AtCoder submissions to CodeLedger.",
        },
        {
          key: "atcoder_readme",
          label: "Write README.md",
          type: "toggle",
          default: true,
          description: "Save a README with the problem link and your runtime/memory.",
        },
      ],
    };
  }

  async init() {
    const page = detectPage(window.location.pathname);
    dbg.log(`AtCoder page: ${page.type}`);

    if (page.type === PAGE_TYPES.SUBMISSION) {
      const parsed = parseSubmissionDocument(document);
      // Submission pages are public. Someone else's fresh AC is not a solve of
      // yours, so the page must name the signed-in user as its author.
      const me = signedInUser(document);
      const mine = !!me && !!parsed?.user && parsed.user.toLowerCase() === me.toLowerCase();
      if (parsed?.accepted && mine && Date.now() - parsed.submittedAt < FRESH_MS) {
        await this._handleAccepted(page.submissionId, parsed);
      } else if (parsed?.accepted && !mine) {
        dbg.log(`Not saving submission ${page.submissionId}: not the signed-in user's`);
      }
    } else if (page.type === PAGE_TYPES.MY_SUBMISSIONS) {
      // Everything already judged when the page loads is history. A row still
      // judging is the submission that brought you here (AtCoder redirects to
      // this list right after a submit), so it stays watched.
      for (const r of parseSubmissionList(document)) {
        if (isFinalStatus(r.status)) this._seen.add(r.id);
      }
      this._poll = setInterval(() => this._tick(), POLL_MS);
    }
  }

  destroy() {
    clearInterval(this._poll);
    this._poll = null;
  }

  /** The list page updates itself while a submission judges; watch it. */
  async _tick() {
    for (const row of parseSubmissionList(document)) {
      if (this._seen.has(row.id)) continue;
      if (!isFinalStatus(row.status)) continue; // still judging
      this._seen.add(row.id);
      if (row.status !== "AC") continue;
      try {
        const res = await fetch(new URL(row.href, window.location.origin).href, {
          credentials: "same-origin",
        });
        if (!res.ok) {
          dbg.error(`Detail fetch for ${row.id} failed: HTTP ${res.status}`);
          continue;
        }
        const doc = new DOMParser().parseFromString(await res.text(), "text/html");
        const parsed = parseSubmissionDocument(doc);
        if (parsed?.accepted) await this._handleAccepted(row.id, parsed);
      } catch (err) {
        dbg.error(`Detail fetch for ${row.id} threw`, err);
      }
    }
  }

  async _handleAccepted(submissionId, p) {
    if (this._deferWhileLocked(this._handleAccepted, [submissionId, p])) return;
    this._processingLock = true;
    try {
      const settings = await Storage.getSettings();
      if (!this.isEnabled(settings)) return;

      const dedupKey = `cl_committed_ac_${submissionId}`;
      if (sessionStorage.getItem(dedupKey)) return;
      sessionStorage.setItem(dedupKey, "1");

      const slug = p.taskId;
      const lang = resolveLanguageLabel(p.language);
      const canonical = await this.resolveCanonical(slug);
      const problemId = this.makeProblemId(slug);
      const langObj = {
        verbose: lang.name.replace(/[^a-zA-Z0-9]/g, "_"),
        name: lang.name,
        ext: lang.ext,
      };

      const files = [
        { path: solutionPath(problemId, "atcoder", langObj, canonical, settings), content: p.code },
      ];
      let readmeContent = null;
      if (settings.atcoder_readme !== false) {
        readmeContent = this._buildReadme(p, lang, slug);
        files.push({
          path: readmePath(problemId, canonical, settings, "atcoder"),
          content: readmeContent,
        });
      }

      this.emitSolved({
        id: problemId,
        title: p.taskTitle || slug,
        titleSlug: slug,
        difficulty: null,
        topic: resolvePrimaryTopic([]),
        tags: [],
        canonical: canonical
          ? { id: canonical.canonicalId, title: canonical.canonicalTitle }
          : null,
        readmeContent,
        code: p.code,
        files,
        lang: { name: lang.name, ext: lang.ext, slug: lang.slug },
        runtime: p.runtime,
        memory: p.memory,
        timestamp: p.submittedAt || Date.now(),
        elapsedSeconds: 0,
      });
      dbg.log(`Solve emitted: ${slug} (${lang.name})`);
    } catch (err) {
      dbg.error("Failed to process AtCoder submission", err);
    } finally {
      this._processingLock = false;
      this._drainDeferredEvents();
    }
  }

  _buildReadme(p, lang, slug) {
    const lines = [
      `# ${p.taskTitle || slug}`,
      "",
      `**Platform:** AtCoder  |  **Contest:** ${p.contest}  |  **Language:** ${lang.name}`,
    ];
    const stats = [];
    if (p.runtime) stats.push(`Runtime: ${p.runtime}`);
    if (p.memory) stats.push(`Memory: ${p.memory}`);
    if (stats.length) lines.push("", "## My Submission", "", ...stats.map((s) => `- ${s}`));
    lines.push("", `**Source:** https://atcoder.jp/contests/${p.contest}/tasks/${slug}`);
    return lines.join("\n");
  }

  async getSolutionCode() {
    return document.querySelector("#submission-code")?.textContent || "";
  }

  async detectSubmission() {
    return null;
  }
}
