/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { h, useState, useEffect } from "../../vendor/preact-bundle.js";
import { buildProviderChain, runAIText } from "../../core/ai-pipeline.js";
import { htm } from "../../vendor/preact-bundle.js";
const html = htm.bind(h);

import { createDebugger } from "../../lib/debug.js";

const dbg = createDebugger("PanelAdvanced");

import { Storage } from "../../core/storage.js";
import { runHealthCheck, overallStatus } from "../../core/health-check.js";
import { registry } from "../../core/handler-registry.js";
import { MissingMetadataModal } from "../../ui/components/MissingMetadataModal.js";
import { DedupReviewQueue } from "../../ui/components/DedupReviewQueue.js";
import { isAIActive } from "../../core/feature-flags.js";
import { planTidy, stillMissing } from "../../core/metadata-tidy.js";
import { buildDifficultyOverrides } from "./advanced-helpers.js";

function Item({ title, desc, children, disabledNote }) {
  return html`
    <div class="flex items-center gap-4 py-3 border-t border-white/5 first:border-t-0">
      <div class="flex-1 min-w-0">
        <p class="text-sm font-medium text-slate-200">${title}</p>
        <p class="text-xs text-slate-500 leading-snug mt-0.5">${desc}</p>
        ${disabledNote && html`<p class="text-xs text-amber-300/80 mt-1">${disabledNote}</p>`}
      </div>
      <div class="shrink-0">${children}</div>
    </div>
  `;
}

function Group({ title, tone, children }) {
  return html`
    <section
      class="rounded-xl border px-4 pb-1 pt-3 ${tone === "danger"
        ? "border-rose-500/25 bg-rose-950/10"
        : "border-white/8 bg-white/2"}"
    >
      <h3
        class="text-xs font-semibold uppercase tracking-wider ${tone === "danger"
          ? "text-rose-400"
          : "text-slate-400"}"
      >
        ${title}
      </h3>
      ${children}
    </section>
  `;
}

function Btn({ onClick, disabled, kind = "primary", children }) {
  return html`
    <button
      onClick=${onClick}
      disabled=${disabled}
      class="px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${kind ===
      "danger"
        ? "bg-rose-500/10 border-rose-500/40 text-rose-200 hover:bg-rose-500/20"
        : kind === "ghost"
          ? "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          : "bg-cyan-500/10 border-cyan-500/30 text-cyan-200 hover:bg-cyan-500/20"}"
    >
      ${children}
    </button>
  `;
}

function Switch({ settings, onSettingsChange, settingKey, defaultOn = false }) {
  const isOn = settings?.[settingKey] !== undefined ? !!settings[settingKey] : defaultOn;
  return html`
    <button
      role="switch"
      aria-checked=${isOn}
      onClick=${() => onSettingsChange(settingKey, !isOn)}
      class="relative inline-flex h-5 w-9 items-center rounded-full border transition-colors ${isOn
        ? "bg-cyan-500/30 border-cyan-500/40"
        : "bg-white/5 border-white/10"}"
    >
      <span
        class="inline-block h-3.5 w-3.5 rounded-full bg-white shadow transform transition-transform ${isOn
          ? "translate-x-4"
          : "translate-x-0.5"}"
      ></span>
    </button>
  `;
}

function Msg({ text }) {
  return text
    ? html`<p
        class="text-xs pb-3 ${/fail|error/i.test(text) ? "text-rose-400" : "text-emerald-400"}"
      >
        ${text}
      </p>`
    : null;
}

