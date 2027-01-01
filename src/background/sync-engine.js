/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Storage } from "../core/storage.js";
import { storage as browserStorage } from "../lib/browser-compat.js";
import { reconcileGfgDatesFromRepo } from "../core/gfg-date-repair.js";
import { CONSTANTS } from "../core/constants.js";
import { registry } from "../core/handler-registry.js";
import { createDebugger } from "../lib/debug.js";
import { decodeBase64Utf8 } from "../lib/base64.js";
import { getProblemCommitKey } from "../core/lang-utils.js";
import { flushPendingChatSync, importChatsFromRepo } from "../core/chat-sync.js";
import { importChatsLocal } from "../core/ai-chat-storage.js";

const dbg = createDebugger("SyncEngine");

/**
 * Records this device folded into another one (GFG duplicate merge) and then
 * deleted. Until a commit has taken them out of the repo's index.json they are
 * still listed there, and importing them back would undo the merge. The service
 * worker writes this map and clears it after the next successful resync; entries
 * also lapse on their own so nothing is suppressed forever.
 */
export const MERGED_AWAY_KEY = "cl.gfg.mergedAway";
const MERGED_AWAY_TTL_MS = 14 * 86_400_000;

async function _mergedAwayIds() {
  try {
    const res = await browserStorage.local.get(MERGED_AWAY_KEY);
    const map = res?.[MERGED_AWAY_KEY] || {};
    const cutoff = Date.now() - MERGED_AWAY_TTL_MS;
    return new Set(Object.keys(map).filter((id) => Number(map[id]) > cutoff));
  } catch (_) {
    return new Set();
  }
}

const COMPARE_FIELDS = [
  "title",
  "difficulty",
  "code",
  "tags",
  "lang",
  "aiReview",
  "notes",
  "methodTitle",
  "isDuplicate",
  "duplicateOf",
];

// Matching uses the same shared commit key the service worker commits by
// (getProblemCommitKey), so a record the SW would treat as one problem+lang is
// never split into a phantom remote-only copy here. A langless record now keys
// as its bare id instead of "" — two langless copies of the same problem on two
// devices match instead of re-importing forever.
const _syncCommitKey = getProblemCommitKey;

/**
 * Reduce one comparable field to a string, with every way of saying "nothing"
 * reduced to the same one.
 *
 * This is what a conflict is decided on, so the bar is: would a person looking
 * at these two records say they disagree? A record saved before `tags` existed
 * has no `tags`; the same record saved today has `tags: []`. `isDuplicate:
 * false` and no `isDuplicate` at all both mean the problem is not a duplicate.
 * Comparing the raw values called each of those a conflict, which is how a
 * library that had never been edited on a second device could report that every
 * single problem in it needed manual review.
 */
function _comparable(v) {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.length ? JSON.stringify(v) : "";
  if (typeof v === "object") {
    const json = JSON.stringify(v);
    return json === "{}" ? "" : json;
  }
  // `false` is the absence of the flag, not a value that disagrees with it.
  if (v === false) return "";
  if (typeof v === "string") return v.trim();
  return String(v);
}

function _fieldsEqual(a, b) {
  return COMPARE_FIELDS.every((k) => _comparable(a[k]) === _comparable(b[k]));
}

/**
 * Drop the fields a record coming back from index.json does not get to set.
 *
 * Everything the extension stores on a problem for its own bookkeeping is
 * underscore-prefixed, so this is a namespace rule rather than a list of
 * known-bad names — a field added later is covered without anyone remembering
 * to come back here. An allow-list would be the other way round, and would
 * silently drop whatever a future version legitimately adds.
 *
 * Two of these fields are why this matters rather than being tidiness:
 *
 *   `_committedPaths` is the list of files a problem last wrote. The
 *   maintenance pass deletes every path in it that the problem no longer
 *   writes, so a record naming `.github/workflows/release.yml` would have that
 *   file deleted from the user's repository on the next Resync All. It comes
 *   back on its own: `_inferCommittedPaths` derives it from the actual remote
 *   tree, which is the ground truth the stored copy is only a cache of.
 *
 *   `_conflictResolvedAt` is this device's record that the user already
 *   settled a disagreement. Dated far enough ahead it makes every later remote
 *   edit lose the timestamp comparison, and the problem stops raising
 *   conflicts for good.
 *
 * Only the remote side is stripped. The local copies of these fields are this
 * device's own truth, and stripping those too would resurrect every resolved
 * conflict on every sync.
 */
