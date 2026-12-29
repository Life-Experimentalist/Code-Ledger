/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The one path every AI feature goes through.
 *
 * Before this module the same four decisions were made five separate times —
 * which providers to try and in what order, whether to skip one, how long to
 * wait, and what to tell the user when everything failed — and each copy had
 * drifted. The review loop and the chat loop built their own chains; the
 * roadmap generator borrowed one and had no fallback message; the metadata
 * audit, the solution merger and the banner designer picked a single provider
 * and gave up on the first error; and the chat loop's "all providers are rate
 * limited" branch could never fire because nothing ever recorded an error.
 *
 *   buildProviderChain(settings)  ordered, de-duplicated, runnable providers
 *   runAI({ settings, call })     try them in order, classify every failure
 *   AIPipelineError               what a caller catches; `.kind` says why
 *
 * A caller supplies only `call(handler, provider)` — the one thing that differs
 * between features (review vs chat vs raw prompt). Everything else is here.
 *
 * Nothing in this file touches the DOM: it runs in the service worker.
 */

import { CONSTANTS } from "./constants.js";
import { registry } from "./handler-registry.js";
import { createDebugger } from "../lib/debug.js";

const dbg = createDebugger("AIPipeline");

export const DEFAULT_TIMEOUT_MS = 30_000;

/** @typedef {{ id: string, model: string }} ProviderRef */

/**
 * Ordered providers to try: the user's primary, their secondary, then the
 * built-in fallback chain.
 *
 * Excluded, with the reason each matters:
 *   - a provider the user switched off (`{id}_enabled === false`)
 *   - one whose handler is not registered — a stale setting must not cost a
 *     whole attempt
 *   - one that needs a person (`requiresHuman`) unless `allowHuman` — a review
 *     runs with the tab possibly closed, and one entry that waits for input
 *     burns the whole timeout and answers nothing
 *   - a repeat of the same provider+model
 *
 * @param {Record<string, any>} [settings]
 * @param {{ getHandler?: (id: string) => any, allowHuman?: boolean }} [opts]
 * @returns {ProviderRef[]}
 */
