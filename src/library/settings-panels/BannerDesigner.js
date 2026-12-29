/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * README banner designer: pick styles, theme, colour and text, preview them
 * against the real solve counts, or ask the configured AI to design one.
 *
 * Previews are inline data: URIs rendered by the same `renderBanner()` the
 * commit uses. The AI answer goes through `sanitizeBannerSpec` in the service
 * worker and again here; it can only choose values from closed lists, so it
 * never writes markup.
 */

import { h, useState, useEffect, useMemo } from "../../vendor/preact-bundle.js";
import { htm } from "../../vendor/preact-bundle.js";
const html = htm.bind(h);

import { Storage } from "../../core/storage.js";
import { createDebugger } from "../../lib/debug.js";
import {
  BANNER_STYLES,
  BANNER_THEMES,
  bannerSpecFromSettings,
  bannerSpecToSettings,
  renderBanner,
  sanitizeBannerSpec,
} from "../../core/banner-svg.js";

const dbg = createDebugger("BannerDesigner");

/** index.json-shaped stats from the local solves. */
function statsFrom(problems) {
  const stats = { total: 0, easy: 0, medium: 0, hard: 0, byTopic: {}, byPlatform: {} };
  for (const p of problems || []) {
    stats.total++;
    const d = String(p.difficulty || "").toLowerCase();
    if (d in stats) stats[d]++;
    const t = p.topic || (p.tags && p.tags[0]);
    if (t) stats.byTopic[t] = (stats.byTopic[t] || 0) + 1;
    if (p.platform) stats.byPlatform[p.platform] = (stats.byPlatform[p.platform] || 0) + 1;
  }
  return stats;
}

const dataUri = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export function BannerDesigner({ settings, onSettingsChange }) {
  const spec = useMemo(() => bannerSpecFromSettings(settings || {}), [settings]);
  const [stats, setStats] = useState({ total: 0, easy: 0, medium: 0, hard: 0 });
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    let live = true;
    Storage.getAllProblems()
      .then((p) => live && setStats(statsFrom(p)))
      .catch((e) => dbg.warn("stats failed:", e?.message || e));
    return () => {
      live = false;
    };
  }, []);

  const owner = settings?.github_owner || settings?.github_username || "";
  const set = (patch) => {
    const flat = bannerSpecToSettings({ ...spec, ...patch });
    for (const [k, v] of Object.entries(flat)) {
      if (JSON.stringify(v) !== JSON.stringify(settings?.[k])) onSettingsChange?.(k, v);
    }
  };

  const toggleStyle = (id) => {
    const on = spec.styles.includes(id);
    if (on && spec.styles.length <= 1) return;
    set({
      styles: Object.keys(BANNER_STYLES).filter((s) => (s === id ? !on : spec.styles.includes(s))),
    });
  };

  const design = () => {
    if (busy) return;
    setBusy(true);
    setNote("");
    chrome.runtime.sendMessage({ type: "BANNER_AI_DESIGN", request: ask, stats, owner }, (r) => {
      setBusy(false);
      if (chrome.runtime.lastError || !r?.ok) {
        setNote(r?.error || chrome.runtime.lastError?.message || "The AI could not design one.");
        return;
      }
      set({ ...sanitizeBannerSpec(r.spec), enabled: spec.enabled });
      setNote(
        `Applied a design from ${r.providerId || "your AI provider"}. Tweak it, then switch banners on.`,
      );
    });
  };

  const label = "block text-xs font-medium text-slate-400 mb-1.5";
  const input =
    "w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-cyan-500/40";

  return html`
    <div class="p-4 rounded-xl border border-white/8 bg-white/2 space-y-4">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h3 class="text-xs font-medium text-slate-400 uppercase tracking-widest">
            README banners
          </h3>
          <p class="text-[11px] text-slate-500 leading-snug mt-1">
            Written to <code>banners/</code> in your ledger repo and shown at the top of its README.
            They are plain SVG files drawn from your counts. Nothing is fetched from anywhere.
          </p>
        </div>
        <button
          onClick=${() => set({ enabled: !spec.enabled })}
          class="shrink-0 px-3 py-1.5 rounded-lg text-xs border ${spec.enabled
            ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-200"
            : "bg-white/5 border-white/10 text-slate-400"}"
        >
          ${spec.enabled ? "On" : "Off"}
        </button>
      </div>

      <div>
        <span class=${label}>Design with AI</span>
        <div class="flex gap-2">
          <input
            class=${input}
            placeholder="e.g. a big dark banner, minimal, with my streak"
            value=${ask}
            onInput=${(e) => setAsk(e.target.value)}
          />
          <button
            onClick=${design}
            disabled=${busy}
            class="px-3 py-2 rounded-lg text-xs bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 disabled:opacity-50 whitespace-nowrap"
          >
            ${busy ? "Designing…" : "Design"}
          </button>
        </div>
        ${note && html`<p class="text-[11px] text-slate-500 mt-1.5">${note}</p>`}
      </div>

      <div>
        <span class=${label}>Styles</span>
        <div class="flex flex-wrap gap-2">
          ${Object.entries(BANNER_STYLES).map(
            ([id, def]) => html`
              <button
                onClick=${() => toggleStyle(id)}
                class="px-2.5 py-1 rounded-lg text-xs border ${spec.styles.includes(id)
                  ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-200"
                  : "bg-white/5 border-white/10 text-slate-400"}"
              >
                ${def.label}
              </button>
            `,
          )}
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <label class="block">
          <span class=${label}>Theme</span>
          <select
            class=${input}
            style="background-color:#0d0d14;color:#cbd5e1"
            value=${spec.theme}
            onChange=${(e) => set({ theme: e.target.value })}
          >
            ${Object.keys(BANNER_THEMES).map(
              (t) => html`<option value=${t} style="background-color:#0d0d14">${t}</option>`,
            )}
          </select>
        </label>
        <label class="block">
          <span class=${label}>Accent colour</span>
          <input
            type="color"
            class="h-9 w-full bg-white/5 border border-white/10 rounded-lg"
            value=${spec.accent}
            onChange=${(e) => set({ accent: e.target.value })}
          />
        </label>
        <label class="block">
          <span class=${label}>Title</span>
          <input
            class=${input}
            maxlength="48"
            placeholder=${owner ? `${owner}'s DSA ledger` : "My DSA ledger"}
            value=${spec.title}
            onChange=${(e) => set({ title: e.target.value })}
          />
        </label>
        <label class="block">
          <span class=${label}>Tagline</span>
          <input
            class=${input}
            maxlength="90"
            value=${spec.tagline}
            onChange=${(e) => set({ tagline: e.target.value })}
          />
        </label>
      </div>

      <div class="flex gap-4 text-xs text-slate-400">
        <label class="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked=${spec.showStreak}
            onChange=${() => set({ showStreak: !spec.showStreak })}
          />
          Show streak
        </label>
        <label class="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked=${spec.showTopics}
            onChange=${() => set({ showTopics: !spec.showTopics })}
          />
          Show top topics
        </label>
      </div>

      <div class="space-y-3">
        <span class=${label}>Preview (your current counts)</span>
        ${spec.styles.map(
          (id) => html`
            <img
              class="max-w-full rounded-lg border border-white/8"
              alt=${`${id} banner preview`}
              src=${dataUri(renderBanner(id, stats, spec, { owner }))}
            />
          `,
        )}
      </div>
    </div>
  `;
}
