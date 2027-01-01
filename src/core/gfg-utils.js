/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Normalizes GeeksforGeeks problem slugs to the form the live site serves.
 *
 * GFG has had three slug generations, and only two of them need rewriting
 * (verified against the live site — the wrong form renders a soft-404 shell):
 *
 * - legacy list form  `total-decoding-messages--1235`   → canonical `total-decoding-messages1235`
 * - transitional form `compare-two-fractions4438--102404` → canonical `compare-two-fractions4438`
 * - modern canonical  `geeks-island--170646`            → already canonical, keep verbatim
 *
 * The distinguisher between the legacy and the modern form is the id width:
 * legacy per-problem ids are short (≤4 digits), while the modern ids GFG
 * appends after `--` are ≥5 digits (today's problem-of-the-day slug is
 * `secret-cipher--141631`). Collapsing those turns a working URL into a 404.
 *
 * Trailing "/0" and "/1" page suffixes are always discarded.
 *
 * @param {string} slug
 * @returns {string} normalized slug
 */
export function cleanGfgSlug(slug) {
  if (!slug) return "";
  let clean = String(slug).trim();
  if (clean.endsWith("/0") || clean.endsWith("/1")) {
    clean = clean.slice(0, -2);
  }

  const match = clean.match(/(.*)--(\d+)$/);
  if (match) {
    const base = match[1];
    const digits = match[2];
    if (/\d$/.test(base)) {
      // transitional: the real id is already glued to the base
      clean = base;
    } else if (digits.length <= 4) {
      // legacy: the canonical slug concatenates name and short id
      clean = base + digits;
    }
    // modern (≥5-digit id, plain base): `--` is part of the canonical slug
  }
  return clean;
}

/**
 * Pull the problem slug out of any GeeksForGeeks problem URL or path:
 * `practice.geeksforgeeks.org/problems/x/1?utm=…#tab`, `/problems/x/0`,
 * `www.geeksforgeeks.org/problems/x/`. Query, hash, the `/0` `/1` page suffix
 * and a trailing slash are dropped; the result goes through `cleanGfgSlug`.
 * Returns "" when there is no `/problems/<slug>` in the input.
 *
 * @param {string} input a URL, a pathname, or a bare slug
 * @returns {string}
 */
export function gfgSlugFromUrl(input) {
  if (!input) return "";
  let s = String(input).trim().split(/[?#]/)[0];
  const m = s.match(/\/problems\/([^/]+)/);
  if (m) s = m[1];
  else if (/[/:]/.test(s)) return "";
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep it raw */
  }
  return cleanGfgSlug(s.toLowerCase());
}

/**
 * One key per problem however GFG spelled its slug over the years: base name,
 * `--` separator and trailing generation id all removed. Only a suffix of four
 * or more digits (or a `--<digits>` tail) is treated as an id, so `buy-stock-2`
 * and `2-sum-…` keep their numbers. Use it to detect duplicates, never as a URL.
 *
 * @param {string} slugOrUrl
 * @returns {string}
 */
export function gfgIdentityKey(slugOrUrl) {
  const slug = gfgSlugFromUrl(slugOrUrl) || String(slugOrUrl || "").toLowerCase();
  return slug
    .replace(/--\d+$/, "")
    .replace(/-?\d{4,}$/, "")
    .replace(/-+$/, "");
}

/**
 * The numeric ids a GFG slug carries, by generation: `legacy` is the id glued
 * to the name (`x1235`, `x-1587115620`, or the old list form `x--1235`),
 * `modern` is the five-plus digit id after `--` (`x--170646`).
 *
 * @param {string} slugOrUrl
 * @returns {{ legacy: string, modern: string }}
 */
export function gfgSlugIds(slugOrUrl) {
  let s = String(slugOrUrl || "")
    .trim()
    .split(/[?#]/)[0]
    .toLowerCase();
  const m = s.match(/\/problems\/([^/]+)/);
  if (m) s = m[1];
  s = s.replace(/\/[01]$/, "").replace(/\/+$/, "");
  let legacy = "";
  let modern = "";
  const tail = s.match(/^(.*)--(\d+)$/);
  if (tail) {
    s = tail[1];
    if (tail[2].length <= 4 && !/\d$/.test(s)) legacy = tail[2];
    else modern = tail[2];
  }
  if (!legacy) legacy = s.match(/-?(\d{4,})$/)?.[1] || "";
  return { legacy, modern };
}

/**
 * Two slugs with the same identity key are still different problems when both
 * carry an id of the same generation and the ids differ: GFG reuses names
 * ("Sum of Array", "Print Pattern") across unrelated problems. Anything less
 * certain than that is left to the identity key.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function gfgSlugsConflict(a, b) {
  const x = gfgSlugIds(a);
  const y = gfgSlugIds(b);
  return (
    (!!x.legacy && !!y.legacy && x.legacy !== y.legacy) ||
    (!!x.modern && !!y.modern && x.modern !== y.modern)
  );
}
