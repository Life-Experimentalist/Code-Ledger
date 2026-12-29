/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * CSES Problem Set handler.
 *
 * Submitting redirects to /problemset/result/{id}/, which judges
 * asynchronously and refreshes in place. This handler runs on that page,
 * waits for a final verdict, and emits a solve only for ACCEPTED. Opening an
 * old accepted result does not commit it: the submission time must be recent.
 *
 * Beta: written against the published page layout, not a logged-in session.
 */

import { BasePlatformHandler } from "../../_base/BasePlatformHandler.js";
import { detectPage, PAGE_TYPES } from "./page-detector.js";
import { parseResultDocument } from "./result-parser.js";
import { resolveLanguageLabel } from "../../../core/lang-resolver.js";
import { registerPlatformPrompt } from "../../../core/ai-prompts.js";
import { Storage } from "../../../core/storage.js";
import { createDebugger } from "../../../lib/debug.js";
import { resolvePrimaryTopic } from "../../../core/topic-resolver.js";
import { solutionPath, readmePath } from "../../../core/path-builder.js";

const dbg = createDebugger("CSESHandler");
const FRESH_MS = 15 * 60 * 1000;
const POLL_MS = 2500;
const MAX_POLLS = 40;

export class CSESHandler extends BasePlatformHandler {
  constructor() {
    super("cses", "CSES", {});
    this._enableKey = "cses_enabled";
    this._poll = null;
    registerPlatformPrompt("cses", this.getDefaultPrompt());
  }

  getDefaultPrompt() {
    return `Review this {language} solution to the CSES problem '{title}'.

Provide:
1. Time & space complexity (Big-O) against CSES limits
2. Whether this is the intended approach
3. One concrete improvement, if worth making
4. The technique this problem is teaching

Be concise. Max 200 words.`;
  }

  getSettingsSchema() {
    return {
      id: this.id,
      title: "CSES",
      order: 28,
      fields: [
        {
          key: "cses_enabled",
          label: "Enable tracking",
          type: "toggle",
          default: true,
          description: "Save accepted CSES submissions to CodeLedger.",
        },
        {
          key: "cses_readme",
          label: "Write README.md",
          type: "toggle",
          default: true,
          description: "Save a README with the problem link and your runtime.",
        },
      ],
    };
  }

  async init() {
    const page = detectPage(window.location.pathname);
    if (page.type !== PAGE_TYPES.SUBMISSION) return;

    let polls = 0;
    const check = async () => {
      const parsed = parseResultDocument(document);
      if (parsed?.final) {
        clearInterval(this._poll);
        if (
          parsed.accepted &&
          (!parsed.submittedAt || Date.now() - parsed.submittedAt < FRESH_MS)
        ) {
          await this._handleAccepted(page.submissionId, parsed);
        }
      } else if (++polls >= MAX_POLLS) {
        clearInterval(this._poll);
      }
    };
    await check();
    if (!this._poll) this._poll = setInterval(check, POLL_MS);
  }

  destroy() {
    clearInterval(this._poll);
    this._poll = null;
  }

  async _handleAccepted(submissionId, p) {
    try {
      const settings = await Storage.getSettings();
      if (!this.isEnabled(settings)) return;

      const dedupKey = `cl_committed_cses_${submissionId}`;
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
        { path: solutionPath(problemId, "cses", langObj, canonical, settings), content: p.code },
      ];
      let readmeContent = null;
      if (settings.cses_readme !== false) {
        readmeContent = [
          `# ${p.taskTitle || slug}`,
          "",
          `**Platform:** CSES  |  **Language:** ${lang.name}`,
          ...(p.runtime ? ["", "## My Submission", "", `- Runtime: ${p.runtime}`] : []),
          "",
          `**Source:** https://cses.fi/problemset/task/${slug}`,
        ].join("\n");
        files.push({
          path: readmePath(problemId, canonical, settings, "cses"),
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
        memory: "",
        timestamp: p.submittedAt || Date.now(),
        elapsedSeconds: 0,
      });
      dbg.log(`Solve emitted: ${slug} (${lang.name})`);
    } catch (err) {
      dbg.error("Failed to process CSES submission", err);
    }
  }

  async getSolutionCode() {
    return parseResultDocument(document)?.code || "";
  }

  async detectSubmission() {
    return null;
  }
}
