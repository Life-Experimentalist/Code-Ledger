/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * AtCoder page detection.
 *
 *   /contests/{contest}/tasks/{taskId}            → PROBLEM
 *   /contests/{contest}/submissions/{id}          → SUBMISSION
 *   /contests/{contest}/submissions/me            → MY_SUBMISSIONS
 *   /contests/{contest}/submissions?...           → SUBMISSION_LIST
 *
 * The slug is the task id ("abc300_a"); makeProblemId gives "ac-abc300_a".
 */

export const PAGE_TYPES = {
  PROBLEM: "problem",
  SUBMISSION: "submission",
  MY_SUBMISSIONS: "mysubmissions",
  UNKNOWN: "unknown",
};

export function detectPage(pathname) {
  let m = pathname.match(/^\/contests\/([^/]+)\/submissions\/me\/?$/);
  if (m) return { type: PAGE_TYPES.MY_SUBMISSIONS, contest: m[1] };

  m = pathname.match(/^\/contests\/([^/]+)\/submissions\/(\d+)\/?$/);
  if (m) return { type: PAGE_TYPES.SUBMISSION, contest: m[1], submissionId: m[2] };

  m = pathname.match(/^\/contests\/([^/]+)\/tasks\/([^/]+)\/?$/);
  if (m) return { type: PAGE_TYPES.PROBLEM, contest: m[1], slug: m[2] };

  return { type: PAGE_TYPES.UNKNOWN };
}

export function isSolveCapablePage(pathname) {
  const t = detectPage(pathname).type;
  return t === PAGE_TYPES.SUBMISSION || t === PAGE_TYPES.MY_SUBMISSIONS;
}
