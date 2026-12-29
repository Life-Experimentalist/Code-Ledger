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

import {
  orgsFromRepos,
  mergeOrgs,
  hasLedgerTopic,
  looksLikeLedgerIndex,
  rankRepos,
} from "../src/handlers/git/github/repo-utils.js";
import { canReadOrgs, parseScopes } from "../src/handlers/git/github/permissions.js";

describe("org discovery and ledger detection", () => {
  test("orgs are read off repository owners, deduplicated, users excluded", () => {
    const repos = [
      { owner: { login: "me", type: "User" } },
      { owner: { login: "Acme", type: "Organization" } },
      { owner: { login: "acme", type: "Organization" } },
      { owner: { login: "Beta", type: "Organization" } },
    ];
    assert.deepEqual(orgsFromRepos(repos), [{ login: "Acme" }, { login: "Beta" }]);
    assert.deepEqual(orgsFromRepos(null), []);
  });

  test("mergeOrgs unions by login case-insensitively", () => {
    const out = mergeOrgs([{ login: "Acme", id: 1 }], [{ login: "acme" }, { login: "Zed" }]);
    assert.deepEqual(
      out.map((o) => o.login),
      ["Acme", "Zed"],
    );
    assert.equal(out[0].id, 1); // first source wins
  });

  test("ledger topic: both spellings, nothing else", () => {
    assert.equal(hasLedgerTopic({ topics: ["dsa", "codeledger"] }), true);
    assert.equal(hasLedgerTopic({ topics: ["code-ledger"] }), true);
    assert.equal(hasLedgerTopic({ topics: ["ledger"] }), false);
    assert.equal(hasLedgerTopic({}), false);
  });

  test("index.json shape check", () => {
    assert.equal(looksLikeLedgerIndex({ version: 1, owner: "a", repo: "b" }), true);
    assert.equal(looksLikeLedgerIndex({ version: 1, problems: [] }), true);
    assert.equal(looksLikeLedgerIndex({ version: "1.0.0", name: "some-app" }), false);
    assert.equal(looksLikeLedgerIndex([]), false);
    assert.equal(looksLikeLedgerIndex(null), false);
  });

  test("detected repos sort first, the rest keep their order", () => {
    const repos = [{ name: "a" }, { name: "B" }, { name: "c" }];
    assert.deepEqual(
      rankRepos(repos, new Set(["b"])).map((r) => r.name),
      ["B", "a", "c"],
    );
  });

  test("read:org detection", () => {
    assert.equal(canReadOrgs(parseScopes("public_repo,workflow")), false);
    assert.equal(canReadOrgs(parseScopes("public_repo,workflow,read:org")), true);
    assert.equal(canReadOrgs(parseScopes("user")), true);
    assert.equal(canReadOrgs(null), true);
  });
});
