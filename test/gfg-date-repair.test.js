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
