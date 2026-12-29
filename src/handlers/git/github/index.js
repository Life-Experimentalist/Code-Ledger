/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * index.js — GitHubHandler
 *
 * Implements the BaseGitHandler interface using the GitHub Trees API for
 * atomic multi-file commits.  Internal helpers live in:
 *
 *   api-client.js     — authenticated HTTP calls (with retry)
 *   commit-builder.js — pure payload assemblers
 *   infra-builder.js  — README / Pages / bootstrap file generation
 *   pages-template.js — HTML + Markdown template strings
 *
 * @ts-check
 */

import { BaseGitHandler } from "../../_base/BaseGitHandler.js";
import { Storage } from "../../../core/storage.js";
import { CONSTANTS } from "../../../core/constants.js";
import * as api from "./api-client.js";
import { resolveRepoTopics, buildInfraFiles } from "./infra-builder.js";
import { bestStreakFrom } from "./pages-template.js";
import { buildTreeItems, buildCommitPayload } from "./commit-builder.js";
import { buildAIReadyFiles } from "./ai-ready.js";
import { createDebugger } from "../../../lib/debug.js";
import { withLock } from "../../../core/async-lock.js";

const dbg = createDebugger("GitHubHandler");

const BRANCH = CONSTANTS.REPO_BRANCH || "main";
const NEW_REPO_WAIT_MS = 3000; // GitHub needs a moment after auto_init

export class GitHubHandler extends BaseGitHandler {
  constructor() {
    super("github", "GitHub");
    this.dbg = dbg;
  }

  // ── Settings schema ───────────────────────────────────────────────────────

  getSettingsSchema() {
    return {
      id: this.id,
      title: "GitHub Integration",
      order: 1,
      description: "Connect your GitHub account to sync solutions.",
      fields: [
        {
          key: "github_token",
          label: "GitHub Authentication",
          type: "oauth",
          provider: "github",
          default: "",
          description:
            'Authenticate with GitHub to sync code. Grants "public_repo" by default; ' +
            "private repositories need the wider “repo” scope.",
        },
        {
          key: "github_repo",
          label: "Repository Name",
          type: "text",
          default: "CodeLedger-Sync",
          description: "Exact repository name (e.g. CodeLedger-Sync).",
        },
        {
          key: "github_owner",
          label: "Organization / Owner (optional)",
          type: "text",
          default: "",
          description: "Leave blank for your personal account. Set to an org login for org repos.",
          advanced: true,
        },
        {
          key: "github_repo_private",
          label: "Create as Private Repository",
          type: "toggle",
          // Off by default: the default OAuth scope is public_repo, which cannot
          // create a private repository. Defaulting this on made the very first
          // commit fail with a 403 that read as a permissions problem.
          default: false,
          description:
            "When auto-creating the repository, make it private. Requires the wider “repo” scope.",
          advanced: true,
        },
        {
          key: "github_pages",
          label: "Enable GitHub Pages",
          type: "toggle",
          default: true,
          description:
            "Serve a public stats page at {owner}.github.io/{repo}/ or at custom domain — enabled automatically when creating a new repo.",
          advanced: true,
        },
        {
          key: "pages_show_verification",
          label: "Show commit verification in report",
          type: "toggle",
          default: false,
          description:
            "Include a verification summary of recent commits (verified vs total) in the Pages report.",
          advanced: true,
        },
        {
          key: "github_repo_topics_extra",
          label: "Extra repository tags",
          type: "text",
          default: "",
          description: "Optional comma-separated tags to add to GitHub repo topics.",
          advanced: true,
          placeholder: "arrays, dynamic-programming, competitive-programming",
        },
        {
          key: "github_coauthor_enabled",
          label: "Include optional co-author trailer",
          type: "toggle",
          default: true,
          description: "Append a Co-authored-by trailer to commits (opt out any time).",
          advanced: true,
        },
        {
          key: "github_coauthor_trailer",
          label: "Co-author trailer",
          type: "text",
          default: "Co-authored-by: VKrishna04 <75069043+VKrishna04@users.noreply.github.com>",
          description:
            "Full trailer line to append to commit messages. Example: Co-authored-by: Name <email>",
          advanced: true,
          placeholder: "Co-authored-by: VKrishna04 <75069043+VKrishna04@users.noreply.github.com>",
        },
      ],
    };
  }

