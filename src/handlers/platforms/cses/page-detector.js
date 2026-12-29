/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * CSES page detection.
 *   /problemset/task/{id}        → PROBLEM
 *   /problemset/result/{id}      → SUBMISSION (verdict + code)
 */

export const PAGE_TYPES = { PROBLEM: "problem", SUBMISSION: "submission", UNKNOWN: "unknown" };

export function detectPage(pathname) {
  let m = pathname.match(/^\/problemset\/result\/(\d+)\/?$/);
  if (m) return { type: PAGE_TYPES.SUBMISSION, submissionId: m[1] };
  m = pathname.match(/^\/problemset\/task\/(\d+)\/?/);
  if (m) return { type: PAGE_TYPES.PROBLEM, slug: m[1] };
  return { type: PAGE_TYPES.UNKNOWN };
}

export function isSolveCapablePage(pathname) {
  return detectPage(pathname).type === PAGE_TYPES.SUBMISSION;
}
