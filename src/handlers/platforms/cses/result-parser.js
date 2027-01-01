/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure parser for a CSES result page. Takes a Document, returns plain data.
 *
 * The page lists "Task:", "Sender:", "Submission time:", "Language:" and
 * "Result:" as label/value text, then the code in a <pre>. CSES judges
 * asynchronously: while "Status: PENDING/TESTING" the result is not final,
 * so `final` lets the caller keep waiting instead of treating it as a fail.
 */

function grab(text, label) {
  // Stop at a newline or at the next "Label:", since the text of adjacent
  // elements can run together with no newline between them.
  const next = "Task|Sender|Submission time|Language|Status|Result|Time|Memory|Test";
  const m = text.match(new RegExp(`${label}:\\s*(.+?)(?=\\s*(?:${next}):|\\n|$)`, "i"));
  return m ? m[1].trim() : "";
}

/**
 * @param {Document} doc
 * @returns {null | {taskId: string, taskTitle: string, language: string,
 *   result: string, final: boolean, accepted: boolean, submittedAt: number,
 *   runtime: string, code: string}}
 */
export function parseResultDocument(doc) {
  const body = doc.body?.textContent || "";
  const taskLink = [...doc.querySelectorAll("a")]
    .map((a) => ({ a, m: (a.getAttribute("href") || "").match(/\/problemset\/task\/(\d+)/) }))
    .find((x) => x.m);
  if (!taskLink) return null;

  // Code is the longest <pre> on the page; test-case output blocks are shorter.
  let code = "";
  for (const pre of doc.querySelectorAll("pre")) {
    const t = pre.textContent || "";
    if (t.length > code.length) code = t;
  }
  if (!code) return null;

  const status = grab(body, "Status");
  const result = grab(body, "Result") || status;
  const accepted = /^ACCEPTED$/i.test(result);
  const final = !/^(PENDING|COMPILING|TESTING|UNKNOWN)?$/i.test(status || result);

  const time = parseCsesTime(grab(body, "Submission time"));
  const rt = body.match(/Time:\s*([\d.]+\s*s)/i);

  return {
    taskId: taskLink.m[1],
    taskTitle: (taskLink.a.textContent || "").trim(),
    language: grab(body, "Language").split(/\s*\/\s*/)[0] || grab(body, "Language"),
    result,
    final,
    accepted,
    submittedAt: Number.isFinite(time) ? time : 0,
    runtime: rt ? rt[1] : "",
    code,
  };
}

/**
 * "2026-12-29 10:00:00 +0200" (CSES prints its server offset) or the same with
 * no offset → epoch ms, NaN when unreadable. Without an offset the time is read
 * as local, which is the best that can be done.
 *
 * @param {string} raw
 */
export function parseCsesTime(raw) {
  const m = String(raw || "").match(
    /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*(?:([+-]\d{2}):?(\d{2})|Z)?/,
  );
  if (!m) return NaN;
  const zone = m[3] ? `${m[3]}:${m[4]}` : /Z\s*$/.test(m[0]) ? "Z" : "";
  return Date.parse(`${m[1]}T${m[2]}${zone}`);
}