  // ── Token resolution ──────────────────────────────────────────────────────

  // OAuth first, then the manual PAT from settings — the documented contract.
  // If this returns null the caller must prompt re-authentication.
  async getToken() {
    const oauth = await Storage.getAuthToken("github");
    if (oauth) return oauth;
    const settings = await Storage.getSettings();
    return settings["github_token"] || null;
  }

  /**
   * Validate the stored OAuth token against GET /user.
   * Returns { valid: true, login, avatar_url } or { valid: false }.
   * On HTTP 401 the stored token is cleared automatically.
   */
  async validateToken() {
    const token = await this.getToken();
    if (!token) return { valid: false };
    try {
      const user = await api.getCurrentUser(token);
      return { valid: true, login: user.login, avatar_url: user.avatar_url };
    } catch (err) {
      if (err.status === 401) {
        dbg.warn("validateToken(): token rejected by GitHub — clearing");
        await Storage.setAuthToken("github", "");
      }
      return { valid: false };
    }
  }

  // ── Co-author trailer ─────────────────────────────────────────────────────

  _withOptionalCoAuthor(message, settings = {}) {
    if (settings.github_coauthor_enabled === false) return message;
    const trailer = String(settings.github_coauthor_trailer || "").trim();
    if (!/^Co-authored-by:\s+.+\s+<.+>$/.test(trailer)) return message;
    if (message.includes(trailer)) return message;
    return `${message}\n\n${trailer}`;
  }

  // ── index.json meta from the commit itself ───────────────────────────────

  /**
   * Derive the README/infra stats from the fresh `index.json` this commit is
   * already carrying, when the caller did not pass `indexMetaOverride`.
   *
   * Reading the repository's copy instead has two failure modes: the stats lag
   * one commit behind, and the contents API returns an empty `content` for any
   * file over 1 MB — which a full index.json crosses easily, after which every
   * README rebuild would bake zeros into the solved/easy/medium/hard shields.
   *
   * @param {Array<{path: string, content: string}>} files
   * @returns {object|null} shape matching `_readIndexMeta`, or null
   */
  _indexMetaFromFiles(files) {
    const entry = (files || []).find((f) => f?.path === "index.json" && f?.content);
    if (!entry) return null;
    try {
      const parsed = JSON.parse(entry.content);
      return {
        stats: parsed.stats || null,
        summary: parsed.meta?.summary || null,
        updatedAt: parsed.updatedAt || null,
        // Computed before the slice: the streak needs every solve, and the
        // ten most recent would report at most ten days.
        bestStreak: bestStreakFrom(parsed.problems || []),
        problems: (parsed.problems || []).slice(0, 10),
      };
    } catch (_) {
      return null;
    }
  }

  // ── Generic provider interface ────────────────────────────────────────────

  async getContents(owner, repo, path) {
    return api.getContents(owner, repo, path, await this.getToken());
  }

  async getCurrentUser() {
    return api.getCurrentUser(await this.getToken());
  }

  async apiFetch(path, opts = {}) {
    return api.apiFetch(path, await this.getToken(), opts);
  }

  // ── Primary commit method ─────────────────────────────────────────────────

  /**
   * Atomically commit files to GitHub using the Trees API.
   *
   * @param {Array<{path:string, content:string}>} files  Files to upsert
   * @param {string} message     Commit message
   * @param {string} repoName    Target repository name
   * @param {object} [opts]
   * @param {Date|string|number} [opts.date]         Backdate the commit
   * @param {string[]}           [opts.deletes]      Paths to delete
   * @param {string}             [opts.ownerOverride] Override the owner
   * @param {boolean}            [opts.isMirror]     Skip infra file generation
   * @param {boolean}            [opts.skipInfra]    Skip infra file generation
   */
  async commit(files, message, repoName, opts = {}) {
    const token = await this.getToken();
    if (!token) throw new Error("Not authenticated with GitHub");

    const settings = await Storage.getSettings();
    const userRes = await api.getCurrentUser(token);

    const owner = opts.ownerOverride?.trim() || settings["github_owner"]?.trim() || userRes.login;
    // gitRepo is the legacy camelCase key. Omitting it here silently committed a
    // legacy user's solutions to the default repository name instead of theirs.
    const name = (
      repoName ||
      settings["github_repo"] ||
      settings["gitRepo"] ||
      CONSTANTS.DEFAULT_REPO_NAME
    ).replace(/\s+/g, "-");

    dbg.log(`commit(): ${files?.length || 0} file(s) → ${owner}/${name} (${BRANCH})`);

    // One commit at a time per branch. Two solves finishing together read the
    // same branch HEAD, build two trees on the same base, and then race to move
    // the ref — the loser gets a 422, and the tree it built no longer describes
    // the branch it was built from. The retry loop below exists for GitHub's
    // own ref propagation lag; it is not a substitute for not racing ourselves.
    return withLock(`codeledger:commit:${owner}/${name}/${BRANCH}`, () =>
      this._commitToBranch(files, message, { owner, name, token, settings, userRes, opts }),
    );
  }

