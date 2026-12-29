import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { planGfgDateRepair, applyGfgDateChange } from "../src/core/gfg-date-repair.js";

const IMPORT = 1782298700927;
const gfg = (id, timestamp, extra = {}) => ({
  id,
  platform: "geeksforgeeks",
  title: id,
  timestamp,
  ...extra,
});

describe("planGfgDateRepair", () => {
  const set = [
    gfg("gfg-a", IMPORT),
    gfg("gfg-b", IMPORT),
    gfg("gfg-c", IMPORT + 50),
    gfg("gfg-live", 1782265991000),
    { id: "lc-x", platform: "leetcode", timestamp: IMPORT },
  ];

  test("flags the import cluster, leaves live solves and other platforms", () => {
    const { changes, clusters } = planGfgDateRepair(set);
    assert.deepEqual(changes.map((c) => c.id).sort(), ["gfg-a", "gfg-b", "gfg-c"]);
    assert.equal(clusters[0].size, 3);
  });

  test("unknown unless a real date is supplied, never now", () => {
    const { changes } = planGfgDateRepair(set, { a: Date.UTC(2025, 0, 5) });
    assert.equal(changes.find((c) => c.id === "gfg-a").to, Date.UTC(2025, 0, 5));
    assert.equal(changes.find((c) => c.id === "gfg-b").to, null);
  });

  test("ignores a future 'real' date", () => {
    const { changes } = planGfgDateRepair(set, { a: Date.now() + 1e9 });
    assert.equal(changes.find((c) => c.id === "gfg-a").to, null);
  });

  test("a lone record is only flagged when it says it was imported then", () => {
    assert.equal(planGfgDateRepair([gfg("gfg-z", IMPORT)]).changes.length, 0);
    const r = gfg("gfg-z", IMPORT, { _importedFromProfile: true, importedAt: IMPORT + 1000 });
    assert.equal(planGfgDateRepair([r]).changes.length, 1);
  });

  test("is idempotent after applying", () => {
    const { changes } = planGfgDateRepair(set);
    const fixed = set.map((p) => {
      const c = changes.find((x) => x.id === p.id);
      return c ? applyGfgDateChange(p, c) : p;
    });
    assert.equal(planGfgDateRepair(fixed).changes.length, 0);
    assert.equal(fixed[0].timestamp, null);
    assert.equal(fixed[0]._solveDateUnknown, true);
  });
});

describe("re-solve history", () => {
  const T = 1782298700927;
  const real = 1782400000000;
  const base = [gfg("gfg-a", T), gfg("gfg-b", T), gfg("gfg-c", T)];

  test("import stamp sitting in solveHistory is removed, real re-solve kept", () => {
    const resolved = gfg("gfg-r", real, { solveHistory: [T] });
    const { changes } = planGfgDateRepair([...base, resolved]);
    const c = changes.find((x) => x.id === "gfg-r");
    assert.deepEqual(c.bogus, [T]);
    const out = applyGfgDateChange(resolved, c);
    assert.equal(out.timestamp, real);
    assert.deepEqual(out.solveHistory, []);
    assert.equal(out._solveDateUnknown, undefined);
  });

  test("real GFG date older than the re-solve goes into history", () => {
    const resolved = gfg("gfg-r", real, { solveHistory: [T] });
    const { changes } = planGfgDateRepair([...base, resolved], { r: Date.UTC(2025, 0, 5) });
    const out = applyGfgDateChange(
      resolved,
      changes.find((x) => x.id === "gfg-r"),
    );
    assert.equal(out.timestamp, real);
    assert.deepEqual(out.solveHistory, [Date.UTC(2025, 0, 5)]);
  });

  test("real date replaces the import stamp as timestamp", () => {
    const { changes } = planGfgDateRepair(base, { a: Date.UTC(2025, 0, 5) });
    const out = applyGfgDateChange(
      base[0],
      changes.find((x) => x.id === "gfg-a"),
    );
    assert.equal(out.timestamp, Date.UTC(2025, 0, 5));
    assert.deepEqual(out.solveHistory, []);
  });
});

describe("reconcileGfgDatesFromRepo", () => {
  const T = 1782298700927;
  const local = [gfg("gfg-a", T), gfg("gfg-b", T), gfg("gfg-c", T), gfg("gfg-live", 1782265991000)];
  test("local import stamps take the repo's corrected date or unknown", async () => {
    const { reconcileGfgDatesFromRepo } = await import("../src/core/gfg-date-repair.js");
    const remote = [
      gfg("gfg-a", Date.UTC(2025, 0, 5)),
      gfg("gfg-b", null, { solveDateUnknown: true }),
    ];
    const fixed = reconcileGfgDatesFromRepo(local, remote);
    assert.deepEqual(fixed.map((p) => p.id).sort(), ["gfg-a", "gfg-b"]);
    assert.equal(fixed.find((p) => p.id === "gfg-a").timestamp, Date.UTC(2025, 0, 5));
    assert.equal(fixed.find((p) => p.id === "gfg-b").timestamp, null);
  });
});
