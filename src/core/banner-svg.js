/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Banners for the ledger repository's README: large hero banners down to a row
 * of small shields, all plain SVG files committed to the user's own repository
 * (like `badge-svg.js`, no third-party service is involved).
 *
 * Everything is driven by a small, validated *spec* — a theme, an accent
 * colour, a title and a tagline. That is deliberate: the spec is what the user
 * edits by hand and what an AI is asked to produce, and it is the only thing an
 * AI is allowed to influence. A model's output is never interpolated into SVG
 * as markup. `sanitizeBannerSpec` accepts only a closed set of keys, colours
 * that are exactly `#rrggbb`, and short single-line text, and every string that
 * does reach the SVG goes through `escapeXml`.
 */

import { badge, escapeXml, textWidth, formatCount, COLORS } from "./badge-svg.js";

export const BANNER_DIR = "banners";

/** Style id → { file, label, size }. Order is the order they are offered in. */
export const BANNER_STYLES = Object.freeze({
  hero: { file: "hero.svg", label: "Hero — large banner", width: 1200, height: 320 },
  card: { file: "card.svg", label: "Card — medium", width: 640, height: 200 },
  strip: { file: "strip.svg", label: "Strip — slim one-line", width: 900, height: 72 },
  bar: { file: "bar.svg", label: "Difficulty bar", width: 640, height: 64 },
  shields: { file: "shields.svg", label: "Shields — small badges", width: 0, height: 20 },
});

export const BANNER_THEMES = Object.freeze({
  dark: { bg1: "#0b1020", bg2: "#111a33", text: "#e6edf7", muted: "#8b9ab8", panel: "#ffffff14" },
  light: { bg1: "#f8fafc", bg2: "#e8eef7", text: "#0f172a", muted: "#475569", panel: "#0f172a10" },
  midnight: {
    bg1: "#050510",
    bg2: "#1b1140",
    text: "#f1ecff",
    muted: "#a79bd1",
    panel: "#ffffff14",
  },
  sunset: { bg1: "#2b0f2e", bg2: "#7a2a3a", text: "#fff4ea", muted: "#e9b9a6", panel: "#ffffff1a" },
  forest: { bg1: "#07170f", bg2: "#12402a", text: "#eafaf0", muted: "#8fc3a3", panel: "#ffffff14" },
});

export const DEFAULT_BANNER_SPEC = Object.freeze({
  enabled: false,
  styles: ["hero", "shields"],
  theme: "dark",
  accent: "#06b6d4",
  title: "",
  tagline: "",
  showStreak: true,
  showTopics: true,
});

const HEX = /^#[0-9a-f]{6}$/i;

