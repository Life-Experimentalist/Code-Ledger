import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { tidyProblem, planTidy, stillMissing } from "../src/core/metadata-tidy.js";

describe("metadata tidy", () => {
  test("normalises tag spelling and dedupes", () => {
    const patch = tidyProblem({
      id: "a",
      tags: ["array", "ARRAY", "hash-table"],
      topic: "Array",
      difficulty: "Easy",
    });
    assert.ok(patch.tags.length === 2);
    assert.ok(patch.tags.includes("Array"));
  });

  test("derives a missing topic from tags, never from nothing", () => {
    assert.ok(tidyProblem({ id: "a", tags: ["Graph"], difficulty: "Easy" }).topic);
    assert.equal(tidyProblem({ id: "b", tags: [], difficulty: "Easy" }), null);
  });

  test("maps a platform difficulty label but leaves hand-edited records alone", () => {
    assert.equal(
      tidyProblem({ id: "a", tags: ["Array"], topic: "Array", difficulty: "basic" })?.difficulty,
      "Easy",
    );
    assert.equal(tidyProblem({ id: "a", tags: ["array"], manuallyEdited: true }), null);
  });

  test("planTidy and stillMissing", () => {
    const ps = [
      { id: "1", tags: [], difficulty: "Easy" },
      { id: "2", tags: ["Array"], topic: "Array", difficulty: "Easy" },
    ];
    assert.equal(planTidy(ps).length, 0);
    assert.deepEqual(
      stillMissing(ps).map((p) => p.id),
      ["1"],
    );
  });
});
