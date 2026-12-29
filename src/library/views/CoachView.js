/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Coach: what to do today, what is due again, where the gaps are, and a hint
 * ladder for a problem you are stuck on. The plan is offline and instant; only
 * the hints call the AI, and they walk up one rung at a time so the answer is
 * the last thing you ask for, not the first.
 */

import { h, useState, useEffect } from "../../vendor/preact-bundle.js";
import { htm } from "../../vendor/preact-bundle.js";
const html = htm.bind(h);

import { HINT_LEVELS } from "../../core/coach.js";
import { AIMarkdownRenderer } from "../../ui/components/AIMarkdownRenderer.js";

const send = (msg) =>
  new Promise((resolve) => chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: false })));

function HintLadder({ problem }) {
  const [level, setLevel] = useState(0);
  const [hints, setHints] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const next = async () => {
    if (busy || level >= HINT_LEVELS.length) return;
    setBusy(true);
    setErr("");
    const r = await send({
      type: "COACH_HINT",
      level: level + 1,
      title: problem.title,
      difficulty: problem.difficulty,
      topic: problem.topic,
      platform: problem.platform,
    });
    setBusy(false);
    if (!r.ok) return setErr(r.error || "No AI provider answered. Set one up in Settings → AI.");
    setHints([...hints, { level: r.level, text: r.hint }]);
    setLevel(level + 1);
  };

  return html`
    <div class="mt-3 space-y-2">
      ${hints.map(
        (hn) => html`
          <div class="rounded-lg border border-white/8 bg-black/20 p-3">
            <div class="text-[11px] uppercase tracking-widest text-cyan-300/80 mb-1">
              ${HINT_LEVELS[hn.level - 1].name}
            </div>
            <${AIMarkdownRenderer} content=${hn.text} />
          </div>
        `,
      )}
      ${err && html`<p class="text-xs text-amber-300">${err}</p>`}
      ${level < HINT_LEVELS.length &&
      html`
        <button
          onClick=${next}
          disabled=${busy}
          class="text-xs px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-200 disabled:opacity-50"
        >
          ${busy
            ? "Thinking…"
            : level === 0
              ? "Give me a nudge"
              : `Go further: ${HINT_LEVELS[level].name}`}
        </button>
      `}
    </div>
  `;
}

function Card({ title, children }) {
  return html`
    <section class="rounded-xl border border-white/8 bg-white/2 p-4">
      <h3 class="text-xs font-medium text-slate-400 uppercase tracking-widest mb-3">${title}</h3>
      ${children}
    </section>
  `;
}

export function CoachView({ problems }) {
  const [b, setB] = useState(null);
  const [open, setOpen] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    send({ type: "COACH_BRIEFING" }).then((r) => {
      if (!live) return;
      if (r.ok) setB(r.briefing);
      else setErr(r.error || "Coach unavailable");
    });
    return () => {
      live = false;
    };
  }, [problems?.length]);

  if (err) return html`<p class="text-sm text-amber-300 p-6">${err}</p>`;
  if (!b) return html`<p class="text-sm text-slate-500 p-6">Reading your ledger…</p>`;

  return html`
    <div class="max-w-3xl mx-auto space-y-5 p-6">
      <div>
        <h2 class="text-xl font-semibold text-white">Coach</h2>
        <p class="text-sm text-slate-300 mt-1">${b.message}</p>
      </div>

      <${Card} title="Today">
        ${b.plan.length
          ? html`<ol class="space-y-3">
              ${b.plan.map(
                (p, i) => html`
                  <li class="flex gap-3">
                    <span class="text-cyan-300 font-semibold">${i + 1}</span>
                    <div>
                      <div class="text-sm text-slate-100">
                        ${p.url
                          ? html`<a href=${p.url} target="_blank" rel="noopener" class="underline"
                              >${p.title}</a
                            >`
                          : p.title}
                      </div>
                      <div class="text-xs text-slate-500">${p.why}</div>
                    </div>
                  </li>
                `,
              )}
            </ol>`
          : html`<p class="text-sm text-slate-500">Nothing queued. Solve something.</p>`}
      <//>

      <${Card} title=${`Due for a re-solve (${b.dueCount})`}>
        ${b.due.length
          ? html`<ul class="space-y-2">
              ${b.due.map(
                (d) => html`
                  <li class="text-sm">
                    <div class="flex items-center justify-between gap-3">
                      <span class="text-slate-200">${d.title}</span>
                      <span class="text-xs text-slate-500"
                        >${d.difficulty} · ${d.topic} · ${Math.max(0, d.overdueDays)}d overdue</span
                      >
                      <button
                        class="text-xs text-cyan-300 underline"
                        onClick=${() => setOpen(open === d.slug ? null : d.slug)}
                      >
                        stuck?
                      </button>
                    </div>
                    ${open === d.slug && html`<${HintLadder} problem=${d} />`}
                  </li>
                `,
              )}
            </ul>`
          : html`<p class="text-sm text-slate-500">Nothing is due. Good.</p>`}
      <//>

      <${Card} title="Gaps in the fundamentals">
        ${b.gaps.length
          ? html`<ul class="text-sm space-y-1">
              ${b.gaps.map(
                (g) =>
                  html`<li class="text-slate-300">
                    <b>${g.topic}</b> <span class="text-slate-500">${g.reason}</span>
                  </li>`,
              )}
            </ul>`
          : html`<p class="text-sm text-slate-500">All core topics have solid coverage.</p>`}
      <//>
    </div>
  `;
}
