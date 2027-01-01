/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Storage.saveProblem's merge with the stored record. IndexedDB is replaced by
 * a Map through the two methods saveProblem reaches it by; the merge itself is
 * the shipped code.
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

const backing = new Map();
globalThis.localStorage = {
  getItem: (k) => (backing.has(k) ? backing.get(k) : null),
  setItem: (k, v) => backing.set(k, String(v)),
  removeItem: (k) => backing.delete(k),
};

const { Storage } = await import("../src/core/storage.js");

const db = new Map();
Storage.getProblem = async (id) => (db.has(id) ? structuredClone(db.get(id)) : null);
Storage.queryDB = async () => ({
  put(rec) {
    db.set(rec.id, structuredClone(rec));
    const req = {};
    queueMicrotask(() => req.onsuccess?.());
    return req;
  },
});

const live = {
  id: "gfg-two-sum",
  platform: "geeksforgeeks",
  titleSlug: "two-sum",
  title: "Two Sum",
  difficulty: "Easy",
  code: "int main(){}",
  lang: { name: "C++", ext: "cpp", slug: "cpp" },
  tags: ["Array"],
  timestamp: 1_700_000_000_000,
};
const profileImport = (extra = {}) => ({
  id: "gfg-two-sum",
  platform: "geeksforgeeks",
  titleSlug: "two-sum",
  title: "Two Sum",
  difficulty: "Unknown",
  code: "",
  files: [],
  lang: { name: "Unknown", ext: "txt", slug: "unknown" },
  tags: [],
  timestamp: null,
  importedAt: 1_800_000_000_000,
  _solveDateUnknown: true,
  _importedFromProfile: true,
  _needsCodeFetch: true,
  problemStatement: null,
  ...extra,
});

describe("saveProblem merge", () => {
  beforeEach(() => {
    db.clear();
    db.set(live.id, structuredClone(live));
  });

  test("a dateless profile import does not blank a stored solve", async () => {
    await Storage.saveProblem(profileImport());
    const got = db.get(live.id);
    assert.equal(got.timestamp, live.timestamp);
    assert.equal(got._solveDateUnknown, undefined);
    assert.equal(got.code, live.code);
    assert.equal(got.lang.name, "C++");
    assert.equal(got.difficulty, "Easy");
    assert.deepEqual(got.tags, ["Array"]);
    assert.equal(got._needsCodeFetch, undefined);
    assert.equal(got._importedFromProfile, undefined);
  });

  test("a dated import becomes an earlier solve", async () => {
    await Storage.saveProblem(profileImport({ timestamp: 1_600_000_000_000 }));
    const got = db.get(live.id);
    assert.equal(got.timestamp, live.timestamp);
    assert.deepEqual(got.solveHistory, [1_600_000_000_000]);
  });

  test("a re-solve keeps the earlier one and takes the new code", async () => {
    await Storage.saveProblem({ ...live, code: "v2", timestamp: 1_700_086_400_000 });
    const got = db.get(live.id);
    assert.equal(got.code, "v2");
    assert.equal(got.timestamp, 1_700_086_400_000);
    assert.deepEqual(got.solveHistory, [live.timestamp]);
  });

  test("re-saving a stored import can still clear its fields", async () => {
    db.set(live.id, profileImport({ tags: ["Array"] }));
    await Storage.saveProblem(profileImport({ tags: [] }));
    assert.deepEqual(db.get(live.id).tags, []);
  });

  test("replace writes exactly what it is given", async () => {
    await Storage.saveProblem(
      { ...live, timestamp: null, _solveDateUnknown: true },
      { replace: true },
    );
    assert.equal(db.get(live.id).timestamp, null);
  });
});
