/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * AtCoder and CSES — page detection, submission parsing, language labels and
 * link parsing. Fixtures are trimmed copies of the real server-rendered markup.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

import {
  detectPage as acPage,
  PAGE_TYPES as AC,
} from "../src/handlers/platforms/atcoder/page-detector.js";
import {
  parseSubmissionDocument,
  parseSubmissionList,
  isFinalStatus,
} from "../src/handlers/platforms/atcoder/submission-parser.js";
import {
  detectPage as csPage,
  PAGE_TYPES as CS,
} from "../src/handlers/platforms/cses/page-detector.js";
import { parseResultDocument } from "../src/handlers/platforms/cses/result-parser.js";
import { resolveLanguageLabel } from "../src/core/lang-resolver.js";
import { LINK_PARSERS } from "../src/background/link-verify.js";
import { CONSTANTS } from "../src/core/constants.js";

const doc = (html) => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;

const AC_DETAIL = (status = "AC") => `
<table>
 <tr><th>Submission Time</th><td><time>2026-12-29 15:50:52+0900</time></td></tr>
 <tr><th>Task</th><td><a href="/contests/abc300/tasks/abc300_a">A - N-choice question</a></td></tr>
 <tr><th>User</th><td><a href="/users/foo">foo</a></td></tr>
 <tr><th>Language</th><td>C++ 23 (gcc 12.2)</td></tr>
 <tr><th>Score</th><td>100</td></tr>
 <tr><th>Status</th><td><span class="label label-success" title="Accepted">${status}</span></td></tr>
 <tr><th>Exec Time</th><td>1 ms</td></tr>
 <tr><th>Memory</th><td>3456 KB</td></tr>
</table>
<pre id="submission-code">int main(){ return 0; }</pre>
<table><tr><td><span class="label label-success">AC</span></td></tr></table>`;

describe("AtCoder", () => {
  test("page detection", () => {
    assert.equal(acPage("/contests/abc300/tasks/abc300_a").type, AC.PROBLEM);
    assert.equal(acPage("/contests/abc300/tasks/abc300_a").slug, "abc300_a");
    assert.equal(acPage("/contests/abc300/submissions/123").submissionId, "123");
    assert.equal(acPage("/contests/abc300/submissions/me").type, AC.MY_SUBMISSIONS);
    assert.equal(acPage("/home").type, AC.UNKNOWN);
  });

  test("parses an accepted submission", () => {
    const p = parseSubmissionDocument(doc(AC_DETAIL()));
    assert.equal(p.accepted, true);
    assert.equal(p.taskId, "abc300_a");
    assert.equal(p.contest, "abc300");
    assert.equal(p.taskTitle, "N-choice question");
    assert.equal(p.language, "C++ 23 (gcc 12.2)");
    assert.equal(p.runtime, "1 ms");
    assert.equal(p.memory, "3456 KB");
    assert.match(p.code, /int main/);
    assert.equal(p.submittedAt, Date.parse("2026-12-29T15:50:52+09:00"));
  });

  test("a WA is parsed but not accepted", () => {
    assert.equal(parseSubmissionDocument(doc(AC_DETAIL("WA"))).accepted, false);
  });

  test("a stray AC label further down cannot make a WA pass", () => {
    const p = parseSubmissionDocument(doc(AC_DETAIL("WA")));
    assert.equal(p.status, "WA");
  });

  test("a page with no code is not a submission", () => {
    assert.equal(parseSubmissionDocument(doc("<p>hi</p>")), null);
  });

  test("list rows and finality", () => {
    const rows = parseSubmissionList(
      doc(`<table><tbody>
        <tr><td><a href="/contests/abc300/tasks/abc300_a">A</a></td><td><span class="label">WJ</span></td><td><a href="/contests/abc300/submissions/9">Detail</a></td></tr>
        <tr><td><span class="label">AC</span></td><td><a href="/contests/abc300/submissions/8">Detail</a></td></tr>
      </tbody></table>`),
    );
    assert.deepEqual(
      rows.map((r) => [r.id, r.status]),
      [
        ["9", "WJ"],
        ["8", "AC"],
      ],
    );
    assert.equal(isFinalStatus("WJ"), false);
    assert.equal(isFinalStatus("3/20"), false);
    assert.equal(isFinalStatus("AC"), true);
  });
});

describe("CSES", () => {
  const RESULT = (result) => `
   <h1>Submission details</h1>
   <p>Task: <a href="/problemset/task/1068">Weird Algorithm</a></p>
   <p>Sender: foo</p><p>Submission time: 2026-12-29 10:00:00</p>
   <p>Language: C++17 / C++</p>
   <p>Status: READY</p><p>Result: ${result}</p>
   <p>Time: 0.01 s</p>
   <pre class="prettyprint">#include <iostream>\nint main(){}</pre>`;

  test("page detection", () => {
    assert.equal(csPage("/problemset/result/777/").type, CS.SUBMISSION);
    assert.equal(csPage("/problemset/task/1068").slug, "1068");
    assert.equal(csPage("/").type, CS.UNKNOWN);
  });

  test("accepted result", () => {
    const p = parseResultDocument(doc(RESULT("ACCEPTED")));
    assert.equal(p.accepted, true);
    assert.equal(p.final, true);
    assert.equal(p.taskId, "1068");
    assert.equal(p.taskTitle, "Weird Algorithm");
    assert.equal(p.language, "C++17");
  });

  test("wrong answer is final but not accepted", () => {
    const p = parseResultDocument(doc(RESULT("WRONG ANSWER")));
    assert.equal(p.final, true);
    assert.equal(p.accepted, false);
  });

  test("pending is not final", () => {
    const p = parseResultDocument(doc(RESULT("PENDING").replace("READY", "PENDING")));
    assert.equal(p.final, false);
  });
});

describe("shared", () => {
  test("language labels", () => {
    const cases = {
      "C++ 23 (gcc 12.2)": "cpp",
      "C++17": "cpp",
      "Python (CPython 3.11.4)": "py",
      PyPy3: "py",
      "Rust (rustc 1.70)": "rs",
      Java: "java",
      "Node.js": "js",
      "C (gcc 12.2)": "c",
      "C#": "cs",
      Go: "go",
      "": "txt",
      Brainfuck: "txt",
    };
    for (const [label, ext] of Object.entries(cases)) {
      assert.equal(resolveLanguageLabel(label).ext, ext, label);
    }
  });

  test("problem urls", () => {
    assert.equal(
      CONSTANTS.makeProblemUrl("atcoder", "abc300_a"),
      "https://atcoder.jp/contests/abc300/tasks/abc300_a",
    );
    assert.equal(CONSTANTS.makeProblemUrl("cses", "1068"), "https://cses.fi/problemset/task/1068");
    assert.equal(CONSTANTS.makeProblemId("atcoder", "abc300_a"), "ac-abc300_a");
  });

  test("link parsers", () => {
    assert.equal(
      LINK_PARSERS.atcoder("https://atcoder.jp/contests/abc300/tasks/abc300_a"),
      "abc300_a",
    );
    assert.equal(LINK_PARSERS.atcoder("https://example.com/tasks/abc300_a"), "");
    assert.equal(LINK_PARSERS.cses("https://cses.fi/problemset/task/1068/"), "1068");
    assert.equal(LINK_PARSERS.cses("abc"), "");
  });
});
