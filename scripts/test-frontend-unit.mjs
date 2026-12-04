import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function parseHexRgb(hex) {
  assert.match(hex, /^#[0-9a-fA-F]{6}$/, `Expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("nsh.json monochrome palette & WCAG AA contrast", () => {
  it("defines soft charcoal dark surfaces, mirrored light surfaces, and fixed dark terminal tokens", async () => {
    const raw = await readFile(join(REPO_ROOT, "nsh.json"), "utf8");
    const config = JSON.parse(raw);
    const { light, dark } = config.theme.cssVars;

    assert.equal(dark.background, "#161618");
    assert.equal(dark.sidebar, "#121214");
    assert.equal(dark.card, "#1c1c1f");
    assert.equal(dark["surface-soft"], "#1c1c1f");
    assert.equal(dark["surface-raised"], "#232327");

    assert.equal(light.background, "#ffffff");
    assert.equal(light.sidebar, "#f7f7f8");
    assert.equal(light.card, "#f4f4f5");
    assert.equal(light["surface-soft"], "#f4f4f5");
    assert.equal(light["surface-raised"], "#ececee");

    for (const [mode, palette] of [["light", light], ["dark", dark]]) {
      assert.equal(palette["terminal-bg"], "#141417", `${mode}.terminal-bg`);
      assert.equal(palette["terminal-fg"], "#f3f3f4", `${mode}.terminal-fg`);
      assert.equal(palette["terminal-border"], "#26262c", `${mode}.terminal-border`);
      assert.equal(palette["terminal-muted"], "#9a9aa2", `${mode}.terminal-muted`);
    }
  });

  it("satisfies WCAG AA >= 4.5:1 contrast across primary, dim-foreground, muted-foreground, and terminal tokens", async () => {
    const raw = await readFile(join(REPO_ROOT, "nsh.json"), "utf8");
    const config = JSON.parse(raw);
    const { light, dark } = config.theme.cssVars;

    const checks = [
      ["dark.primary-foreground on dark.primary", dark["primary-foreground"], dark.primary],
      ["dark.primary-foreground on dark.primary-hover", dark["primary-foreground"], dark["primary-hover"]],
      ["light.primary-foreground on light.primary", light["primary-foreground"], light.primary],
      ["light.primary-foreground on light.primary-hover", light["primary-foreground"], light["primary-hover"]],
      ["dark.destructive-foreground on dark.destructive", dark["destructive-foreground"], dark.destructive],
      ["light.destructive-foreground on light.destructive", light["destructive-foreground"], light.destructive],
      ["dark.foreground on dark.background", dark.foreground, dark.background],
      ["dark.foreground on dark.sidebar", dark.foreground, dark.sidebar],
      ["dark.foreground on dark.card", dark.foreground, dark.card],
      ["dark.foreground on dark.surface-raised", dark.foreground, dark["surface-raised"]],
      ["dark.muted-foreground on dark.background", dark["muted-foreground"], dark.background],
      ["dark.muted-foreground on dark.surface-raised", dark["muted-foreground"], dark["surface-raised"]],
      ["dark.dim-foreground on dark.background", dark["dim-foreground"], dark.background],
      ["dark.dim-foreground on dark.sidebar", dark["dim-foreground"], dark.sidebar],
      ["dark.dim-foreground on dark.card", dark["dim-foreground"], dark.card],
      ["light.foreground on light.background", light.foreground, light.background],
      ["light.foreground on light.sidebar", light.foreground, light.sidebar],
      ["light.foreground on light.card", light.foreground, light.card],
      ["light.foreground on light.surface-raised", light.foreground, light["surface-raised"]],
      ["light.muted-foreground on light.background", light["muted-foreground"], light.background],
      ["light.muted-foreground on light.surface-raised", light["muted-foreground"], light["surface-raised"]],
      ["light.dim-foreground on light.background", light["dim-foreground"], light.background],
      ["light.dim-foreground on light.sidebar", light["dim-foreground"], light.sidebar],
      ["light.dim-foreground on light.card", light["dim-foreground"], light.card],
      ["light.terminal-fg on light.terminal-bg", light["terminal-fg"], light["terminal-bg"]],
      ["light.terminal-muted on light.terminal-bg", light["terminal-muted"], light["terminal-bg"]],
      ["dark.terminal-fg on dark.terminal-bg", dark["terminal-fg"], dark["terminal-bg"]],
      ["dark.terminal-muted on dark.terminal-bg", dark["terminal-muted"], dark["terminal-bg"]],
    ];

    for (const [label, fg, bg] of checks) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`,
      );
    }
  });
});

describe("Reicon monochrome SVG icons", () => {
  const expectedIcons = [
    "paperclip",
    "arrow-up",
    "chevron-left",
    "panel-left",
    "kanban",
    "sliders",
    "diff",
  ];

  it("includes all 7 monochrome 24x24 SVG assets and registers them in src/ui/icon.tsx", async () => {
    const iconRegistry = await readFile(join(REPO_ROOT, "src/ui/icon.tsx"), "utf8");
    for (const name of expectedIcons) {
      const svg = await readFile(join(REPO_ROOT, "src/assets/icons", `${name}.svg`), "utf8");
      assert.match(svg, /viewBox="0 0 24 24"/, `${name}.svg must use 24x24 viewBox`);
      assert.match(svg, /#000000/, `${name}.svg must use monochrome #000000 for tintColor`);
      assert.doesNotMatch(svg, /linearGradient|radialGradient/i, `${name}.svg must not use gradients`);
      assert.ok(
        iconRegistry.includes(`"${name}"`) || iconRegistry.includes(`${name}:`),
        `src/ui/icon.tsx must register "${name}"`,
      );
    }
  });
});
