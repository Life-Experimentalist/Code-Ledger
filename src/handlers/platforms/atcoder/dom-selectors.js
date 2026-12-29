/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * AtCoder DOM selectors. AtCoder is server-rendered with stable Bootstrap-3
 * markup, so there is no network tap: a submission's detail page carries the
 * code, the verdict, the language, the time and the memory.
 *
 * Submission detail rows are located by their <th> label (English or Japanese),
 * not by position, because the row set varies between contest types.
 */

export const SELECTORS = {
  version: "2026-12-29",
  submission: {
    code: "#submission-code",
    infoRows: "table tr",
    // The list on /submissions/me: one <tr> per submission.
    listRows: "table tbody tr",
    statusLabel: "span.label",
  },
  problem: {
    title: "span.h2, .lang-en h2, h2",
    statement: "#task-statement",
  },
};

export const LEGACY_SELECTORS = {};

// th text → field. Matched case-insensitively against trimmed text.
export const ROW_LABELS = {
  task: ["task", "問題"],
  language: ["language", "言語"],
  status: ["status", "結果"],
  time: ["exec time", "実行時間"],
  memory: ["memory", "メモリ"],
  submitted: ["submission time", "提出日時"],
  user: ["user", "ユーザ"],
};

export const DOMAINS = ["atcoder.jp"];