export function buildProviderChain(settings = {}, opts = {}) {
  const getHandler = opts.getHandler || ((id) => registry.getAIProvider(id));
  const seen = new Set();
  const candidates = [
    { id: settings.aiProvider || "gemini", model: settings.aiPrimaryModel || "" },
    { id: settings.aiSecondary || "", model: settings.aiSecondaryModel || "" },
    ...CONSTANTS.AI_FALLBACK_CHAIN.map((id) => ({ id, model: "" })),
  ];
  return candidates.filter((p) => {
    if (!p.id) return false;
    if (settings[`${p.id}_enabled`] === false) return false;
    if (!opts.allowHuman && CONSTANTS.AI_PROVIDERS?.[p.id]?.requiresHuman === true) return false;
    if (!getHandler(p.id)) return false;
    const key = `${p.id}::${p.model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Why a call failed, in terms the caller can act on.
 *
 *   rate_limit  quota or throttling — retrying later helps
 *   auth        the key is missing, wrong or revoked — only the user can fix it
 *   timeout     the provider did not answer in time
 *   empty       it answered with nothing
 *   other       anything else (bad request, network, provider outage)
 *
 * @param {any} err
 * @returns {"rate_limit"|"auth"|"timeout"|"empty"|"other"}
 */
export function classifyAIError(err) {
  const status = Number(err?.status);
  const msg = String(err?.message || err || "").toLowerCase();
  if (
    status === 429 ||
    status === 503 ||
    /rate.?limit|quota|too many requests|\b429\b|throttl/.test(msg)
  )
    return "rate_limit";
  if (
    status === 401 ||
    status === 403 ||
    /no .* api key|api key|unauthori[sz]ed|invalid.*key|\b40[13]\b|permission denied/.test(msg)
  )
    return "auth";
  if (/timeout|timed out|aborted/.test(msg) || err?.name === "TimeoutError") return "timeout";
  if (/empty/.test(msg)) return "empty";
  return "other";
}

export class AIPipelineError extends Error {
  /**
   * @param {"no_provider"|"rate_limit"|"auth"|"failed"} kind
   * @param {string} message  safe to show to the user
   * @param {Array<{providerId: string, kind: string, message: string}>} attempts
   */
  constructor(kind, message, attempts = []) {
    super(message);
    this.name = "AIPipelineError";
    this.kind = kind;
    this.attempts = attempts;
  }
}

/**
 * The single message a user sees when no provider produced an answer.
 * Rate limiting wins over everything because it is the one case that fixes
 * itself; auth next because it is the one the user must act on.
 *
 * @param {Array<{providerId: string, kind: string, message: string}>} attempts
 * @returns {AIPipelineError}
 */
export function summarizeFailure(attempts) {
  if (!attempts.length) {
    return new AIPipelineError(
      "no_provider",
      "No AI provider is available. Add an API key in Settings → AI.",
      attempts,
    );
  }
  const kinds = attempts.map((a) => a.kind);
  if (kinds.every((k) => k === "rate_limit")) {
    return new AIPipelineError(
      "rate_limit",
      "Every AI provider is rate-limited right now. Wait a while and try again, or add another key or provider in Settings → AI.",
      attempts,
    );
  }
  if (kinds.every((k) => k === "auth")) {
    return new AIPipelineError(
      "auth",
      "The AI provider rejected the API key. Check or replace it in Settings → AI.",
      attempts,
    );
  }
  const detail = attempts.map((a) => `${a.providerId}: ${a.message}`).join("; ");
  return new AIPipelineError(
    "failed",
    `AI request failed on every provider (${detail}). Check your keys in Settings → AI.`,
    attempts,
  );
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("AI provider timeout"), { name: "TimeoutError" })),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Run `call` against each provider in the chain until one returns text.
 *
 * @param {{
 *   settings?: Record<string, any>,
 *   call: (handler: any, provider: ProviderRef) => Promise<string>,
 *   chain?: ProviderRef[],          // override, e.g. to pin a provider
 *   timeoutMs?: number,
 *   label?: string,                 // for logs only
 *   getHandler?: (id: string) => any,
 *   accept?: (text: string) => boolean,  // extra validity check, e.g. "parses as JSON"
 * }} args
 * @returns {Promise<{ text: string, providerId: string, model: string, modelId: string, isFallback: boolean, attempts: Array<object> }>}
 * @throws {AIPipelineError}
 */
export async function runAI({
  settings = {},
  call,
  chain,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  label = "ai",
  getHandler = (id) => registry.getAIProvider(id),
  accept,
}) {
  const providers = chain || buildProviderChain(settings, { getHandler });
  const attempts = [];

  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i];
    const handler = getHandler(provider.id);
    if (!handler) continue;
    try {
      dbg.log(`${label}: attempt ${i + 1}/${providers.length} via ${provider.id}`);
      const raw = await withTimeout(Promise.resolve(call(handler, provider)), timeoutMs);
      const text = typeof raw === "string" ? raw : String(raw ?? "");
      if (!text.trim()) throw new Error("Empty response");
      if (accept && !accept(text)) throw new Error("Response was not in the expected format");
      return {
        text,
        providerId: provider.id,
        model: provider.model,
        modelId: provider.model || CONSTANTS.AI_PROVIDERS?.[provider.id]?.defaultModel || "",
        isFallback: i > 0,
        attempts,
      };
    } catch (err) {
      const kind = classifyAIError(err);
      const message = String(err?.message || err || "unknown error").slice(0, 200);
      attempts.push({ providerId: provider.id, kind, message });
      dbg.warn(`${label}: ${provider.id} failed (${kind}): ${message}`);
    }
  }
  throw summarizeFailure(attempts);
}

/** Strip a ```json fence, then parse. Throws on invalid JSON. */
export function parseJSONResponse(text) {
  const cleaned = String(text || "")
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

/** Convenience: run a raw prompt and return parsed JSON, falling back across providers on bad JSON. */
export async function runAIJson({ prompt, settings, timeoutMs = 45_000, label = "ai-json" }) {
  let parsed;
  const result = await runAI({
    settings,
    timeoutMs,
    label,
    call: (ai, p) => ai.review(prompt, { _rawPrompt: true, aiModelOverride: p.model || "" }),
    accept: (text) => {
      try {
        parsed = parseJSONResponse(text);
        return true;
      } catch {
        return false;
      }
    },
  });
  return { ...result, data: parsed };
}

/** Convenience: run a raw prompt and return text. */
export function runAIText({ prompt, settings, timeoutMs = DEFAULT_TIMEOUT_MS, label = "ai-text" }) {
  return runAI({
    settings,
    timeoutMs,
    label,
    call: (ai, p) => ai.review(prompt, { _rawPrompt: true, aiModelOverride: p.model || "" }),
  });
}
