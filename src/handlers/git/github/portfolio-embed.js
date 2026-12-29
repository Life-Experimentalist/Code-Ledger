/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Portfolio embed files, written into the ledger repository next to stats.json.
 *
 * The ledger's GitHub Pages site already serves stats.json and banners/*.svg
 * with `Access-Control-Allow-Origin: *`, so a portfolio on any other domain can
 * read them directly. These files make that a one-line job:
 *
 *   <script src="https://YOUR-SITE/embed/codeledger-embed.js" defer></script>
 *   <codeledger-card></codeledger-card>
 *
 * The script is a plain custom element, no framework, no build step. It draws in
 * a closed shadow root with textContent only, so a portfolio's CSS cannot break
 * it and nothing from stats.json can inject markup.
 */

/** The custom element. Kept as one string so it can be committed verbatim. */
export const EMBED_SCRIPT = `/* CodeLedger portfolio card. Generated; edits are overwritten on the next solve. */
(function () {
  var SCRIPT = document.currentScript && document.currentScript.src;
  var BASE = SCRIPT ? SCRIPT.replace(/embed\\/[^/]*$/, "") : "";
  var THEMES = {
    dark: { bg: "#0b1020", fg: "#e6edf7", mu: "#8b9ab8", ln: "#243052" },
    light: { bg: "#f8fafc", fg: "#0f172a", mu: "#475569", ln: "#cbd5e1" },
  };
  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = String(text);
    return e;
  }
  class CodeLedgerCard extends HTMLElement {
    connectedCallback() {
      var root = this.attachShadow({ mode: "closed" });
      var base = (this.getAttribute("base") || BASE).replace(/\\/?$/, "/");
      var t = THEMES[this.getAttribute("theme")] || THEMES.dark;
      var accent = /^#[0-9a-f]{6}$/i.test(this.getAttribute("accent") || "") ? this.getAttribute("accent") : "#06b6d4";
      var box = el("div", "font:14px/1.5 system-ui,sans-serif;background:" + t.bg + ";color:" + t.fg + ";border:1px solid " + t.ln + ";border-radius:14px;padding:16px;max-width:420px");
      root.appendChild(box);
      box.appendChild(el("div", "color:" + t.mu, "Loading…"));
      fetch(base + "stats.json")
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (s) {
          box.textContent = "";
          var head = el("div", "display:flex;justify-content:space-between;align-items:baseline");
          head.appendChild(el("b", "font-size:16px", (s.owner || "") + " on DSA"));
          var link = el("a", "color:" + accent + ";font-size:12px;text-decoration:none", "ledger ↗");
          var dest = s.site || s.repository || base;
          link.href = /^https?:\\/\\//.test(dest) ? dest : base;
          link.target = "_blank"; link.rel = "noopener";
          head.appendChild(link);
          box.appendChild(head);
          box.appendChild(el("div", "font-size:34px;font-weight:700;color:" + accent + ";margin:6px 0 2px", s.total || 0));
          box.appendChild(el("div", "color:" + t.mu + ";font-size:12px;margin-bottom:10px", "problems solved"));
          var d = s.byDifficulty || {};
          var row = el("div", "display:flex;gap:14px;font-size:13px;margin-bottom:10px");
          [["Easy", d.easy, "#22c55e"], ["Medium", d.medium, "#f59e0b"], ["Hard", d.hard, "#ef4444"]].forEach(function (x) {
            var c = el("span", "color:" + x[2], x[0] + " " + (x[1] || 0));
            row.appendChild(c);
          });
          box.appendChild(row);
          var topics = Object.keys(s.byTopic || {}).sort(function (a, b) { return s.byTopic[b] - s.byTopic[a]; }).slice(0, 4);
          if (topics.length && this.getAttribute("topics") !== "off") {
            box.appendChild(el("div", "color:" + t.mu + ";font-size:12px", "Strongest: " + topics.join(", ")));
          }
        }.bind(this))
        .catch(function () {
          box.textContent = "";
          box.appendChild(el("div", "color:" + t.mu, "CodeLedger stats unavailable."));
        });
    }
  }
  if (!customElements.get("codeledger-card")) customElements.define("codeledger-card", CodeLedgerCard);
})();
`;

/** @param {{owner:string, repo:string, pagesUrl?:string}} ctx */
export function buildEmbedReadme(ctx) {
  const site = (ctx.pagesUrl || `https://${ctx.owner}.github.io/${ctx.repo}`).replace(/\/+$/, "");
  return `# Put your ledger on your portfolio

Everything below is served from your ledger's GitHub Pages site (${site}) with CORS open, so it works on any domain. Nothing here needs a build step.

## 1. Stats card (one line)

\`\`\`html
<script src="${site}/embed/codeledger-embed.js" defer></script>
<codeledger-card theme="dark" accent="#06b6d4"></codeledger-card>
\`\`\`

Attributes: \`theme\` (dark or light), \`accent\` (hex), \`topics\` (off to hide), \`base\` (override the data URL).

## 2. Banner image

Turn banners on in the extension (Settings → Gamification → README banners), then:

\`\`\`html
<img src="${site}/banners/hero.svg" alt="My DSA ledger" width="100%">
\`\`\`

Other files: \`card.svg\`, \`strip.svg\`, \`bar.svg\`, \`shields.svg\`.

## 3. Raw data

- \`${site}/stats.json\` totals, difficulty, topics, platforms.
- \`${site}/problems.json\` every solved problem (metadata and links, no code).

Fetch them from your own script if you want a custom layout:

\`\`\`js
const stats = await (await fetch("${site}/stats.json")).json();
\`\`\`

Generated by CodeLedger. Safe to delete; it comes back on the next solve.
`;
}

/** @param {{owner:string, repo:string, pagesUrl?:string}} ctx */
export function buildEmbedExample(ctx) {
  const site = (ctx.pagesUrl || `https://${ctx.owner}.github.io/${ctx.repo}`).replace(/\/+$/, "");
  return `<!doctype html>
<meta charset="utf-8">
<title>CodeLedger embed example</title>
<body style="font-family:system-ui;padding:2rem;background:#fff">
  <h1>My portfolio</h1>
  <script src="${site}/embed/codeledger-embed.js" defer></script>
  <codeledger-card></codeledger-card>
</body>
`;
}

/** Tree items for the embed files. */
export function buildEmbedFiles(ctx) {
  return [
    ["embed/codeledger-embed.js", EMBED_SCRIPT],
    ["embed/README.md", buildEmbedReadme(ctx)],
    ["embed/example.html", buildEmbedExample(ctx)],
  ].map(([path, content]) => ({ path, mode: "100644", type: "blob", content }));
}
