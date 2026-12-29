/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure parsing of an AtCoder submission detail document. Takes a Document (the
 * live page, or one built by DOMParser from a fetched page) and returns plain
 * data — no globals — so it is testable against fixture HTML.
 */

import { SELECTORS, ROW_LABELS } from "./dom-selectors.js";

function fieldFor(label) {
  const l = label.trim().toLowerCase();
  for (const [field, names] of Object.entries(ROW_LABELS)) {
    if (names.some((n) => l === n)) return field;
  }
  return null;
}

/**
 * @param {Document} doc
 * @returns {null | {
 *   taskId: string, contest: string, taskTitle: string, language: string,
 *   accepted: boolean, status: string, runtime: string, memory: string,
 *   submittedAt: number, code: string
 * }}
 */
export function parseSubmissionDocument(doc) {
  const codeEl = doc.querySelector(SELECTORS.submission.code);
  if (!codeEl) return null;

  const fields = {};
  let taskHref = "";
  for (const row of doc.querySelectorAll(SELECTORS.submission.infoRows)) {
    const th = row.querySelector("th");
    const td = row.querySelector("td");
    if (!th || !td) continue;
    const field = fieldFor(th.textContent || "");
    if (!field || fields[field] !== undefined) continue;
    fields[field] = (td.textContent || "").replace(/\s+/g, " ").trim();
    if (field === "task") taskHref = td.querySelector("a")?.getAttribute("href") || "";
  }

  const m = taskHref.match(/\/contests\/([^/]+)\/tasks\/([^/?#]+)/);
  if (!m) return null;

  // The verdict is the short label text ("AC"), not the long title — and only
  // the first label counts: a per-case table further down also has AC labels.
  const labelEl = doc.querySelector(SELECTORS.submission.statusLabel);
  const status = (fields.status || labelEl?.textContent || "").trim().split(/\s+/)[0];
  const accepted = status === "AC";

  // "2026-12-29 15:50:52+0900" → ms. Date wants an ISO "T" and a colon offset.
  const raw = fields.submitted || "";
  const iso = raw.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const parsed = Date.parse(iso);

  return {
    taskId: m[2],
    contest: m[1],
    taskTitle: (fields.task || "").replace(/^[A-Z0-9]+\s*-\s*/, "").trim(),
    language: fields.language || "",
    accepted,
    status,
    runtime: fields.time || "",
    memory: fields.memory || "",
    submittedAt: Number.isFinite(parsed) ? parsed : 0,
    code: codeEl.textContent || "",
  };
}

/**
 * Rows of the /submissions/me list → [{ id, status, href }]. A row whose
 * status is still a judging state ("WJ", "1/20") is returned with that text so
 * the caller can tell final from pending.
 *
 * @param {Document} doc
 */
export function parseSubmissionList(doc) {
  const out = [];
  for (const row of doc.querySelectorAll(SELECTORS.submission.listRows)) {
    const link = row.querySelector('a[href*="/submissions/"]');
    const href = link?.getAttribute("href") || "";
    const m = href.match(/\/submissions\/(\d+)/);
    if (!m) continue;
    const label = row.querySelector(SELECTORS.submission.statusLabel);
    out.push({ id: m[1], status: (label?.textContent || "").trim().split(/\s+/)[0], href });
  }
  return out;
}

const FINAL = new Set(["AC", "WA", "TLE", "MLE", "RE", "CE", "OLE", "IE"]);
export const isFinalStatus = (s) => FINAL.has(s) || /^\d+$/.test(s);