  /**
   * The body of a commit, run while this branch's lock is held.
   *
   * @param {Array<{path: string, content: string}>} files
   * @param {string} message
   * @param {{owner: string, name: string, token: string, settings: Record<string, any>, userRes: any, opts: any}} ctx
   */
  async _commitToBranch(files, message, ctx) {
    const { owner, name, token, settings, userRes, opts } = ctx;

    // ── Resolve branch HEAD (create repo if missing) ──────────────────────
    let latestSha;
    let isNewRepo = false;
    // Distinct from "the branch is missing": a repository with zero commits
    // rejects every git-data write, so it needs seeding before a tree can be
    // built.  A repo that has commits on some other branch does not.
    let isEmptyRepo = false;

    if (opts.knownParentSha) {
      // Caller tracked the last commit SHA — skip the round-trip to GitHub.
      // This prevents 422 "not a fast-forward" during sequential individual
      // commits where GitHub's ref propagation hasn't caught up yet.
      latestSha = opts.knownParentSha;
      dbg.log(`commit(): using caller-provided parent ${latestSha.slice(0, 7)}`);
    } else {
      try {
        const ref = await api.getRepoRef(owner, name, BRANCH, token);
        latestSha = ref.object.sha;
        dbg.log(`commit(): branch HEAD = ${latestSha.slice(0, 7)}`);
      } catch (err) {
        // A repository with no commits at all answers the git-data endpoints
        // with 409 "Git Repository is empty" rather than 404 — the repo is
        // there, it just has nothing in it.  Nothing to create; it needs a
        // first commit seeded below.  health-check.js and the onboarding
        // modal already read 409 this way.
        if (err.status === 409) {
          dbg.log(`commit(): ${owner}/${name} is empty (409) — seeding`);
          isNewRepo = true;
          isEmptyRepo = true;
          latestSha = null;
        } else if (err.status !== 404) {
          throw err;
        }
      }

      // 404 means the repository itself is missing, so create it first.
      if (latestSha === undefined) {
        dbg.log(`commit(): repo not found — creating ${owner}/${name}…`);
        const isOrg = owner !== userRes.login;
        // Opt-in, not opt-out: the default OAuth scope cannot create a private repo.
        const isPrivate = settings["github_repo_private"] === true;
        try {
          await api.createRepository(name, token, isOrg ? owner : null, isPrivate);
        } catch (createErr) {
          // 422 "name already exists": the repo is there but the branch is not.
          // Reached when the ref lookup 404s despite the repo existing — a
          // repository that has commits on some other branch, or one GitHub
          // has not finished exposing. (A repo with no commits at all answers
          // 409 instead and is handled above, before we ever get here.) Build a
          // root commit instead. Anything but a 422 is a real failure.
          if (createErr.status !== 422) throw createErr;
          dbg.log(`commit(): ${owner}/${name} exists but is empty — root commit`);
          isNewRepo = true;
          latestSha = null;
        }

        if (latestSha === undefined) {
          isNewRepo = true;

          // auto_init's first commit is not visible immediately and the delay is
          // not fixed, so poll rather than sleep a guessed interval.
          latestSha = await this._awaitInitialCommit(owner, name, token);
          dbg.log(`commit(): new repo HEAD = ${latestSha.slice(0, 7)}`);

          // Cosmetic — a failure here must not lose the user's solution.
          try {
            await this._configureRepo(owner, name, token, settings);
          } catch (cfgErr) {
            dbg.warn(`commit(): repo configuration failed (non-fatal):`, cfgErr.message);
          }
        }
      }
    }

    // A repository with no commits refuses every git-data write, not just the
    // ref lookup that detected it: POST /git/blobs and POST /git/trees answer
    // 409 "Git Repository is empty" as well.  The Trees API therefore cannot
    // author the root commit that this path used to attempt — verified against
    // a live empty repo, where only PUT /contents succeeds.  Seed one file with
    // it and the branch has a head, so the rest of this method runs as the
    // ordinary non-empty case.  A repo whose *branch* is merely missing (404,
    // commits on some other branch) still takes the parentless path below.
    if (isEmptyRepo) {
      latestSha = await api.bootstrapEmptyRepo(owner, name, BRANCH, token);
      dbg.log(`commit(): seeded empty repo — HEAD = ${latestSha.slice(0, 7)}`);
    }

    // ── Build tree ────────────────────────────────────────────────────────
    // latestSha is still null when the branch does not exist but the repo has
    // commits elsewhere: no parent commit, no base tree.
    const commitObj = latestSha ? await api.getCommit(owner, name, latestSha, token) : null;
    const baseTreeSha = commitObj?.tree?.sha || null;

    const treeItems = buildTreeItems(files, opts.deletes);

    // Add infrastructure files unless this is a mirror commit or explicitly skipped
    let gamificationState = null;
    if (!opts.isMirror && !opts.skipInfra) {
      const infra = await buildInfraFiles(
        owner,
        name,
        BRANCH,
        token,
        settings,
        isNewRepo,
        opts.indexMetaOverride ?? this._indexMetaFromFiles(files),
      );
      treeItems.push(...infra.items);
      gamificationState = infra.gamification;
      dbg.log(`commit(): +${infra.items.length} infra file(s) (isNewRepo=${isNewRepo})`);

      // llms.txt, AGENTS.md, problems.json, stats.json … derived from the
      // index.json riding in this same commit, so they can never disagree with it.
      // Best-effort: a malformed index must not cost the user their solve.
      const indexFile = (files || []).find((f) => f?.path === "index.json" && f?.content);
      if (indexFile && settings?.ai_ready !== false) {
        try {
          const aiFiles = buildAIReadyFiles(indexFile.content, {
            owner,
            repo: name,
            pagesUrl: settings?.github_pages_url || "",
            branch: BRANCH,
          });
          treeItems.push(...aiFiles);
          dbg.log(`commit(): +${aiFiles.length} AI-readable file(s)`);
        } catch (e) {
          dbg.warn(`commit(): AI-readable files skipped: ${e?.message || e}`);
        }
      }
    }

    // ── Create tree → commit → update ref ────────────────────────────────
    const treeRes = await api.createTree(owner, name, treeItems, baseTreeSha, token);
    dbg.log(`commit(): tree ${treeRes.sha.slice(0, 7)}`);

    const commitMsg = this._withOptionalCoAuthor(message, settings);

    // ── Push commit with up to 3 attempts on 422 non-fast-forward ─────────
    // GitHub's distributed ref store can lag across edge nodes: the node that
    // accepted updateRef(sha_N) may not be the one we hit for the next call,
    // so it still sees the old HEAD and rejects a fast-forward.  Fetching a
    // fresh ref and rebuilding the commit on each 422 lets the system catch up.
    let parentSha = latestSha;
    let currentTreeSha = treeRes.sha;
    let commitRes;

    for (let attempt = 0; attempt < 3; attempt++) {
      const payload = buildCommitPayload(commitMsg, currentTreeSha, parentSha, opts, userRes);
      commitRes = await api.createCommit(owner, name, payload, token);
      dbg.log(`commit(): commit ${commitRes.sha.slice(0, 7)} (attempt ${attempt + 1})`);

      try {
        // A root commit creates the branch; PATCH would 404 with no ref to move.
        if (parentSha) await api.updateRef(owner, name, BRANCH, commitRes.sha, token);
        else await api.createRef(owner, name, BRANCH, commitRes.sha, token);
        break; // success
      } catch (refErr) {
        // 422 covers both "not a fast-forward" and "Reference already exists"
        // (someone else's root commit won the race) — the refresh below picks
        // up the new HEAD and rebuilds on top of it either way.
        if (refErr.status !== 422 || attempt === 2) throw refErr;
        dbg.warn(`commit(): 422 non-fast-forward (attempt ${attempt + 1}) — refreshing ref`);
        await _sleep(500 * (attempt + 1)); // 500ms, then 1000ms
        const freshRef = await api.getRepoRef(owner, name, BRANCH, token);
        parentSha = freshRef.object.sha;
        const freshCommit = await api.getCommit(owner, name, parentSha, token);
        const retryTree = await api.createTree(owner, name, treeItems, freshCommit.tree.sha, token);
        currentTreeSha = retryTree.sha;
      }
    }

    dbg.log(`commit(): ✅ ${owner}/${name} @ ${BRANCH}`);

    // Only now that the ref moved. Recording this before the push would leave
    // the badges in the repository with nothing left to say they are there, so
    // a later "remove them" would find no work to do.
    if (gamificationState) {
      try {
        await Storage.updateSettings((fresh) =>
          fresh.badgesPublished !== gamificationState.badgesPublished ||
          fresh.workflowPublished !== gamificationState.workflowPublished
            ? gamificationState
            : null,
        );
      } catch (e) {
        dbg.warn(`commit(): badge state not persisted (non-fatal):`, e?.message);
      }
    }

    // Enable Pages on new repo — fire-and-forget
    if (isNewRepo && settings["github_pages"] !== false) {
      api
        .enablePages(owner, name, BRANCH, token)
        .then(() => dbg.log(`commit(): GitHub Pages enabled`))
        .catch((e) => dbg.warn(`commit(): Pages enable failed (non-fatal):`, e.message));
    }

    return commitRes.sha;
  }