export function PanelAdvanced({ settings, onSettingsChange }) {
  const [problems, setProblems] = useState([]);
  const [ignoredMetadataIds, setIgnoredMetadataIds] = useState(new Set());
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMsg, setResetMsg] = useState("");
  const [commitCacheClearedMsg, setCommitCacheClearedMsg] = useState("");
  const [showMissingModal, setShowMissingModal] = useState(false);
  const [showDedupQueue, setShowDedupQueue] = useState(false);
  const [forceBusy, setForceBusy] = useState(false);
  const [forceMsg, setForceMsg] = useState("");
  const [settingsSyncBusy, setSettingsSyncBusy] = useState(false);
  const [settingsSyncMsg, setSettingsSyncMsg] = useState("");
  const [auditProgress, setAuditProgress] = useState(null);
  const [auditResults, setAuditResults] = useState(null);

  const [confirmAsk, setConfirmAsk] = useState(null);
  const [fixBusy, setFixBusy] = useState(false);
  const [fixMsg, setFixMsg] = useState("");
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");

  const devTools = settings?.showDeveloperTools === true;
  const aiReady = isAIActive(settings || {});

  const send = (msg) =>
    new Promise((resolve, reject) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.id)
        return reject(new Error("Extension not available"));
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (resp?.ok === false) reject(new Error(resp.error || "Failed"));
        else resolve(resp || {});
      });
    });

  /**
   * One button for "my tags and details are a mess". Step 1 is offline and always
   * works: normalise spelling, derive topics, map odd difficulty labels. Step 2
   * queues the background fetch for whatever is still missing. The AI audit is a
   * separate, optional row because it needs a provider.
   */
  const fixDetails = async () => {
    if (fixBusy) return;
    setFixBusy(true);
    setFixMsg("Tidying tags and details…");
    try {
      const fresh = (await Storage.getAllProblems()) || [];
      const plan = planTidy(fresh, { difficultyMap: buildDifficultyOverrides(settings) });
      for (const { problem, patch } of plan) await Storage.saveProblem({ ...problem, ...patch });
      const after = plan.length ? (await Storage.getAllProblems()) || [] : fresh;
      const missing = stillMissing(after, ignoredMetadataIds);
      let queued = 0;
      if (missing.length) {
        try {
          await send({ type: "REFRESH_METADATA", problems: after });
          queued = missing.length;
        } catch (e) {
          dbg.warn("background refresh not queued:", e?.message);
        }
      }
      setProblems(after);
      setFixMsg(
        plan.length || queued
          ? `Tidied ${plan.length}, queued ${queued} for a background fetch.`
          : "Everything is already in order.",
      );
    } catch (e) {
      setFixMsg("Failed: " + e.message);
    } finally {
      setFixBusy(false);
      setTimeout(() => setFixMsg(""), 7000);
    }
  };

  const commitNow = async () => {
    if (commitBusy) return;
    setCommitBusy(true);
    setCommitMsg("Sending your solves to GitHub…");
    try {
      const r = await send({ type: "RESYNC_ALL", mode: "bulk", commitType: "chore" });
      setCommitMsg(
        typeof r.committed === "number"
          ? `✓ Sent ${r.committed} solves.`
          : "✓ Your repo is up to date.",
      );
    } catch (e) {
      setCommitMsg("Failed: " + e.message);
    } finally {
      setCommitBusy(false);
      setTimeout(() => setCommitMsg(""), 7000);
    }
  };

  const rebuildRepo = async () => {
    if (forceBusy) return;
    setForceBusy(true);
    setForceMsg("Rebuilding… this can take a few minutes.");
    try {
      const res = await send({ type: "FORCE_REBUILD_REPO" });
      setForceMsg(
        `Rebuilt: committed ${res.committed || 0} problems, deleted ${res.deleted || 0} files.`,
      );
    } catch (e) {
      setForceMsg(`Rebuild failed: ${e.message}`);
    } finally {
      setForceBusy(false);
      setTimeout(() => setForceMsg(""), 8000);
    }
  };

  const startAudit = async () => {
    try {
      const activeSettings = await Storage.getSettings();
      // Same provider order, enabled/disabled filtering and fallback as every
      // other AI feature — see core/ai-pipeline.js.
      const chain = buildProviderChain(activeSettings);
      if (chain.length === 0) {
        alert("No AI provider is available. Enable one and add its key in Settings -> AI.");
        return;
      }
      // Only used to show remaining quota while the audit runs.
      const provider = registry.getAIProvider(chain[0].id);

      setAuditProgress({ current: 0, total: problems.length, status: "Preparing problems..." });

      const CHUNK_SIZE = 15;
      const corrections = [];

      for (let i = 0; i < problems.length; i += CHUNK_SIZE) {
        const chunk = problems.slice(i, i + CHUNK_SIZE);

        // Wait 3 seconds before next chunk to avoid rate limiting
        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }

        const stats =
          typeof provider?.getRateLimitStats === "function" ? provider.getRateLimitStats() : null;
        const limitStr =
          stats && stats.limit ? ` [Limits: ${stats.remaining}/${stats.limit} remaining]` : "";

        setAuditProgress({
          current: i,
          total: problems.length,
          status: `Auditing problems ${i + 1} to ${Math.min(i + CHUNK_SIZE, problems.length)}...${limitStr}`,
        });

        const payload = chunk.map((p) => ({
          id: p.id,
          title: p.title,
          topic: p.topic || "None",
          tags: p.tags || [],
          difficulty: p.difficulty || "Unknown",
        }));

        const prompt = `You are a DSA Metadata Auditor. Audit and normalize the tags, primary topics, patterns, and difficulty levels for these solved problems.
Ensure:
1. Standardized Title Case names (e.g. "Array", "Linked List", "Stack", "Queue", "Heap (Priority Queue)", "Trie", "Binary Search Tree", "Segment Tree", "Binary Indexed Tree", "Graph", "Union Find", "Hash Table", "Tree", "Dynamic Programming", "Greedy", "Recursion", "Backtracking", "Divide and Conquer", "Two Pointers", "Sliding Window", "Binary Search", "Sorting").
2. Classify primary topics accurately (e.g. "Array" vs "Dynamic Programming").
3. Suggest appropriate tags, pattern, and difficulty if missing or incorrect.
4. Distinguish clearly between data structures (e.g. "Array", "Linked List", "Stack", "Queue", "Heap (Priority Queue)", "Trie", "Binary Search Tree", "Segment Tree", "Binary Indexed Tree", "Graph", "Union Find", "Hash Table", "Tree") and algorithmic techniques (e.g. "Dynamic Programming", "Greedy", "Recursion", "Backtracking", "Divide and Conquer", "Two Pointers", "Sliding Window", "Binary Search", "Sorting").

Here is the list of problems:
${JSON.stringify(payload, null, 2)}

Return ONLY a JSON array of objects representing suggestions where the current metadata should be corrected or filled. Do not include markdown code blocks, backticks, or any conversational text. If a problem is already correct, omit it from the response. Format:
[
  {
    "id": "problem_id_here",
    "suggestedTopic": "Canonical Topic Name",
    "suggestedTags": ["Tag One", "Tag Two"],
    "suggestedPattern": "Optional Pattern Name",
    "suggestedDifficulty": "Easy/Medium/Hard"
  }
]`;

        let responseText = "";
        let success = false;
        let retries = 3;
        let delayMs = 3500;

        while (retries > 0 && !success) {
          try {
            responseText = (
              await runAIText({
                prompt,
                settings: activeSettings,
                timeoutMs: 90_000,
                label: "metadata-audit",
              })
            ).text;
            success = true;
          } catch (err) {
            retries--;
            const isRateLimit =
              String(err?.message || "").includes("429") || String(err || "").includes("429");
            const errStats =
              typeof provider?.getRateLimitStats === "function"
                ? provider.getRateLimitStats()
                : null;
            const errLimitStr =
              errStats && errStats.limit
                ? ` [Limits: ${errStats.remaining}/${errStats.limit} remaining]`
                : "";
            if (retries > 0) {
              const waitTime = isRateLimit ? delayMs * 2.5 : delayMs;
              setAuditProgress((prev) => ({
                ...prev,
                status: `⚠ Rate limit or API error. Retrying in ${Math.round(waitTime / 1000)}s... (${retries} retries left)${errLimitStr}`,
              }));
              await new Promise((resolve) => setTimeout(resolve, waitTime));
              delayMs = waitTime;
            } else {
              throw err;
            }
          }
        }

        let cleanedJsonText = responseText.trim();
        if (cleanedJsonText.startsWith("```")) {
          cleanedJsonText = cleanedJsonText
            .replace(/^```json\s*/i, "")
            .replace(/```$/, "")
            .trim();
        }

        try {
          const suggestions = JSON.parse(cleanedJsonText);
          if (Array.isArray(suggestions)) {
            for (const sug of suggestions) {
              const original = chunk.find((p) => p.id === sug.id);
              if (original) {
                corrections.push({
                  id: sug.id,
                  title: original.title,
                  currentTopic: original.topic,
                  currentTags: original.tags,
                  suggestedTopic: sug.suggestedTopic,
                  suggestedTags: sug.suggestedTags,
                  suggestedPattern: sug.suggestedPattern || original.pattern || "",
                  suggestedDifficulty: sug.suggestedDifficulty || original.difficulty || "",
                });
              }
            }
          }
        } catch (e) {
          dbg.error("Failed to parse AI response chunk", e, responseText);
        }
      }

      setAuditProgress(null);
      setAuditResults(corrections);
    } catch (err) {
      alert("Audit failed: " + err.message);
      setAuditProgress(null);
    }
  };

  const applyAuditResults = async () => {
    if (!auditResults || auditResults.length === 0) return;
    try {
      setRefreshBusy(true);
      setRefreshMsg("Applying corrections...");

      for (const res of auditResults) {
        const original = problems.find((p) => p.id === res.id);
        if (original) {
          const updated = {
            ...original,
            topic: res.suggestedTopic,
            tags: res.suggestedTags,
            pattern: res.suggestedPattern,
            difficulty: res.suggestedDifficulty,
          };
          await Storage.saveProblem(updated);
        }
      }

      setAuditResults(null);
      setRefreshMsg(`✓ Applied ${auditResults.length} metadata corrections!`);
      const all = await Storage.getAllProblems();
      setProblems(all || []);
    } catch (e) {
      setRefreshMsg("Failed to apply corrections: " + e.message);
    } finally {
      setRefreshBusy(false);
      setTimeout(() => setRefreshMsg(""), 5000);
    }
  };

  useEffect(() => {
    // Reload problems whenever settings change (catches new solves, metadata refreshes, etc.)
    Storage.getAllProblems?.()
      .then((all) => setProblems(all || []))
      .catch(() => {});

    // Load ignored metadata IDs from settings
    Storage.getSettings?.()
      .then((s) => {
        const ignored = s?.metadata_ignored_ids || [];
        setIgnoredMetadataIds(new Set(ignored));
      })
      .catch(() => {});

    return undefined;
  }, [settings]);

  // Count problems missing BOTH tags AND difficulty (not just one or the other), excluding ignored
  const missingCount = problems.filter((p) => {
    if (ignoredMetadataIds.has(p.id)) return false; // Exclude ignored
    const noTags = !p.tags || p.tags.length === 0;
    const noDifficulty = !p.difficulty || !["Easy", "Medium", "Hard"].includes(p.difficulty);
    return noTags || noDifficulty;
  }).length;

  const handleRefreshMissing = async () => {
    if (!missingCount || refreshBusy) return;
    setRefreshBusy(true);
    setRefreshMsg("Queuing background refresh…");
    try {
      await new Promise((resolve, reject) => {
        if (typeof chrome === "undefined" || !chrome.runtime?.id) {
          reject(new Error("Extension not available"));
          return;
        }
        chrome.runtime.sendMessage({ type: "REFRESH_METADATA", problems }, (resp) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else if (resp?.ok) resolve(resp);
          else reject(new Error(resp?.error || "Refresh failed"));
        });
      });
      setRefreshMsg(`Queued ${missingCount} problem(s) for refresh`);
    } catch (e) {
      setRefreshMsg("Failed: " + e.message);
    } finally {
      setRefreshBusy(false);
    }
  };

  const clearCommitCache = async () => {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local?.remove) {
        await new Promise((res) =>
          chrome.storage.local.remove(["cl.committed.submissions", "cl.committed.sluglangs"], res),
        );
        setCommitCacheClearedMsg("Cleared. The next sync sends every solve again.");
      } else {
        setCommitCacheClearedMsg("Not available outside extension context.");
      }
    } catch (e) {
      setCommitCacheClearedMsg("Error: " + e.message);
    }
    setTimeout(() => setCommitCacheClearedMsg(""), 4000);
  };

  const handleFactoryReset = async () => {
    setResetBusy(true);
    setResetMsg("");
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local?.clear) {
        await new Promise((res, rej) =>
          chrome.storage.local.clear(() => {
            if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
            else res();
          }),
        );
      }
      setResetMsg("Reset complete. Please reload the extension.");
    } catch (e) {
      setResetMsg("Reset failed: " + e.message);
    } finally {
      setResetBusy(false);
    }
  };

  const handleSyncSettingsToGitHub = async () => {
    if (settingsSyncBusy) return;
    setSettingsSyncBusy(true);
    setSettingsSyncMsg("Pushing settings to GitHub…");
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.id)
        throw new Error("Extension not available");
      await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ type: "SYNC_SETTINGS_TO_GITHUB" }, (resp) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else if (resp?.ok) resolve(resp);
          else reject(new Error(resp?.error || "Sync failed"));
        });
      });
      setSettingsSyncMsg(`✓ Settings synced to .codeledger/config.json`);
      setTimeout(() => setSettingsSyncMsg(""), 4000);
    } catch (e) {
      setSettingsSyncMsg(`Failed: ${e.message}`);
    } finally {
      setSettingsSyncBusy(false);
    }
  };

  const handleSyncSettingsFromGitHub = async () => {
    if (settingsSyncBusy) return;
    setSettingsSyncBusy(true);
    setSettingsSyncMsg("Pulling settings from GitHub…");
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.id)
        throw new Error("Extension not available");
      await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ type: "SYNC_SETTINGS_FROM_GITHUB" }, (resp) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else if (resp?.ok) resolve(resp);
          else reject(new Error(resp?.error || "Sync failed"));
        });
      });
      setSettingsSyncMsg(`✓ Settings updated from repository`);
      setTimeout(() => setSettingsSyncMsg(""), 4000);
    } catch (e) {
      setSettingsSyncMsg(`Failed: ${e.message}`);
    } finally {
      setSettingsSyncBusy(false);
    }
  };

  const ask = (cfg) => setConfirmAsk(cfg);

  return html`
    <div class="space-y-5 w-full max-w-3xl">
      ${showMissingModal &&
      html`<${MissingMetadataModal}
        problems=${problems}
        onClose=${() => setShowMissingModal(false)}
      />`}
      ${showDedupQueue && html`<${DedupReviewQueue} onClose=${() => setShowDedupQueue(false)} />`}
      ${confirmAsk &&
      html`<${ConfirmDialog}
        ...${confirmAsk}
        onCancel=${() => setConfirmAsk(null)}
        onConfirm=${() => {
          const run = confirmAsk.run;
          setConfirmAsk(null);
          run();
        }}
      />`}

      <div>
        <h2 class="text-lg font-semibold text-white">Advanced</h2>
        <p class="text-xs text-slate-500 mt-1">
          Maintenance and privacy. Nothing here runs unless you press its button.
        </p>
      </div>

      <${Group} title="Sync">
        <${Item}
          title="Push settings to GitHub"
          desc="Saves your portable settings to .codeledger/config.json in your repo. Tokens and API keys are never included."
        >
          <${Btn} onClick=${handleSyncSettingsToGitHub} disabled=${settingsSyncBusy}>Push<//>
        <//>
        <${Item}
          title="Pull settings from GitHub"
          desc="Replaces this browser's settings with the copy in your repo."
        >
          <${Btn}
            kind="ghost"
            disabled=${settingsSyncBusy}
            onClick=${() =>
              ask({
                title: "Pull settings from GitHub?",
                body: "This replaces the settings in this browser with the ones saved in your repo.",
                confirmLabel: "Pull",
                run: handleSyncSettingsFromGitHub,
              })}
            >Pull<//
          >
        <//>
        <${Msg} text=${settingsSyncMsg} />
        <${Item}
          title="Commit my solves now"
          desc="Sends any solves that are not in your repo yet, without waiting for your next solve."
        >
          <${Btn} onClick=${commitNow} disabled=${commitBusy}
            >${commitBusy ? "Sending…" : "Commit now"}<//
          >
        <//>
        <${Msg} text=${commitMsg} />
      <//>

      <${Group} title="Fix my library">
        <${Item}
          title="Fix tags and details"
          desc=${missingCount > 0
            ? `${missingCount} problem${missingCount === 1 ? " is" : "s are"} missing tags or a difficulty. This tidies what it can offline, then fetches the rest in the background.`
            : "Tidies tag spelling, topics and difficulty labels, and fetches anything missing. Works offline, no AI needed."}
        >
          <div class="flex gap-2">
            <${Btn} onClick=${fixDetails} disabled=${fixBusy}
              >${fixBusy ? "Working…" : "Fix now"}<//
            >
            ${(missingCount > 0 || ignoredMetadataIds.size > 0) &&
            html`<${Btn} kind="ghost" onClick=${() => setShowMissingModal(true)}>Details<//>`}
          </div>
        <//>
        <${Msg} text=${fixMsg || refreshMsg} />
        <${Item}
          title="Merge duplicate solutions"
          desc="Review solves that look like the same code before anything is merged."
        >
          <${Btn} kind="ghost" onClick=${() => setShowDedupQueue(true)}>Review duplicates<//>
        <//>
        <${Item}
          title="Clean up tags with AI"
          desc="Rewrites tags, topics and difficulty across your library. You review every change before it is saved."
          disabledNote=${aiReady ? "" : "Needs an AI provider. Turn one on in Settings → AI."}
        >
          <${Btn} onClick=${startAudit} disabled=${!aiReady || !!auditProgress}>
            ${auditProgress ? "Running…" : "Start audit"}
          <//>
        <//>
        ${(auditProgress || auditResults?.length > 0) &&
        html`<${AuditPanel}
          progress=${auditProgress}
          results=${auditResults}
          onApply=${applyAuditResults}
          onCancel=${() => setAuditResults(null)}
        />`}
        <${Item}
          title="Repair in the background"
          desc="Quietly refetches missing descriptions and tags a couple at a time. Never overwrites what you wrote."
        >
          <${Switch}
            settings=${settings}
            onSettingsChange=${onSettingsChange}
            settingKey="selfHealEnabled"
            defaultOn=${true}
          />
        <//>
        <${Item}
          title="Recover code automatically"
          desc="Opens background tabs to recover code for imported problems."
        >
          <select
            value=${settings?.codeRecoveryQueueSpeed || "disabled"}
            onChange=${(e) => onSettingsChange("codeRecoveryQueueSpeed", e.target.value)}
            class="bg-[#1e1e1e] text-xs text-slate-300 border border-white/10 rounded px-2 py-1.5 outline-none focus:border-cyan-500/50"
          >
            <option value="disabled">Off</option>
            <option value="slow">Slow (1 per 5 min)</option>
            <option value="fast">Fast (1 per 10 sec)</option>
          </select>
        <//>
      <//>

      <${Group} title="Privacy">
        <${Item}
          title="Behaviour bank"
          desc="Remembers your solve patterns so AI suggestions fit you. Stays on this device."
        >
          <${Switch}
            settings=${settings}
            onSettingsChange=${onSettingsChange}
            settingKey="behaviorBankEnabled"
            defaultOn=${true}
          />
        <//>
        <${Item}
          title="Anonymous usage ping"
          desc="One solve-count ping to counter.vkrishna04.me. No code or personal data. Off by default."
        >
          <${Switch}
            settings=${settings}
            onSettingsChange=${onSettingsChange}
            settingKey="telemetryOptIn"
            defaultOn=${false}
          />
        <//>
        <${Item}
          title="Incognito"
          desc="While on, solves are not recorded or committed. A banner shows in the library."
        >
          <select
            value=${settings?.incognitoMode || "off"}
            onChange=${(e) => onSettingsChange("incognitoMode", e.target.value)}
            class="bg-[#1e1e1e] text-xs text-slate-300 border border-white/10 rounded px-2 py-1.5 outline-none focus:border-cyan-500/50"
          >
            <option value="off">Off</option>
            <option value="30m">30 minutes</option>
            <option value="1h">1 hour</option>
            <option value="forever">Until turned off</option>
          </select>
        <//>
      <//>

      <${Group} title="Developer">
        <${Item}
          title="Show developer tools"
          desc="Debug logging, copyable AI chat and the GitHub connection check."
        >
          <${Switch}
            settings=${settings}
            onSettingsChange=${onSettingsChange}
            settingKey="showDeveloperTools"
            defaultOn=${false}
          />
        <//>
        ${devTools &&
        html`
          <${Item} title="Debug logging" desc="Verbose logs in the DevTools console.">
            <${Switch}
              settings=${settings}
              onSettingsChange=${onSettingsChange}
              settingKey="debugMode"
              defaultOn=${false}
            />
          <//>
          <${Item} title="Copyable AI chat" desc="Lets you select and copy AI replies.">
            <${Switch}
              settings=${settings}
              onSettingsChange=${onSettingsChange}
              settingKey="aiCopyable"
              defaultOn=${false}
            />
          <//>
          <${ConnectionCheck} />
        `}
      <//>

      <${Group} title="Danger zone" tone="danger">
        <${Item}
          title="Forget what is committed"
          desc="Clears the list of solves already sent, so the next sync sends everything again. Use this after deleting your repo."
        >
          <${Btn}
            kind="danger"
            onClick=${() =>
              ask({
                title: "Forget what is committed?",
                body: "The next sync will send every solve to GitHub again. Nothing is deleted.",
                confirmLabel: "Clear cache",
                run: clearCommitCache,
              })}
            >Clear cache…<//
          >
        <//>
        <${Msg} text=${commitCacheClearedMsg} />
        <${Item}
          title="Rebuild repository"
          desc="Deletes the solution files in your repo and commits every local problem again, one by one."
        >
          <${Btn}
            kind="danger"
            disabled=${forceBusy}
            onClick=${() =>
              ask({
                title: "Rebuild repository?",
                body: `This deletes the solution files in ${settings?.github_owner || settings?.github_username || "your"}/${settings?.github_repo || settings?.gitRepo || "repo"} and re-commits ${problems.length} problems. It can take several minutes and cannot be undone.`,
                typeToConfirm: "REBUILD",
                confirmLabel: "Rebuild",
                run: rebuildRepo,
              })}
          >
            ${forceBusy ? "Rebuilding…" : "Rebuild…"}
          <//>
        <//>
        <${Msg} text=${forceMsg} />
        <${Item}
          title="Factory reset"
          desc="Erases problems, settings and sign-in on this browser. Your GitHub repo is not touched."
        >
          <${Btn}
            kind="danger"
            disabled=${resetBusy}
            onClick=${() =>
              ask({
                title: "Factory reset?",
                body: "This erases every problem, setting and sign-in stored in this browser. It cannot be undone.",
                typeToConfirm: "RESET",
                confirmLabel: "Reset everything",
                run: handleFactoryReset,
              })}
          >
            ${resetBusy ? "Resetting…" : "Reset…"}
          <//>
        <//>
        <${Msg} text=${resetMsg} />
      <//>
    </div>
  `;
}

function ConfirmDialog({ title, body, typeToConfirm, confirmLabel, onConfirm, onCancel }) {
  const [typed, setTyped] = useState("");
  const ok = !typeToConfirm || typed.trim() === typeToConfirm;
  return html`
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick=${onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        class="w-full max-w-md rounded-xl border border-white/10 bg-[#0f1424] p-5 shadow-2xl"
        onClick=${(e) => e.stopPropagation()}
      >
        <h3 class="text-base font-semibold text-white">${title}</h3>
        <p class="text-sm text-slate-400 mt-2">${body}</p>
        ${typeToConfirm &&
        html`
          <label class="block mt-4 text-xs text-slate-400">
            Type <b class="text-slate-200">${typeToConfirm}</b> to confirm
            <input
              autofocus
              value=${typed}
              onInput=${(e) => setTyped(e.target.value)}
              class="mt-1.5 w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-slate-200 outline-none focus:border-rose-500/50"
            />
          </label>
        `}
        <div class="flex justify-end gap-2 mt-5">
          <button
            onClick=${onCancel}
            class="px-3.5 py-1.5 rounded-lg text-xs border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
          >
            Cancel
          </button>
          <button
            onClick=${onConfirm}
            disabled=${!ok}
            class="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-rose-500/40 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            ${confirmLabel || "Confirm"}
          </button>
        </div>
      </div>
    </div>
  `;
}

function AuditPanel({ progress, results, onApply, onCancel }) {
  if (progress) {
    const pct = progress.total ? Math.round((progress.current / progress.total) * 100) : 0;
    return html`
      <div class="py-3 space-y-2">
        <div class="flex justify-between text-xs text-slate-400">
          <span>${progress.current} / ${progress.total} problems</span><span>${pct}%</span>
        </div>
        <div class="h-1.5 w-full bg-white/5 rounded-full overflow-hidden">
          <div class="h-full bg-cyan-500 transition-all" style=${`width:${pct}%`}></div>
        </div>
        ${progress.status && html`<p class="text-[11px] text-slate-500">${progress.status}</p>`}
      </div>
    `;
  }
  return html`
    <div class="py-3 space-y-3">
      <p class="text-xs text-emerald-400 font-medium">
        Found ${results.length} suggested correction${results.length === 1 ? "" : "s"}. Nothing is
        saved until you apply.
      </p>
      <div
        class="max-h-60 overflow-y-auto border border-white/5 rounded-lg bg-black/20 divide-y divide-white/5"
      >
        ${results.map(
          (res) => html`
            <div key=${res.id} class="p-2.5 space-y-1 text-xs">
              <div class="font-medium text-white">${res.title}</div>
              <div class="grid grid-cols-2 gap-2 text-[11px]">
                <div class="text-slate-400">
                  Now: ${res.currentTopic || "none"} · ${res.currentTags?.join(", ") || "no tags"}
                </div>
                <div class="text-cyan-300">
                  Suggested: ${res.suggestedTopic} · ${res.suggestedTags?.join(", ")}
                </div>
              </div>
            </div>
          `,
        )}
      </div>
      <div class="flex gap-2">
        <button
          onClick=${onApply}
          class="px-4 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium rounded-lg"
        >
          Apply ${results.length}
        </button>
        <button
          onClick=${onCancel}
          class="px-4 py-1.5 bg-white/5 border border-white/10 text-slate-300 text-xs rounded-lg"
        >
          Discard
        </button>
      </div>
    </div>
  `;
}

/**
 * "What state am I actually in?" for the GitHub connection.
 *
 * The store rejection was a reviewer who could not tell why repository creation
 * failed. The causes are fixed; this is the part that tells someone which one
 * they hit, in a form they can screenshot.
 *
 * It runs on demand, not on mount: it costs three GitHub API calls, and a
 * settings page that spends rate limit every time it is opened is its own bug.
 */
function ConnectionCheck() {
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null);

  const run = async () => {
    setBusy(true);
    try {
      const settings = (await Storage.getSettings()) || {};
      const oauth = await Storage.getAuthToken("github").catch(() => "");
      const pat = settings.github_token || "";
      setResults(
        await runHealthCheck({
          token: oauth || pat,
          tokenSource: oauth ? "GitHub sign-in" : pat ? "personal access token" : "",
          owner: settings.github_owner || settings.github_username || "",
          repo: settings.github_repo || settings.gitRepo || "",
        }),
      );
    } catch (e) {
      dbg.error("connection check failed", e?.message || e);
      setResults([
        {
          id: "error",
          label: "Connection check",
          status: "fail",
          detail: e?.message || "The check itself failed.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const TONE = {
    ok: "text-emerald-400",
    warn: "text-amber-400",
    fail: "text-rose-400",
    skipped: "text-slate-500",
  };
  const MARK = { ok: "✓", warn: "!", fail: "✗", skipped: "–" };
  const HEADLINE = {
    ok: "Everything the extension needs is in place.",
    warn: "It works, but something below is worth knowing about.",
    fail: "Something is broken. The line marked ✗ says which.",
    skipped: "",
  };

  return html`
    <div class="p-4 rounded-xl border border-white/8 bg-white/2 space-y-4">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h3 class="text-xs font-medium text-slate-400 uppercase tracking-widest">
            Connection check
          </h3>
          <p class="text-[11px] text-slate-500 leading-snug mt-1 max-w-[320px]">
            Asks GitHub what your token is, what it may do, and whether your repository is
            reachable. Nothing is changed and nothing is sent anywhere else.
          </p>
        </div>
        <button
          onClick=${run}
          disabled=${busy}
          class="px-3 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/10 text-cyan-300 border border-cyan-500/20 hover:bg-cyan-500/20 disabled:opacity-50 shrink-0"
        >
          ${busy ? "Checking…" : "Run check"}
        </button>
      </div>
      ${results &&
      html`
        <div class="space-y-2">
          <p class="text-xs ${TONE[overallStatus(results)]}">${HEADLINE[overallStatus(results)]}</p>
          ${results.map(
            (r) => html`
              <div key=${r.id} class="flex items-start gap-2">
                <span class="text-xs ${TONE[r.status]} w-3 shrink-0 mt-0.5">${MARK[r.status]}</span>
                <div class="min-w-0">
                  <p class="text-sm text-slate-300">${r.label}</p>
                  <p class="text-[11px] text-slate-500 leading-snug">${r.detail}</p>
                  ${r.fix &&
                  html`<p class="text-[11px] text-cyan-400/80 leading-snug">${r.fix}</p>`}
                </div>
              </div>
            `,
          )}
        </div>
      `}
    </div>
  `;
}
