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