  // ── Historical commit helper ──────────────────────────────────────────────

  /**
   * Commit a sequence of historical entries in chronological order.
   * Infra files are intentionally skipped — the caller should do one
   * regular `commit()` afterwards to bring infra up to date.
   *
   * @param {Array<{files, message, repoName, date, ownerOverride?}>} commits
   */
  async commitHistorical(commits) {
    if (!commits?.length) return;

    const sorted = [...commits].sort((a, b) => new Date(a.date) - new Date(b.date));

    for (const entry of sorted) {
      await this.commit(entry.files, entry.message, entry.repoName, {
        date: entry.date,
        ownerOverride: entry.ownerOverride,
        skipInfra: true, // historical commits must not regenerate infra
      });
    }
  }

  // ── Repository maintenance ────────────────────────────────────────────────

  async ensureRepoTopics(repoName) {
    const token = await this.getToken();
    if (!token) return;
    const settings = await Storage.getSettings();
    const userRes = await api.getCurrentUser(token);
    const owner = settings["github_owner"]?.trim() || userRes.login;
    const name = (
      repoName ||
      settings["github_repo"] ||
      settings["gitRepo"] ||
      CONSTANTS.DEFAULT_REPO_NAME
    ).replace(/\s+/g, "-");

    await api.setRepositoryTopics(owner, name, resolveRepoTopics(settings), token);
    dbg.log(`ensureRepoTopics(): updated topics for ${owner}/${name}`);
  }

