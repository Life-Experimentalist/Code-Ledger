/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Small pure helpers for repository selection, kept out of the onboarding
 * modal so they can be tested without a DOM.
 */

/** GitHub logins are case-insensitive: "VKrishna04" and "vkrishna04" are one account. */
export function sameLogin(a, b) {
  return !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
}

/**
 * Files GitHub itself puts in a repository when "Add a README / .gitignore /
 * license" is ticked at creation. A repo holding only these is empty for our
 * purposes: refusing it as "not empty" rejected the most common way people
 * create a repo by hand.
 */
const STARTER_RE =
  /^(readme(\.(md|markdown|txt|rst))?|license(\.(md|txt))?|\.gitignore|\.gitattributes)$/i;

/**
 * @param {Array<{name: string, type?: string}>} contents  GET /contents listing of the root
 * @returns {boolean} true when every entry is a GitHub starter file
 */
export function isStarterOnly(contents) {
  if (!Array.isArray(contents)) return false;
  return contents.every((f) => (!f.type || f.type === "file") && STARTER_RE.test(f.name || ""));
}

/**
 * Can CodeLedger commit to this repository? An archived repo is read-only and a
 * repo the token cannot push to 403s at the first commit, long after the user
 * picked it. `permissions` is absent on some endpoints; absence is not denial.
 *
 * @param {{archived?: boolean, disabled?: boolean, permissions?: {push?: boolean}}} repo
 */
export function isWritableRepo(repo) {
  if (!repo) return false;
  if (repo.archived || repo.disabled) return false;
  return repo.permissions?.push !== false;
}

/**
 * Organisations the user belongs to, read off a repository list.
 *
 * `GET /user/repos?affiliation=organization_member` includes every repo the
 * token can see in an organisation, so the owners of type Organization are the
 * user's orgs even when `GET /user/orgs` comes back empty (no `read:org`).
 *
 * @param {Array<{owner?: {login?: string, type?: string}}>} repos
 * @returns {Array<{login: string}>} unique, sorted case-insensitively
 */
export function orgsFromRepos(repos) {
  const seen = new Map();
  for (const r of repos || []) {
    const o = r?.owner;
    if (o?.type === "Organization" && o.login && !seen.has(o.login.toLowerCase())) {
      seen.set(o.login.toLowerCase(), { login: o.login });
    }
  }
  return [...seen.values()].sort((a, b) =>
    a.login.localeCompare(b.login, undefined, { sensitivity: "base" }),
  );
}

/** Union of two org lists by login, case-insensitive. */
export function mergeOrgs(...lists) {
  const seen = new Map();
  for (const list of lists) {
    for (const o of list || []) {
      if (o?.login && !seen.has(o.login.toLowerCase())) seen.set(o.login.toLowerCase(), o);
    }
  }
  return [...seen.values()].sort((a, b) =>
    a.login.localeCompare(b.login, undefined, { sensitivity: "base" }),
  );
}

/** Topic CodeLedger puts on repositories it creates (see DEFAULT_REPO_TOPICS). */
const LEDGER_TOPICS = ["codeledger", "code-ledger"];

/** True when the repository's topics mark it as a CodeLedger repository. */
export function hasLedgerTopic(repo) {
  return Array.isArray(repo?.topics) && repo.topics.some((t) => LEDGER_TOPICS.includes(t));
}

/**
 * Does a parsed root `index.json` look like CodeLedger's? The init commit
 * writes `{ version, owner, repo, createdAt, ... }`; requiring `version` plus
 * one of the others avoids matching an unrelated project's index.json.
 */
export function looksLikeLedgerIndex(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false;
  return "version" in json && ("repo" in json || "owner" in json || "problems" in json);
}

/**
 * Detected ledgers first (most recently updated first within each group),
 * everything else after in the order given.
 *
 * @param {Array<object>} repos
 * @param {Set<string>} detectedNames lowercase repo names known to be ledgers
 */
export function rankRepos(repos, detectedNames) {
  const isLedger = (r) => detectedNames.has(String(r.name).toLowerCase());
  return [...repos].sort((a, b) => Number(isLedger(b)) - Number(isLedger(a)));
}
