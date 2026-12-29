/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  buildProviderChain,
  classifyAIError,
  runAI,
  summarizeFailure,
  parseJSONResponse,
  AIPipelineError,
} from "../src/core/ai-pipeline.js";

const handlers = (ids) => (id) => (ids.includes(id) ? { id } : null);
const ALL = ["gemini", "openai", "ollama", "claude", "deepseek", "openrouter", "manual"];

describe("buildProviderChain", () => {
  test("primary, secondary, then fallbacks, no duplicates", () => {
    const chain = buildProviderChain(
      { aiProvider: "claude", aiSecondary: "openai" },
      { getHandler: handlers(ALL) },
    );
    assert.deepEqual(
      chain.map((p) => p.id),
      ["claude", "openai", "ollama", "deepseek"],
    );
  });

  test("skips disabled providers and unregistered handlers", () => {
    const chain = buildProviderChain(
      { aiProvider: "gemini", openai_enabled: false },
      { getHandler: handlers(["gemini", "claude"]) },
    );
    assert.deepEqual(
      chain.map((p) => p.id),
      ["gemini", "claude"],
    );
  });

  test("never includes a provider that needs a person", () => {
    const chain = buildProviderChain({ aiProvider: "manual" }, { getHandler: handlers(ALL) });
    assert.ok(!chain.some((p) => p.id === "manual"));
  });

  test("the same provider with a different model is a distinct attempt", () => {
    const chain = buildProviderChain(
      { aiProvider: "gemini", aiPrimaryModel: "a", aiSecondary: "gemini", aiSecondaryModel: "b" },
      { getHandler: handlers(["gemini"]) },
    );
    assert.deepEqual(
      chain.map((p) => p.model),
      ["a", "b"],
    );
  });
});

describe("classifyAIError", () => {
  test("by status and by message", () => {
    assert.equal(classifyAIError({ status: 429 }), "rate_limit");
    assert.equal(classifyAIError(new Error("Quota exceeded")), "rate_limit");
    assert.equal(classifyAIError({ status: 401, message: "x" }), "auth");
    assert.equal(classifyAIError(new Error("No OpenAI API key available.")), "auth");
    assert.equal(classifyAIError(new Error("AI provider timeout")), "timeout");
    assert.equal(classifyAIError(new Error("Empty OpenAI response")), "empty");
    assert.equal(classifyAIError(new Error("boom")), "other");
  });
});

describe("runAI", () => {
  const chain = [
    { id: "a", model: "" },
    { id: "b", model: "m2" },
  ];
  const getHandler = (id) => ({ id });

  test("falls back to the next provider and reports it", async () => {
    const r = await runAI({
      chain,
      getHandler,
      call: async (h) => {
        if (h.id === "a") throw Object.assign(new Error("x"), { status: 500 });
        return "hello";
      },
    });
    assert.equal(r.text, "hello");
    assert.equal(r.providerId, "b");
    assert.equal(r.isFallback, true);
    assert.equal(r.attempts.length, 1);
  });

  test("an empty answer counts as a failure", async () => {
    const r = await runAI({ chain, getHandler, call: async (h) => (h.id === "a" ? "  " : "ok") });
    assert.equal(r.providerId, "b");
  });

  test("accept() rejects an unusable answer and moves on", async () => {
    const r = await runAI({
      chain,
      getHandler,
      accept: (t) => t.startsWith("{"),
      call: async (h) => (h.id === "a" ? "not json" : "{}"),
    });
    assert.equal(r.providerId, "b");
  });

  test("a hung provider times out instead of blocking the chain", async () => {
    const r = await runAI({
      chain,
      getHandler,
      timeoutMs: 20,
      call: (h) => (h.id === "a" ? new Promise(() => {}) : Promise.resolve("late but fine")),
    });
    assert.equal(r.providerId, "b");
  });

  test("all rate-limited yields one rate_limit error", async () => {
    await assert.rejects(
      runAI({
        chain,
        getHandler,
        call: async () => {
          throw { status: 429, message: "slow down" };
        },
      }),
      (e) => e instanceof AIPipelineError && e.kind === "rate_limit",
    );
  });

  test("no providers is no_provider, not a generic failure", async () => {
    await assert.rejects(
      runAI({ chain: [], getHandler, call: async () => "x" }),
      (e) => e.kind === "no_provider",
    );
  });

  test("mixed failures are listed by provider", () => {
    const e = summarizeFailure([
      { providerId: "a", kind: "auth", message: "bad key" },
      { providerId: "b", kind: "timeout", message: "timeout" },
    ]);
    assert.equal(e.kind, "failed");
    assert.match(e.message, /a: bad key/);
  });
});

test("parseJSONResponse strips a fence", () => {
  assert.deepEqual(parseJSONResponse('```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => parseJSONResponse("nope"));
});