/** One line of plain text: control characters and angle brackets are removed, length is capped. */
function cleanText(v, max) {
  return (
    String(v ?? "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f<>]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

/**
 * Turn anything — saved settings, a form, a model's JSON — into a spec that is
 * safe to render. Unknown keys are dropped; bad values fall back to defaults.
 *
 * @param {unknown} raw
 * @returns {typeof DEFAULT_BANNER_SPEC}
 */
export function sanitizeBannerSpec(raw) {
  const r = raw && typeof raw === "object" ? /** @type {any} */ (raw) : {};
  const styles = (Array.isArray(r.styles) ? r.styles : DEFAULT_BANNER_SPEC.styles).filter(
    (s, i, a) => typeof s === "string" && Object.hasOwn(BANNER_STYLES, s) && a.indexOf(s) === i,
  );
  return {
    enabled: r.enabled === true,
    styles: styles.length ? styles : [...DEFAULT_BANNER_SPEC.styles],
    theme:
      typeof r.theme === "string" && Object.hasOwn(BANNER_THEMES, r.theme)
        ? r.theme
        : DEFAULT_BANNER_SPEC.theme,
    accent:
      typeof r.accent === "string" && HEX.test(r.accent)
        ? r.accent.toLowerCase()
        : DEFAULT_BANNER_SPEC.accent,
    title: cleanText(r.title, 48),
    tagline: cleanText(r.tagline, 90),
    showStreak: r.showStreak !== false,
    showTopics: r.showTopics !== false,
  };
}

/** Read the spec out of the flat extension settings. */
export function bannerSpecFromSettings(settings = {}) {
  return sanitizeBannerSpec({
    enabled: settings.banner_enabled,
    styles: settings.banner_styles,
    theme: settings.banner_theme,
    accent: settings.banner_accent,
    title: settings.banner_title,
    tagline: settings.banner_tagline,
    showStreak: settings.banner_show_streak,
    showTopics: settings.banner_show_topics,
  });
}

/** The inverse, for saving a spec back into settings. */
export function bannerSpecToSettings(spec) {
  const s = sanitizeBannerSpec(spec);
  return {
    banner_enabled: s.enabled,
    banner_styles: s.styles,
    banner_theme: s.theme,
    banner_accent: s.accent,
    banner_title: s.title,
    banner_tagline: s.tagline,
    banner_show_streak: s.showStreak,
    banner_show_topics: s.showTopics,
  };
}

/** @param {any} stats an `index.json` stats block (or a superset) */
function figures(stats = {}, extra = {}) {
  const total = Number(stats.total) || 0;
  const easy = Number(stats.easy) || 0;
  const medium = Number(stats.medium) || 0;
  const hard = Number(stats.hard) || 0;
  const topics = Object.entries(stats.byTopic || {})
    .filter(([k]) => k && k !== "uncategorized")
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  return {
    total,
    easy,
    medium,
    hard,
    topics,
    platforms: Object.keys(stats.byPlatform || {}).length,
    streak: Number(extra.bestStreak) || 0,
  };
}

const FONT = "system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif";

function frame(w, h, t, accent, body, label) {
  const id = "g" + Math.abs(hash(label + accent + t.bg1)).toString(36);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeXml(label)}">
  <title>${escapeXml(label)}</title>
  <defs>
    <linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${t.bg1}"/>
      <stop offset="1" stop-color="${t.bg2}"/>
    </linearGradient>
    <linearGradient id="${id}a" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${accent}"/>
      <stop offset="1" stop-color="${accent}" stop-opacity=".25"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" rx="14" fill="url(#${id})"/>
  <rect x="0" y="0" width="${w}" height="4" rx="2" fill="url(#${id}a)"/>
  <g font-family="${FONT}">${body}</g>
</svg>`;
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/** Stacked easy/medium/hard bar of width `w` at (x, y). */
function difficultyBar(f, x, y, w, h) {
  const sum = f.easy + f.medium + f.hard || 1;
  const e = Math.round((f.easy / sum) * w);
  const m = Math.round((f.medium / sum) * w);
  const hd = Math.max(0, w - e - m);
  return `<g>
    <clipPath id="db${x}${y}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/></clipPath>
    <g clip-path="url(#db${x}${y})">
      <rect x="${x}" y="${y}" width="${e}" height="${h}" fill="${COLORS.easy}"/>
      <rect x="${x + e}" y="${y}" width="${m}" height="${h}" fill="${COLORS.medium}"/>
      <rect x="${x + e + m}" y="${y}" width="${hd}" height="${h}" fill="${COLORS.hard}"/>
    </g></g>`;
}

function chip(text, x, y, t, accent) {
  const w = textWidth(text) + 22;
  return {
    w,
    svg: `<g><rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="${t.panel}" stroke="${accent}" stroke-opacity=".45"/>
    <text x="${x + w / 2}" y="${y + 17}" text-anchor="middle" font-size="12" fill="${t.text}">${escapeXml(text)}</text></g>`,
  };
}

const legend = (f, x, y, t) =>
  [
    ["Easy", f.easy, COLORS.easy],
    ["Medium", f.medium, COLORS.medium],
    ["Hard", f.hard, COLORS.hard],
  ]
    .map(([n, v, c], i) => {
      const cx = x + i * 150;
      return `<circle cx="${cx}" cy="${y - 4}" r="5" fill="${c}"/><text x="${cx + 12}" y="${y}" font-size="14" fill="${t.text}">${n}  <tspan font-weight="700">${formatCount(v)}</tspan></text>`;
    })
    .join("");

/**
 * Render one banner.
 *
 * @param {keyof typeof BANNER_STYLES} style
 * @param {object} stats   index.json `stats`
 * @param {object} specIn  a banner spec (sanitized here, so callers need not)
 * @param {{ owner?: string, bestStreak?: number }} [ctx]
 * @returns {string} SVG document
 */
export function renderBanner(style, stats, specIn, ctx = {}) {
  const spec = sanitizeBannerSpec(specIn);
  const t = BANNER_THEMES[spec.theme];
  const f = figures(stats, ctx);
  const title = spec.title || (ctx.owner ? `${ctx.owner}'s DSA ledger` : "My DSA ledger");
  const a = spec.accent;
  const label = `${title}: ${f.total} problems solved`;

  if (style === "shields") {
    const items = [
      { label: "solved", value: String(f.total), color: a },
      { label: "easy", value: String(f.easy), color: COLORS.easy },
      { label: "medium", value: String(f.medium), color: COLORS.medium },
      { label: "hard", value: String(f.hard), color: COLORS.hard },
    ];
    if (spec.showStreak && f.streak)
      items.push({ label: "best streak", value: `${f.streak}d`, color: COLORS.fire });
    if (f.platforms > 1)
      items.push({ label: "platforms", value: String(f.platforms), color: COLORS.points });
    let x = 0;
    const parts = items.map((it) => {
      const svg = badge({ ...it, labelColor: "#555" });
      const w = Number(svg.match(/width="(\d+)"/)?.[1]) || 80;
      const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
      const out = `<svg x="${x}" y="0" width="${w}" height="20">${inner}</svg>`;
      x += w + 6;
      return out;
    });
    const width = Math.max(0, x - 6);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${escapeXml(label)}"><title>${escapeXml(label)}</title>${parts.join("")}</svg>`;
  }

  const { width: W, height: H } = BANNER_STYLES[style] || BANNER_STYLES.hero;

  if (style === "strip") {
    const right = `${formatCount(f.total)} solved  ·  ${f.easy}E ${f.medium}M ${f.hard}H${spec.showStreak && f.streak ? `  ·  ${f.streak}d best streak` : ""}`;
    return frame(
      W,
      H,
      t,
      a,
      `<text x="28" y="${H / 2 + 7}" font-size="22" font-weight="700" fill="${t.text}">${escapeXml(title)}</text>
       <text x="${W - 28}" y="${H / 2 + 6}" font-size="15" text-anchor="end" fill="${t.muted}">${escapeXml(right)}</text>`,
      label,
    );
  }

  if (style === "bar") {
    return frame(
      W,
      H,
      t,
      a,
      `<text x="24" y="26" font-size="13" fill="${t.muted}">${escapeXml(title)} — ${f.total} solved</text>
       ${difficultyBar(f, 24, 36, W - 48, 12)}`,
      label,
    );
  }

  if (style === "card") {
    return frame(
      W,
      H,
      t,
      a,
      `<text x="28" y="44" font-size="20" font-weight="700" fill="${t.text}">${escapeXml(title)}</text>
       ${spec.tagline ? `<text x="28" y="66" font-size="13" fill="${t.muted}">${escapeXml(spec.tagline)}</text>` : ""}
       <text x="28" y="132" font-size="64" font-weight="800" fill="${a}">${escapeXml(formatCount(f.total))}</text>
       <text x="${28 + textWidth(formatCount(f.total)) * 3.1 + 14}" y="132" font-size="16" fill="${t.muted}">problems solved</text>
       ${difficultyBar(f, 28, 150, W - 56, 10)}
       <text x="28" y="186" font-size="13" fill="${t.muted}">${f.easy} easy · ${f.medium} medium · ${f.hard} hard${spec.showStreak && f.streak ? ` · ${f.streak}d best streak` : ""}</text>`,
      label,
    );
  }

  // hero
  let chips = "";
  if (spec.showTopics && f.topics.length) {
    let cx = 56;
    for (const [name] of f.topics) {
      const c = chip(name, cx, 244, t, a);
      if (cx + c.w > W - 56) break;
      chips += c.svg;
      cx += c.w + 10;
    }
  }
  return frame(
    W,
    H,
    t,
    a,
    `<text x="56" y="84" font-size="40" font-weight="800" fill="${t.text}">${escapeXml(title)}</text>
     ${spec.tagline ? `<text x="56" y="116" font-size="18" fill="${t.muted}">${escapeXml(spec.tagline)}</text>` : ""}
     <text x="56" y="205" font-size="84" font-weight="800" fill="${a}">${escapeXml(formatCount(f.total))}</text>
     <text x="${56 + textWidth(formatCount(f.total)) * 4.6 + 18}" y="205" font-size="22" fill="${t.muted}">problems solved</text>
     <g transform="translate(560 150)">
       ${difficultyBar(f, 0, 0, 580, 14)}
       ${legend(f, 8, 52, t)}
       ${spec.showStreak && f.streak ? `<text x="8" y="88" font-size="14" fill="${t.muted}">Best streak <tspan fill="${COLORS.fire}" font-weight="700">${f.streak} days</tspan></text>` : ""}
     </g>
     ${chips}
     <text x="${W - 40}" y="${H - 18}" font-size="11" text-anchor="end" fill="${t.muted}" fill-opacity=".7">CodeLedger</text>`,
    label,
  );
}

/**
 * Files for every selected style, plus the README markdown that shows them.
 *
 * @returns {{ files: Array<{path: string, content: string}>, markdown: string }}
 */
export function buildBannerFiles(stats, specIn, ctx = {}) {
  const spec = sanitizeBannerSpec(specIn);
  const files = [];
  const md = [];
  for (const id of spec.styles) {
    const def = BANNER_STYLES[id];
    const path = `${BANNER_DIR}/${def.file}`;
    files.push({ path, content: renderBanner(id, stats, spec, ctx) });
    const alt = `${spec.title || "DSA ledger"} — ${id}`.replace(/[\[\]()]/g, " ");
    md.push(
      id === "shields"
        ? `![${alt}](${path})`
        : `<p align="center"><img src="${path}" alt="${escapeXml(alt)}"></p>`,
    );
  }
  return { files, markdown: md.join("\n\n") };
}

/**
 * The prompt that asks a model for a spec. The model is told the schema and
 * given the numbers; whatever it returns still passes through
 * `sanitizeBannerSpec`, so a wrong or hostile answer degrades to defaults.
 */
export function buildBannerAIPrompt(request, stats, ctx = {}) {
  const f = figures(stats, ctx);
  return `You design README banners for a developer's DSA (algorithms practice) repository.

Their stats: ${f.total} solved (${f.easy} easy, ${f.medium} medium, ${f.hard} hard)${f.topics.length ? `; strongest topics: ${f.topics.map((x) => x[0]).join(", ")}` : ""}${f.streak ? `; best streak ${f.streak} days` : ""}.

What they asked for: "${cleanText(request, 300) || "something that looks good"}"

Return ONLY a JSON object, no prose, no markdown fence, with exactly these keys:
{
  "theme": one of ${Object.keys(BANNER_THEMES)
    .map((k) => `"${k}"`)
    .join(", ")},
  "accent": a hex colour like "#06b6d4" that suits the theme,
  "title": short heading, max 48 characters, plain text,
  "tagline": one short line, max 90 characters, plain text,
  "styles": a non-empty array chosen from ${Object.keys(BANNER_STYLES)
    .map((k) => `"${k}"`)
    .join(", ")},
  "showStreak": true or false,
  "showTopics": true or false
}
Use "hero" for a big banner, "strip" or "shields" for something small. Do not include HTML, SVG or emoji shortcodes.`;
}
