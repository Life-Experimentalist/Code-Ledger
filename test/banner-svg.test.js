/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import {
  BANNER_STYLES,
  BANNER_THEMES,
  sanitizeBannerSpec,
  bannerSpecFromSettings,
  bannerSpecToSettings,
  renderBanner,
  buildBannerFiles,
  buildBannerAIPrompt,
} from "../src/core/banner-svg.js";

const STATS = {
  total: 123,
  easy: 60,
  medium: 50,
  hard: 13,
  byTopic: { Array: 40, "Dynamic Programming": 25, uncategorized: 99 },
  byPlatform: { leetcode: 100, codeforces: 23 },
};

describe("sanitizeBannerSpec", () => {
  test("accepts a good spec and normalises colour case", () => {
    const s = sanitizeBannerSpec({
      enabled: true,
      theme: "sunset",
      accent: "#FF8800",
      styles: ["hero", "strip"],
    });
    assert.equal(s.theme, "sunset");
    assert.equal(s.accent, "#ff8800");
    assert.deepEqual(s.styles, ["hero", "strip"]);
    assert.equal(s.enabled, true);
  });

  test("rejects hostile or malformed values", () => {
    const s = sanitizeBannerSpec({
      theme: "<script>",
      accent: "red; } body{display:none",
      title: "</text><script>alert(1)</script>",
      tagline: "line1\nline2\u0000",
      styles: ["hero", "../../etc/passwd", "hero", 5],
      injected: "x",
    });
    assert.equal(s.theme, "dark");
    assert.equal(s.accent, "#06b6d4");
    assert.ok(!/[<>]/.test(s.title));
    assert.ok(!/[\n\u0000]/.test(s.tagline));
    assert.deepEqual(s.styles, ["hero"]);
    assert.ok(!("injected" in s));
  });

  test("caps text length, and garbage input falls back to defaults", () => {
    assert.equal(sanitizeBannerSpec({ title: "x".repeat(500) }).title.length, 48);
    assert.equal(sanitizeBannerSpec(null).theme, "dark");
    assert.equal(sanitizeBannerSpec("nope").enabled, false);
  });

  test("settings round-trip", () => {
    const spec = sanitizeBannerSpec({
      enabled: true,
      theme: "forest",
      accent: "#00ff00",
      title: "Hi",
      styles: ["card"],
    });
    assert.deepEqual(bannerSpecFromSettings(bannerSpecToSettings(spec)), spec);
  });
});

describe("renderBanner", () => {
  for (const style of Object.keys(BANNER_STYLES)) {
    test(`${style} is well-formed SVG that states the count`, () => {
      const svg = renderBanner(style, STATS, { theme: "dark" }, { owner: "me", bestStreak: 9 });
      const { document } = parseHTML(svg);
      assert.ok(document.querySelector("svg"), "has an svg root");
      assert.match(svg, /123/);
      assert.ok(!svg.includes("undefined") && !svg.includes("NaN"), "no undefined/NaN leaked");
    });
  }

  test("every theme renders", () => {
    for (const theme of Object.keys(BANNER_THEMES)) {
      assert.match(renderBanner("hero", STATS, { theme }), /<svg/);
    }
  });

  test("a hostile title cannot break out of the markup", () => {
    const svg = renderBanner("hero", STATS, { title: '"><script>alert(1)</script>' });
    assert.ok(!svg.includes("<script"));
  });

  test("uncategorized is not shown as a strength", () => {
    assert.ok(!renderBanner("hero", STATS, {}).includes("uncategorized"));
  });

  test("empty stats still render", () => {
    assert.match(renderBanner("hero", {}, {}), /problems solved/);
  });
});

describe("buildBannerFiles", () => {
  test("one file per style under banners/, with README markdown", () => {
    const { files, markdown } = buildBannerFiles(
      STATS,
      { styles: ["hero", "shields"] },
      { owner: "me" },
    );
    assert.deepEqual(
      files.map((f) => f.path),
      ["banners/hero.svg", "banners/shields.svg"],
    );
    assert.match(markdown, /banners\/hero\.svg/);
    assert.match(markdown, /!\[.*\]\(banners\/shields\.svg\)/);
  });
});

test("AI prompt carries the schema and the request, and no raw user markup", () => {
  const p = buildBannerAIPrompt("make it <b>dark</b>\nand sleek", STATS);
  assert.match(p, /"theme": one of/);
  assert.match(p, /123 solved/);
  assert.ok(!p.includes("<b>"));
});

describe("banner wiring", () => {
  test("README shows banner markdown only when enabled", async () => {
    const { getRepoReadme } = await import("../src/handlers/git/github/pages-template.js");
    const meta = { stats: { total: 3, easy: 1, medium: 1, hard: 1 } };
    const off = getRepoReadme("me", "dsa", "", "dark", {}, meta);
    assert.ok(!off.includes("banners/"));
    const on = getRepoReadme("me", "dsa", "", "dark", { banner_enabled: true }, meta);
    assert.ok(on.includes("banners/hero.svg"));
  });
});

describe("sanitizer hardening", () => {
  test("inherited property names are not accepted as themes or styles", () => {
    const s = sanitizeBannerSpec({
      theme: "constructor",
      styles: ["toString", "hero"],
      title: "x](https://e)![",
    });
    assert.equal(s.theme, "dark");
    assert.deepEqual(s.styles, ["hero"]);
  });
});