  /**
   * Wait for a freshly auto_init'd repository to expose its first commit.
   * Returns the branch HEAD sha; throws the last not-ready error if it never
   * appears.
   */
  async _awaitInitialCommit(owner, name, token) {
    let lastErr;
    for (let attempt = 0; attempt < 5; attempt++) {
      await _sleep(attempt === 0 ? NEW_REPO_WAIT_MS : 1500);
      try {
        const ref = await api.getRepoRef(owner, name, BRANCH, token);
        return ref.object.sha;
      } catch (err) {
        // 404 (branch not exposed yet) and 409 ("Git Repository is empty") are
        // both states a repository passes through while its first commit
        // settles. Either one means "not ready", not "give up".
        if (err.status !== 404 && err.status !== 409) throw err;
        lastErr = err;
        dbg.warn(`_awaitInitialCommit(): ${BRANCH} not ready yet (attempt ${attempt + 1})`);
      }
    }
    throw lastErr;
  }

  async _configureRepo(owner, name, token, settings) {
    await api.updateRepository(
      owner,
      name,
      {
        has_wiki: false,
        has_projects: false,
        has_discussions: false,
        allow_merge_commit: false,
        allow_rebase_merge: true,
        allow_squash_merge: true,
        delete_branch_on_merge: true,
      },
      token,
    );

    await api.setRepositoryTopics(owner, name, resolveRepoTopics(settings), token);
    dbg.log(`_configureRepo(): ✓ ${owner}/${name} configured`);
  }
}

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
