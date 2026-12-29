/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * One answer to "is setup finished?", shared by the welcome checklist and the
 * library's "Complete setup" prompt. They used to disagree: the library dropped
 * its prompt the moment a repo was linked while the checklist still showed
 * unfinished steps, so the way back to the checklist vanished.
 *
 * A step counts as done when it is genuinely done or when the person pressed
 * "skip for now" on the welcome page. Linking a repo that already holds solves
 * marks the import and first-solve steps done too, because for that person they
 * are.
 */

import { Storage } from "./storage.js";
import { CONSTANTS } from "./constants.js";
import { createDebugger } from "../lib/debug.js";

const dbg = createDebugger("SetupState");

export const SKIPPED_KEY = "cl_welcome_skipped";
const COUNT_CACHE_KEY = "cl_repo_solve_count";
const COUNT_TTL_MS = 10 * 60 * 1000;

export function readSkipped() {
  try {
    return JSON.parse(localStorage.getItem(SKIPPED_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

export function writeSkipped(map) {
  try {
    localStorage.setItem(SKIPPED_KEY, JSON.stringify(map));
  } catch (_) {}
}

/**
 * How many solves the linked repository already holds, or null when it cannot be
 * told (no token, offline, no index.json yet). Cached for ten minutes per repo so
 * two open pages do not each cost a request.
 */
export async function fetchRepoSolveCount(owner, repo, token) {
  if (!owner || !repo || !token) return null;
  const id = `${owner}/${repo}`.toLowerCase();
  try {
    const cached = JSON.parse(localStorage.getItem(COUNT_CACHE_KEY) || "null");
    if (cached && cached.id === id && Date.now() - cached.at < COUNT_TTL_MS) return cached.count;
  } catch (_) {}
  try {
    const res = await fetch(
      `${CONSTANTS.GIT_PROVIDERS.github.apiBase}/repos/${owner}/${repo}/contents/index.json`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw+json",
        },
      },
    );
    if (res.status === 404) return cacheCount(id, 0);
    if (!res.ok) return null;
    const json = await res.json();
    const count = Number(
      json?.stats?.total ?? (Array.isArray(json?.problems) ? json.problems.length : 0),
    );
    return cacheCount(id, Number.isFinite(count) ? count : 0);
  } catch (e) {
    dbg.warn(`repo solve count unavailable: ${e?.message || e}`);
    return null;
  }
}

function cacheCount(id, count) {
  try {
    localStorage.setItem(COUNT_CACHE_KEY, JSON.stringify({ id, count, at: Date.now() }));
  } catch (_) {}
  return count;
}

/**
 * Pure: turn the facts into a checklist.
 *
 * @param {{ token: boolean, repo: boolean, hasAI: boolean, localProblems: number,
 *   committed: number, repoSolves: number|null, skipped: Record<string, boolean> }} f
 */
export function computeChecks(f) {
  const skipped = f.skipped || {};
  const inRepo = (f.repoSolves || 0) > 0;
  return {
    installed: true,
    github: !!f.token,
    repo: !!f.repo,
    ai: !!f.hasAI || !!skipped.ai,
    import: f.localProblems > 0 || inRepo || !!skipped.import,
    solve: f.committed > 0 || inRepo || !!skipped.solve,
  };
}

export const setupOutstanding = (checks) => Object.values(checks).some((v) => !v);

/** Gather the facts and compute. Used by both pages. */
export async function evaluateSetup(settings, problems) {
  const s = settings || {};
  const token = await Storage.getAuthToken("github").catch(() => "");
  const aiKeys = await Storage.getAIKeys().catch(() => null);
  const hasAI = !!(
    aiKeys && Object.values(aiKeys).some((v) => (Array.isArray(v) ? v.some((k) => !!k) : !!v))
  );
  let committed = 0;
  try {
    committed = Object.keys((await Storage.getCommittedSlugLangs()) || {}).length;
  } catch (_) {}
  const owner = s.github_owner || s.github_username || "";
  const repoName = s.github_repo || s.gitRepo || "";
  const repoSolves = token && repoName ? await fetchRepoSolveCount(owner, repoName, token) : null;
  const checks = computeChecks({
    token: !!token,
    repo: !!repoName,
    hasAI,
    localProblems: (problems || []).length,
    committed,
    repoSolves,
    skipped: readSkipped(),
  });
  return { checks, outstanding: setupOutstanding(checks), repoSolves, token: token || "" };
}
