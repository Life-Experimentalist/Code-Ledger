import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { gfgSlugFromUrl, gfgIdentityKey } from "../src/core/gfg-utils.js";
import { planGfgDuplicateMerge, mergeGfgDuplicates } from "../src/core/gfg-dedupe.js";

const rec = (slug, extra = {}) => ({
  id: `gfg-${slug}`,
  platform: "geeksforgeeks",
  titleSlug: slug,
  timestamp: 1700000000000,
  ...extra,
});

describe("gfgSlugFromUrl", () => {
  test("one slug whatever the URL looked like", () => {
    for (const u of [
      "https://practice.geeksforgeeks.org/problems/water-flow102404/1?utm_source=x#t",
      "https://www.geeksforgeeks.org/problems/water-flow102404/0",
      "/problems/water-flow102404/",
      "water-flow102404",
    ]) {
      assert.equal(gfgSlugFromUrl(u), "water-flow102404", u);
    }
  });
  test("modern canonical slug survives", () => {
    assert.equal(gfgSlugFromUrl("/problems/geeks-island--170646/1"), "geeks-island--170646");
  });
  test("no problem in the URL", () => {
    assert.equal(gfgSlugFromUrl("https://www.geeksforgeeks.org/user/foo"), "");
  });
});

describe("gfgIdentityKey", () => {
  test("variants collapse, short numbers stay", () => {
    const k = gfgIdentityKey("aggressive-cows");
    assert.equal(gfgIdentityKey("aggressive-cows102404"), k);
    assert.equal(gfgIdentityKey("aggressive-cows--102404"), k);
    assert.notEqual(gfgIdentityKey("buy-stock-2"), gfgIdentityKey("buy-stock"));
  });
});

describe("duplicate merge", () => {
  const a = rec("water-flow", { code: "" });
  const b = rec("water-flow102404", { code: "int x;", notes: "n1", timestamp: 1710000000000 });
  const c = rec("water-flow--102404", { _importedFromProfile: true, tags: ["Graph"] });

  test("keeps the record with code and canonical slug, removes the rest", () => {
    const [p] = planGfgDuplicateMerge([a, b, c, rec("other")]);
    assert.equal(p.keep, "gfg-water-flow102404");
    assert.deepEqual(p.remove.sort(), ["gfg-water-flow", "gfg-water-flow--102404"]);
  });

  test("merged record loses nothing", () => {
    const m = mergeGfgDuplicates(b, [a, c]);
    assert.equal(m.code, "int x;");
    assert.equal(m.notes, "n1");
    assert.deepEqual(m.tags, ["Graph"]);
    assert.equal(m.timestamp, 1710000000000);
    assert.deepEqual(m.solveHistory, [1700000000000]);
    assert.equal(m.titleSlug, "water-flow102404");
  });

  test("no duplicates, no plan", () => {
    assert.equal(planGfgDuplicateMerge([a, rec("other")]).length, 0);
  });
});
