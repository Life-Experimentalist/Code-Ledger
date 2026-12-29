/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * CSES Problem Set DOM selectors. CSES is server-rendered; a submission's
 * result page (/problemset/result/{id}/) carries the verdict and the code.
 */

export const SELECTORS = {
  version: "2026-12-29",
  result: {
    code: "pre.prettyprint, pre.linenums, #code, pre",
    // The summary is a run of "Label: value" lines in <p>/<li>, keyed by text.
    summary: ".content p, .content li, .content td, .content div",
    title: ".title-block h1, h1",
  },
};

export const LEGACY_SELECTORS = {};
export const DOMAINS = ["cses.fi"];