function _stripLocalFields(record) {
  const out = {};
  for (const key of Object.keys(record)) {
    if (!key.startsWith("_")) out[key] = record[key];
  }
  return out;
}

/**
 * Fetch index.json from the connected repo and categorise remote problems.
 * Returns { remoteOnly, conflicts } — does NOT write to storage (caller decides).
 *
 * @param {string} owner
 * @param {string} repo
 * @param {object} git  GitHandler instance (from registry)
 * @returns {Promise<{ remoteOnly: object[], conflicts: Array<{local: object, remote: object}> }>}
 */
export async function importFromRepo(owner, repo, git) {
  dbg.log(`importFromRepo(): fetching index.json from ${owner}/${repo}...`);

  let res;
  try {
    res = await git.getContents(owner, repo, "index.json");
  } catch (e) {
    dbg.warn(`importFromRepo(): API fetch failed:`, e?.message);
    res = null;
  }

  let raw = null;
  if (res && typeof res.content === "string" && res.content.trim()) {
    raw = decodeBase64Utf8(res.content);
    dbg.log(`importFromRepo(): ✓ loaded index.json from API`);
  } else {
    // Fallback: try raw.githubusercontent URL (public repos)
    try {
      dbg.log(`importFromRepo(): trying raw.githubusercontent fallback...`);
      const branch = CONSTANTS.REPO_BRANCH || "main";
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/index.json`;
      const r = await fetch(rawUrl);
      if (r.ok) raw = await r.text();
      dbg.log(`importFromRepo(): ✓ loaded index.json from raw.githubusercontent`);
    } catch (e) {
      dbg.warn("importFromRepo: raw.githubusercontent fallback failed", e?.message || e);
    }
  }

  if (!raw || !raw.trim()) {
    dbg.log("importFromRepo(): no index.json content found; treating as empty remote");
    return { remoteOnly: [], conflicts: [] };
  }
  let index;
  try {
    index = JSON.parse(raw);
  } catch (e) {
    dbg.warn("importFromRepo(): failed to parse index.json; treating as empty", e?.message || e);
    index = { problems: [] };
  }
  // index.json is repository content, not extension state: it can be edited by
  // hand, by a collaborator, or by anyone who can write to a repo the user is
  // persuaded to sync from. Everything below treats it that way — non-records
  // are dropped rather than crashing the whole import on the first `null`, and
  // local bookkeeping fields do not survive the trip.
  const rawRemote = (Array.isArray(index.problems) ? index.problems : [])
    .filter((p) => p && typeof p === "object" && !Array.isArray(p))
    .map(_stripLocalFields);
  dbg.log(`importFromRepo(): parsed ${rawRemote.length} remote problem(s)`);
  if (rawRemote.length > 0) {
    const sample = rawRemote.slice(0, 5).map((p) => p.id || p.titleSlug || "?");
    dbg.log(`importFromRepo(): index.json top-5 ids: [${sample.join(", ")}]`);
  } else {
    const keys = Object.keys(index).join(", ");
    const snippet = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
    dbg.warn(
      `importFromRepo(): index.json has 0 problems — top-level keys: [${keys}] — raw(truncated): ${snippet}`,
    );
  }

  // Ensure all remote problems have platform-scoped ids
  const platformIdRe = CONSTANTS.platformIdRegex();
  const remoteProblems = rawRemote.map((p) => {
    if (!p.id || !platformIdRe.test(p.id)) {
      return {
        ...p,
        id: CONSTANTS.makeProblemId(p.platform || "unknown", p.titleSlug || "unknown"),
      };
    }
    return p;
  });

  let localProblems = await Storage.getAllProblems();

  // The repo is the source of truth for GFG solve dates. A local record still
  // holding the old import-time stamp takes the repo's corrected date (or its
  // "unknown") instead of raising a conflict or pushing the stale stamp back.
  try {
    const fixes = reconcileGfgDatesFromRepo(localProblems, remoteProblems);
    for (const rec of fixes) await Storage.saveProblem(rec, { replace: true });
    if (fixes.length) {
      dbg.log(`importFromRepo(): took ${fixes.length} corrected GFG solve date(s) from the repo`);
      localProblems = await Storage.getAllProblems();
    }
  } catch (e) {
    dbg.warn("importFromRepo(): GFG date reconcile failed (non-blocking):", e?.message);
  }
  const localByCommitKey = new Map(
    localProblems.map((p) => [_syncCommitKey(p), p]).filter(([key]) => Boolean(key)),
  );
  // The commit key is `id::lang`, but the problems store is keyed on `id`
  // alone, so two records that differ only in language are one row. Matching on
  // the commit key by itself called the second one remote-only, and
  // `Storage.saveProblem` then merged it over the first — a solve replaced
  // without asking. This second map catches the case: same slot, different
  // commit key still has to go past the user.
  const localById = new Map(localProblems.map((p) => [p.id, p]).filter(([id]) => Boolean(id)));
  dbg.log(`importFromRepo(): mapped ${localByCommitKey.size} local problem(s) by commit key`);

  const remoteOnly = [];
  const conflicts = [];
  const mergedAway = await _mergedAwayIds();

  for (const remote of remoteProblems) {
    if (mergedAway.has(remote.id)) continue;
    const local = localByCommitKey.get(_syncCommitKey(remote)) || localById.get(remote.id);
    if (!local) {
      remoteOnly.push(remote);
      continue;
    }
    if (!_fieldsEqual(local, remote)) {
      // Skip re-detecting a conflict that was already resolved locally but not yet pushed.
      // _conflictResolvedAt is set by applyImport() when called from conflict resolution.
      // Once RESYNC_ALL pushes the local version, remote will match local and this branch
      // won't fire anymore.
      // remote.timestamp may be Unix seconds (Codeforces) while
      // _conflictResolvedAt is always ms — compare in one unit, or a
      // seconds-side remote loses every comparison and its conflicts are
      // suppressed forever after a single resolution.
      const remoteTs = remote.timestamp
        ? remote.timestamp > 1e10
          ? remote.timestamp
          : remote.timestamp * 1000
        : 0;
      if (local._conflictResolvedAt && local._conflictResolvedAt > remoteTs) {
        dbg.log(
          `importFromRepo(): skipping re-detection for ${local.id} — resolved locally, push pending`,
        );
        continue;
      }
      conflicts.push({ local, remote });
    }
  }

  dbg.log(`importFromRepo(): ✓ complete — ${remoteOnly.length} new, ${conflicts.length} conflicts`);
  return { remoteOnly, conflicts };
}

/**
 * Link multi-language solutions for the same problem.
 * Groups problems by platform+titleSlug. If the same problem was solved in
 * multiple languages, each copy gets a `linkedSolutions` array of the other
 * problem IDs so the UI can show "also solved in X".
 *
 * Mutates the problems array in place.
 */
function _linkMultiLangSolutions(problems) {
  // Group by platform+titleSlug (the stable canonical identity)
  const bySlug = new Map();
  for (const p of problems) {
    const key = `${p.platform || ""}::${p.titleSlug || p.id || ""}`;
    if (!bySlug.has(key)) bySlug.set(key, []);
    bySlug.get(key).push(p);
  }
  for (const group of bySlug.values()) {
    if (group.length < 2) continue;
    for (const p of group) {
      p.linkedSolutions = group
        .filter((other) => other !== p)
        .map((other) => other.id)
        .filter(Boolean);
    }
  }
}

/**
 * Bulk-save resolved problems into local storage.
 * Call this after user resolves conflicts in ConflictResolutionModal.
 * Takes a scheduled backup before writing so the user can undo.
 *
 * @param {object[]} resolvedProblems
 */
export async function applyImport(resolvedProblems, { fromConflictResolution = false } = {}) {
  dbg.log(
    `applyImport(): saving ${resolvedProblems.length} resolved problem(s)${fromConflictResolution ? " (conflict resolution)" : ""}...`,
  );

  // Snapshot existing data before overwriting — rolling backup
  try {
    const existing = await Storage.getAllProblems();
    if (existing.length > 0) {
      await Storage.addScheduledBackup(existing, "pre-import");
      dbg.log(`applyImport(): ✓ pre-import backup created (${existing.length} problems)`);
    }
  } catch (e) {
    dbg.warn("applyImport(): backup failed (non-blocking):", e?.message);
  }

  // Link multi-language solutions before saving
  _linkMultiLangSolutions(resolvedProblems);

  // Stamp resolved problems so importFromRepo won't re-flag them until they're pushed
  const now = Date.now();
  const toSave = fromConflictResolution
    ? resolvedProblems.map((p) => ({ ...p, _conflictResolvedAt: now }))
    : resolvedProblems;

  let saved = 0;
  for (const p of toSave) {
    try {
      await Storage.saveProblem(p);
      saved++;
    } catch (e) {
      dbg.warn(`applyImport(): failed to save ${p.id}:`, e?.message);
    }
  }
  dbg.log(`applyImport(): ✓ saved ${saved}/${resolvedProblems.length} problems`);
}

export const SyncEngine = {
  async performSync() {
    dbg.log(`performSync(): initiating periodic cross-device sync...`);
    const settings = await Storage.getSettings();
    if (settings.gitEnabled === false || settings.gitEnabled === 0) {
      dbg.log(`performSync(): git disabled, skipping sync`);
      return;
    }

    const git = registry.getGitProvider(settings.gitProvider || "github");
    if (!git) {
      dbg.warn(`performSync(): git provider not available`);
      return;
    }
    const token = await git.getToken().catch(() => null);
    if (!token) {
      dbg.warn(`performSync(): no token, skipping sync`);
      return;
    }

    const owner = settings.github_owner || settings.github_username;
    const repo = settings.github_repo || settings.gitRepo;
    if (!owner || !repo) {
      dbg.warn(`performSync(): owner or repo not configured (owner=${owner}, repo=${repo})`);
      return;
    }

    try {
      dbg.log(`performSync(): importing from ${owner}/${repo}...`);
      const { remoteOnly, conflicts } = await importFromRepo(owner, repo, git);
      dbg.log(
        `performSync(): import complete — ${remoteOnly.length} new, ${conflicts.length} conflicts`,
      );

      // Import the non-conflicted records first: a single conflicted problem
      // must not hold every other device's new solves hostage until the user
      // opens the conflict modal.
      if (remoteOnly.length > 0) {
        await applyImport(remoteOnly);
      }

      if (conflicts.length > 0) {
        await Storage.updateSettings({ _pendingConflicts: conflicts.length });
        dbg.warn(
          `performSync(): ${conflicts.length} conflict(s) need user action — ` +
            `imported ${remoteOnly.length} non-conflicted problem(s) anyway`,
        );
        return;
      }

      // Clear any stale conflict flag
      if (settings._pendingConflicts) {
        await Storage.updateSettings({ _pendingConflicts: 0 });
      }
      dbg.log(`performSync(): ✓ sync complete — imported ${remoteOnly.length} new problems`);

      // Sync AI chats: push pending local chats, pull new remote chats
      flushPendingChatSync(owner, repo, git).catch((e) =>
        dbg.warn("performSync(): chat flush failed:", e?.message),
      );
      // Bound, not passed bare: `getContents` is a method on the handler, and
      // referencing it as a free identifier threw a ReferenceError inside this
      // try block — which reported every successful sync as a failed one.
      importChatsFromRepo(
        owner,
        repo,
        token,
        (o, r, p) => git.getContents(o, r, p),
        importChatsLocal,
      ).catch((e) => dbg.warn("performSync(): chat import failed:", e?.message));
    } catch (e) {
      dbg.warn("performSync(): ✗ sync failed:", e?.message);
    }
  },
};
