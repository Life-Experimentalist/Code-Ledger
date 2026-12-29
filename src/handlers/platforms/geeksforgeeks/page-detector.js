/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createDebugger } from "../../../lib/debug.js";
import { gfgSlugFromUrl } from "../../../core/gfg-utils.js";
const dbg = createDebugger("GFGPageDetector");

export const PAGE_TYPES = {
  PROBLEM: "problem",
  SUBMISSION: "submission",
  PROFILE: "profile",
  HOME: "home",
  UNKNOWN: "unknown",
};

export function detectPage(pathname) {
  const clean = pathname.replace(/\/$/, "");

  if (clean.includes("/problems/")) {
    const parts = clean.split("/problems/");
    // One spelling per problem however the URL arrived: `/1`, `/0`, query,
    // legacy `--digits`. Everything downstream keys on this.
    const slug = gfgSlugFromUrl(clean) || "";
    dbg.log(`Problem page detected: ${slug}`);
    return { type: PAGE_TYPES.PROBLEM, slug };
  }

  // GFG profile: /user/{username} or /profile/{username}
  if (clean.includes("/user/") || clean.includes("/profile/")) {
    const key = clean.includes("/user/") ? "/user/" : "/profile/";
    const parts = clean.split(key)[1]?.split("/") || [];
    const username = parts[0] || "";
    if (username) {
      dbg.log(`Profile page detected: ${username}`);
      return { type: PAGE_TYPES.PROFILE, username };
    }
  }

  return { type: PAGE_TYPES.UNKNOWN };
}

export function isSolveCapablePage(pathname) {
  const { type } = detectPage(pathname);
  return type === PAGE_TYPES.PROBLEM;
}
