/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { sameLogin, isStarterOnly, isWritableRepo } from "../src/handlers/git/github/repo-utils.js";

describe("repo selection helpers", () => {
  test("logins compare case-insensitively and never match empty", () => {
    assert.equal(sameLogin("VKrishna04", "vkrishna04"), true);
    assert.equal(sameLogin("a", "b"), false);
    assert.equal(sameLogin("", ""), false);
    assert.equal(sameLogin(undefined, "x"), false);
  });

  test("a repo with only GitHub starter files counts as empty", () => {
    assert.equal(isStarterOnly([{ name: "README.md", type: "file" }]), true);
    assert.equal(
      isStarterOnly([{ name: "README.md" }, { name: "LICENSE" }, { name: ".gitignore" }]),
      true,
    );
    assert.equal(isStarterOnly([]), true);
  });

  test("real content, folders and index.json are not starter-only", () => {
    assert.equal(isStarterOnly([{ name: "README.md" }, { name: "main.py" }]), false);
    assert.equal(isStarterOnly([{ name: "src", type: "dir" }]), false);
    assert.equal(isStarterOnly([{ name: "index.json" }]), false);
    assert.equal(isStarterOnly(null), false);
  });

  test("archived, disabled and no-push repos are not writable", () => {
    assert.equal(isWritableRepo({ archived: true }), false);
    assert.equal(isWritableRepo({ disabled: true }), false);
    assert.equal(isWritableRepo({ permissions: { push: false } }), false);
    assert.equal(isWritableRepo({ permissions: { push: true } }), true);
    assert.equal(isWritableRepo({}), true); // permissions absent is not denial
    assert.equal(isWritableRepo(null), false);
  });
});
