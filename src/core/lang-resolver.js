/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Free-text language label → { name, ext, slug }.
 *
 * AtCoder and CSES print the language as a display string ("C++ 23 (gcc 12.2)",
 * "Python3", "PyPy 3", "Node.js"), unlike a judge that reports a closed id. So
 * this matches on a normalised prefix, longest first, and falls back to txt.
 */

/** Order matters: longer / more specific prefixes first. */
const TABLE = [
  ["c++", "C++", "cpp"],
  ["cpp", "C++", "cpp"],
  ["c#", "C#", "cs"],
  ["csharp", "C#", "cs"],
  ["pypy", "Python", "py"],
  ["python", "Python", "py"],
  ["cython", "Python", "py"],
  ["typescript", "TypeScript", "ts"],
  ["javascript", "JavaScript", "js"],
  ["node", "JavaScript", "js"],
  ["java", "Java", "java"],
  ["kotlin", "Kotlin", "kt"],
  ["rust", "Rust", "rs"],
  ["golang", "Go", "go"],
  ["go", "Go", "go"],
  ["swift", "Swift", "swift"],
  ["scala", "Scala", "scala"],
  ["ruby", "Ruby", "rb"],
  ["haskell", "Haskell", "hs"],
  ["ocaml", "OCaml", "ml"],
  ["pascal", "Pascal", "pas"],
  ["perl", "Perl", "pl"],
  ["php", "PHP", "php"],
  ["dart", "Dart", "dart"],
  ["nim", "Nim", "nim"],
  ["zig", "Zig", "zig"],
  ["lua", "Lua", "lua"],
  ["julia", "Julia", "jl"],
  ["assembly", "Assembly", "asm"],
  ["bash", "Bash", "sh"],
  ["fortran", "Fortran", "f90"],
  ["d", "D", "d"],
  ["c", "C", "c"],
];

/**
 * @param {string} raw
 * @returns {{name: string, ext: string, slug: string}}
 */
export function resolveLanguageLabel(raw) {
  const text = String(raw || "")
    .trim()
    .toLowerCase();
  if (!text) return { name: "unknown", ext: "txt", slug: "txt" };
  // "c++23", "c++ 23", "c (gcc 12)", "d (dmd)" — the leading token is the language.
  const lead = text.match(/^(c\+\+|c#|[a-z]+)/)?.[1] || text;
  for (const [prefix, name, ext] of TABLE) {
    if (lead === prefix) return { name, ext, slug: ext };
  }
  for (const [prefix, name, ext] of TABLE) {
    if (prefix.length > 2 && lead.startsWith(prefix)) return { name, ext, slug: ext };
  }
  return { name: "unknown", ext: "txt", slug: "txt" };
}
