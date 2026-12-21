import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "nsh") {
      return { url: "nsh-test-runtime:nsh", shortCircuit: true };
    }
    if (specifier === "nsh/base") {
      return { url: "nsh-test-runtime:nsh-base", shortCircuit: true };
    }
    if (
      context.parentURL?.includes("/src/") &&
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".tsx") &&
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".mjs")
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "nsh-test-runtime:nsh-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
let alertHandler = async () => ({ action: "discard" });
export function __setAlertDialogHandler(fn) {
  alertHandler = fn;
}
export const AlertDialog = {
  async show(options) {
    return await alertHandler(options);
  },
};
`,
      };
    }
    if (url === "nsh-test-runtime:nsh") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
let activeObserver = null;
let batchDepth = 0;
const pendingEffects = new Set();

function runEffect(eff) {
  for (const deps of eff.deps) deps.delete(eff);
  eff.deps.clear();
  if (eff.disposed) return;
  const prev = activeObserver;
  activeObserver = eff;
  try {
    if (typeof eff.cleanup === "function") eff.cleanup();
    eff.cleanup = eff.fn();
  } finally {
    activeObserver = prev;
  }
}

function flushEffects() {
  if (batchDepth > 0) return;
  while (pendingEffects.size > 0) {
    const queue = Array.from(pendingEffects);
    pendingEffects.clear();
    for (const eff of queue) {
      if (!eff.disposed) runEffect(eff);
    }
  }
}

export function signal(initial, options) {
  let value = initial;
  const subs = new Set();
  const equals = options && "equals" in options ? options.equals : Object.is;
  function read() {
    if (activeObserver) {
      subs.add(activeObserver);
      activeObserver.deps.add(subs);
    }
    return value;
  }
  read.set = (next) => {
    if (equals !== false && (typeof equals === "function" ? equals(value, next) : value === next)) return;
    value = next;
    for (const sub of Array.from(subs)) pendingEffects.add(sub);
    flushEffects();
  };
  read.update = (fn) => read.set(fn(value));
  return read;
}

export function computed(fn) {
  return () => fn(undefined);
}

export function effect(fn) {
  const eff = { fn, deps: new Set(), cleanup: undefined, disposed: false };
  runEffect(eff);
  return () => {
    eff.disposed = true;
    for (const deps of eff.deps) deps.delete(eff);
    eff.deps.clear();
    if (typeof eff.cleanup === "function") eff.cleanup();
  };
}

export function batch(fn) {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) flushEffects();
  }
}

export function untracked(fn) {
  const prev = activeObserver;
  activeObserver = null;
  try {
    return fn();
  } finally {
    activeObserver = prev;
  }
}

const memStorage = new Map();
export const Storage = {
  async getItem(k) { return memStorage.has(k) ? memStorage.get(k) : null; },
  async setItem(k, v) { memStorage.set(k, String(v)); },
  async removeItem(k) { memStorage.delete(k); },
};

export const Clipboard = {
  async writeText() { return "copied"; },
};

const currentScheme = signal("dark");
export const horizontalSizeClass = signal("regular");
export function colorScheme() {
  return currentScheme();
}
export function setColorScheme(next) {
  currentScheme.set(next === "light" ? "light" : "dark");
}

let defaultPalette = { light: {}, dark: {} };
let runtimeThemeOverride = null;
const setThemeCalls = [];

export function setTheme(next) {
  setThemeCalls.push(next);
  runtimeThemeOverride = next ?? null;
}

export function token(name) {
  const mode = currentScheme();
  const overrideVars = runtimeThemeOverride?.cssVars?.[mode];
  if (overrideVars && name in overrideVars) return overrideVars[name];
  const baseVars = defaultPalette?.[mode];
  if (baseVars && name in baseVars) return baseVars[name];
  return "";
}

export function __configureDefaultThemePalette(palette) {
  defaultPalette = palette ?? { light: {}, dark: {} };
}

export function __getSetThemeCalls() {
  return setThemeCalls.slice();
}

export function __clearSetThemeCalls() {
  setThemeCalls.length = 0;
}

export const UrlScheme = { url: () => undefined };
`,
      };
    }
    return nextLoad(url, context);
  },
});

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

  it("satisfies WCAG AA >= 4.5:1 contrast across button fills, accent text, and all painted interactive surfaces", async () => {
    const raw = await readFile(join(REPO_ROOT, "nsh.json"), "utf8");
    const config = JSON.parse(raw);
    const { light, dark } = config.theme.cssVars;

    // Preserve white-on-blue button fills and AA-safe dim tokens
    assert.equal(dark.primary, "#2563eb");
    assert.equal(dark["primary-hover"], "#1d4ed8");
    assert.equal(dark["primary-foreground"], "#ffffff");
    assert.equal(dark["dim-foreground"], "#91919a");
    assert.equal(light.primary, "#2563eb");
    assert.equal(light["primary-hover"], "#1d4ed8");
    assert.equal(light["primary-foreground"], "#ffffff");
    assert.equal(light["dim-foreground"], "#63636a");

    const paintedSurfaces = [
      "background",
      "sidebar",
      "card",
      "surface-soft",
      "surface-raised",
      "sidebar-accent",
      "surface-hover",
      "surface-inset",
      "popover",
    ];

    const checks = [
      ["dark.primary-foreground on dark.primary", dark["primary-foreground"], dark.primary],
      ["dark.primary-foreground on dark.primary-hover", dark["primary-foreground"], dark["primary-hover"]],
      ["light.primary-foreground on light.primary", light["primary-foreground"], light.primary],
      ["light.primary-foreground on light.primary-hover", light["primary-foreground"], light["primary-hover"]],
      ["dark.destructive-foreground on dark.destructive", dark["destructive-foreground"], dark.destructive],
      ["light.destructive-foreground on light.destructive", light["destructive-foreground"], light.destructive],
      ["light.terminal-fg on light.terminal-bg", light["terminal-fg"], light["terminal-bg"]],
      ["light.terminal-muted on light.terminal-bg", light["terminal-muted"], light["terminal-bg"]],
      ["dark.terminal-fg on dark.terminal-bg", dark["terminal-fg"], dark["terminal-bg"]],
      ["dark.terminal-muted on dark.terminal-bg", dark["terminal-muted"], dark["terminal-bg"]],
      ["dark.accent-text on dark.primary-soft", dark["accent-text"], dark["primary-soft"]],
      ["light.accent-text on light.primary-soft", light["accent-text"], light["primary-soft"]],
    ];

    for (const [mode, palette] of [["dark", dark], ["light", light]]) {
      for (const fgToken of ["foreground", "muted-foreground", "dim-foreground", "accent-text"]) {
        for (const bgToken of paintedSurfaces) {
          checks.push([
            `${mode}.${fgToken} on ${mode}.${bgToken}`,
            palette[fgToken],
            palette[bgToken],
          ]);
        }
      }
    }

    for (const [label, fg, bg] of checks) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`,
      );
    }
  });

  it("wires accent-text to Markdown links & Composer slash commands and keeps TerminalPane narrow-split controls reachable", async () => {
    const themeSrc = await readFile(join(REPO_ROOT, "src/theme.ts"), "utf8");
    assert.match(themeSrc, /link:\s*["']text-accent-text\b/);

    const messageRowsSrc = await readFile(join(REPO_ROOT, "src/components/transcript/MessageRows.tsx"), "utf8");
    assert.match(messageRowsSrc, /classes=\{markdownClasses\}/);

    const composerSrc = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(composerSrc, /SlashCommandTray[\s\S]*text-accent-text[^>]*>\{item\(\)\.cmd\}/);

    const paneSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8");
    assert.match(paneSrc, /onLayout=\{/);
    assert.match(paneSrc, /compactActions/);
    assert.match(paneSrc, /overflowMenuItems/);
    assert.match(paneSrc, /CascadeMenu/);
  });

  it("uses neutral monochrome CTA styling on empty/main workbench canvas with >= 4.5:1 contrast", async () => {
    const raw = await readFile(join(REPO_ROOT, "nsh.json"), "utf8");
    const config = JSON.parse(raw);
    const { light, dark } = config.theme.cssVars;

    for (const [mode, palette] of [["dark", dark], ["light", light]]) {
      const ratio = contrastRatio(palette.background, palette.foreground);
      assert.ok(
        ratio >= 4.5,
        `${mode} monochrome CTA (${palette.background} on ${palette.foreground}) contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`,
      );
    }

    const buttonSrc = await readFile(join(REPO_ROOT, "src/ui/button.tsx"), "utf8");
    assert.match(buttonSrc, /monochrome:[^\n]*bg-foreground[^\n]*text-background/);
    assert.match(buttonSrc, /variant === "monochrome"\) return "background"/);

    const iconSrc = await readFile(join(REPO_ROOT, "src/ui/icon.tsx"), "utf8");
    assert.match(iconSrc, /case "background":\s*return reactiveToken\("background"\)/);

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /variant="monochrome"[\s\S]{0,120}label="打开调度中心"/);

    const composerSrc = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(composerSrc, /rounded-full[\s\S]{0,240}bg-foreground text-background[\s\S]{0,240}name="arrow-up"/);
  });

  it("uses AA-safe accent-text (>= 4.5:1) on primary-soft in both themes with zero bare text-primary in src/", async () => {
    const raw = await readFile(join(REPO_ROOT, "nsh.json"), "utf8");
    const config = JSON.parse(raw);
    const { light, dark } = config.theme.cssVars;

    assert.equal(dark.primary, "#2563eb");
    assert.equal(dark["primary-hover"], "#1d4ed8");
    assert.equal(dark["accent-text"], "#60a5fa");
    assert.equal(dark["dim-foreground"], "#91919a");
    assert.equal(light.primary, "#2563eb");
    assert.equal(light["primary-hover"], "#1d4ed8");
    assert.equal(light["accent-text"], "#1d4ed8");
    assert.equal(light["dim-foreground"], "#63636a");

    for (const [mode, palette] of [["dark", dark], ["light", light]]) {
      const ratio = contrastRatio(palette["accent-text"], palette["primary-soft"]);
      assert.ok(
        ratio >= 4.5,
        `${mode}.accent-text (${palette["accent-text"]}) on ${mode}.primary-soft (${palette["primary-soft"]}) contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`,
      );
    }

    async function collectSourceFiles(dir) {
      const entries = await readdir(dir, { withFileTypes: true });
      const files = [];
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...await collectSourceFiles(fullPath));
        } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
          files.push(fullPath);
        }
      }
      return files;
    }

    const srcFiles = await collectSourceFiles(join(REPO_ROOT, "src"));
    const offenders = [];
    for (const file of srcFiles) {
      const content = await readFile(file, "utf8");
      if (/\btext-primary(?!-foreground)\b/.test(content)) {
        offenders.push(file.slice(REPO_ROOT.length + 1));
      }
    }
    assert.deepEqual(offenders, [], `Found bare text-primary classes in: ${offenders.join(", ")}`);

    const newThreadSrc = await readFile(join(REPO_ROOT, "src/components/NewThreadDialog.tsx"), "utf8");
    assert.match(newThreadSrc, /bg-primary-soft[\s\S]{0,400}text-accent-text/);

    const centerHeaderSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(centerHeaderSrc, /bg-primary-soft[\s\S]{0,200}text-accent-text/);

    const iconSrc = await readFile(join(REPO_ROOT, "src/ui/icon.tsx"), "utf8");
    assert.match(iconSrc, /case "accent":\s*return reactiveToken\("accent-text"\)/);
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

  it("renders all 7 additions as inline currentColor SVGs that respect glyphSize and ICON_METRICS", async () => {
    const iconRegistry = await readFile(join(REPO_ROOT, "src/ui/icon.tsx"), "utf8");
    const inlineIcons = await readFile(join(REPO_ROOT, "src/ui/inline-icon.ts"), "utf8");
    assert.match(inlineIcons, /createElementNS/);
    assert.match(inlineIcons, /"http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(inlineIcons, /"stroke",\s*"currentColor"/);
    assert.match(inlineIcons, /"stroke-width",\s*"1\.5"/);
    assert.match(inlineIcons, /export function mountInlineIcon\(hostId: string, name: InlineIconName, glyphSize = 24\): void/);
    assert.match(inlineIcons, /"width",\s*sizeAttr/);
    assert.match(inlineIcons, /"height",\s*sizeAttr/);
    assert.match(inlineIcons, /"viewBox",\s*"0 0 24 24"/);
    assert.doesNotMatch(inlineIcons, /style\.color\s*=/, "inline-icon.ts must not override SVG foreground via style.color");
    assert.match(iconRegistry, /INLINE_ICON_NAMES/);
    assert.match(iconRegistry, /"inherit"/);
    assert.match(iconRegistry, /const useInlineWeb = \(\) => platform\.os === "web" && isInlineIcon\(own\.name\);/);
    assert.match(iconRegistry, /<If\s+when=\{useInlineWeb\(\)\}/);
    assert.match(iconRegistry, /<InlineWebIcon[\s\S]*?name=\{own\.name as InlineIconName\}/);
    const webInlineBranch = iconRegistry.slice(
      iconRegistry.indexOf("function InlineWebIcon"),
      iconRegistry.indexOf("export function Icon"),
    );
    assert.match(webInlineBranch, /const name = own\.name;/);
    assert.match(webInlineBranch, /clearTimeout\(timer\)/);
    assert.match(webInlineBranch, /onLayout=\{\(\) => \{[\s\S]*?own\.name[\s\S]*?mountInlineIcon\(hostId, name, metrics\(\)\.glyphSize\)/);
    assert.match(webInlineBranch, /metrics\(\)\.frameClass/);
    assert.match(webInlineBranch, /metrics\(\)\.glyphSize/);
    assert.doesNotMatch(webInlineBranch, /\bsize-6\b/, "web inline icon branch must not hardcode size-6");
    assert.doesNotMatch(webInlineBranch, /width:\s*24/, "web inline icon branch must not hardcode 24px width");
    for (const name of expectedIcons) {
      const svg = await readFile(join(REPO_ROOT, "src/assets/icons", `${name}.svg`), "utf8");
      assert.match(svg, /viewBox="0 0 24 24"/, `${name}.svg must use 24x24 viewBox`);
      assert.match(svg, /#000000/, `${name}.svg must use monochrome #000000 for tintColor`);
      assert.doesNotMatch(svg, /linearGradient|radialGradient/i, `${name}.svg must not use gradients`);
      assert.ok(inlineIcons.includes(`"${name}"`), `inline-icon.ts must define "${name}"`);
    }
  });

  it("aligns sibling inline icon sizes across Inspector, Sidebar, FilesTab, Transcript, CenterHeader, and Composer", async () => {
    const inspector = await readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8");
    assert.match(
      inspector,
      /<Icon\s+name=\{tab\.icon\}\s+size="xs"/,
      "Inspector review tabs must render diff at xs alongside sibling tab icons",
    );
    const sidebar = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.match(
      sidebar,
      /<Icon name="panel-left" size="sm" tone="inherit" \/>/,
      "Sidebar top bar must render panel-left at sm alongside sibling icons",
    );
    assert.match(
      sidebar,
      /<Icon name="chevron-left" size="sm" tone="inherit" \/>/,
      "Sidebar top bar must render chevron-left at sm alongside sibling icons",
    );
    assert.match(
      sidebar,
      /<Icon name="kanban" size="xs" tone=\{fleetCounts\(\)\.blocked > 0 \? "danger" : "inherit"\} \/>/,
      "Sidebar compact mode row must render kanban at xs alongside compact tab icons",
    );
    assert.match(
      sidebar,
      /<Icon name="chevron-left" size="xs" tone="inherit" \/>/,
      "Sidebar workspace carousel must render chevron-left at xs alongside chevron-right",
    );
    for (const label of ["上一个工作区", "下一个工作区"]) {
      assert.match(
        sidebar,
        new RegExp(`accessibilityLabel="${label}"[\\s\\S]{0,280}size-(?:6|7|8|9) min-h-(?:6|7|8|9)`),
        `${label} must preserve accessible button sizing without clipping`,
      );
    }
    const filesTab = await readFile(join(REPO_ROOT, "src/components/review/FilesTab.tsx"), "utf8");
    assert.match(
      filesTab,
      /<Icon name="arrow-up" size="xs" tone=\{findResult\(\)\.count > 0 \? "default" : "disabled"\} \/>/,
      "FilesTab search bar must render arrow-up at xs alongside arrow-down and close",
    );
    const transcript = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(
      transcript,
      /<Icon name="arrow-up" size="sm" tone="muted" \/>/,
      "Transcript search bar must render arrow-up at sm alongside arrow-down",
    );
    const centerHeader = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(
      centerHeader,
      /<Icon name="panel-left" size="sm" tone="inherit" \/>/,
      "CenterHeader must render panel-left at sm alongside peer toolbar icons",
    );
    assert.match(
      centerHeader,
      /<Icon name="diff" size="sm" tone=\{hasDirtyChanges\(\) \|\| \(inspectorOpen\(\) && reviewTab\(\) === "changes"\) \? "default" : "inherit"\} \/>/,
      "CenterHeader must render diff at sm alongside peer toolbar icons",
    );
    const composer = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(
      composer,
      /<Icon name="sliders" size="xs" tone=\{configOpen\(\) \? "default" : "inherit"\} \/>/,
      "Composer config trigger must render sliders at xs alongside chevron-down and settings",
    );
    assert.match(
      composer,
      /<Icon\s+name="paperclip"\s+size="sm"\s+tone="inherit"\s*\/>/,
      "Composer attachment button must render paperclip at sm alongside circular stop control",
    );
    assert.match(
      composer,
      /<Icon name="arrow-up" size="sm" tone=\{canSend\(\) \? "background" : "muted"\} \/>/,
      "Composer submit button must render arrow-up at sm alongside circular stop control",
    );
    const pendingBoard = await readFile(join(REPO_ROOT, "src/components/PendingBoardDialog.tsx"), "utf8");
    assert.match(
      pendingBoard,
      /<Icon name="kanban" size="md" tone="muted" \/>/,
      "PendingBoardDialog heading must preserve kanban at md beside its level-2 heading",
    );
  });

  it("mountInlineIcon defaults to 24px, updates existing SVGs on size change, and replaces SVGs on name change", async () => {
    const mod = await import("../src/ui/inline-icon.ts");
    const children = [{ className: "nsh-run" }];
    const createdSvgs = [];
    const makeSvg = () => {
      const attrs = new Map();
      const svg = {
        attrs,
        style: { display: "", width: "", height: "", flex: "", pointerEvents: "" },
        innerHTML: "",
        getAttribute(k) { return attrs.get(k) ?? null; },
        setAttribute(k, v) { attrs.set(k, v); },
        remove() {
          const idx = children.indexOf(this);
          if (idx >= 0) children.splice(idx, 1);
        },
      };
      createdSvgs.push(svg);
      return svg;
    };
    const host = {
      querySelector(sel) {
        if (sel === "svg[data-nsh-icon]") {
          return children.find((c) => typeof c.getAttribute === "function" && c.getAttribute("data-nsh-icon") !== null) ?? null;
        }
        return null;
      },
      appendChild(node) { children.push(node); },
    };
    const prevDoc = globalThis.document;
    let createCalls = 0;
    globalThis.document = {
      querySelector(sel) {
        return sel === '[data-testid="host-diff"]' ? host : null;
      },
      createElementNS(_ns, _tag) {
        createCalls += 1;
        return makeSvg();
      },
    };
    try {
      mod.mountInlineIcon("host-diff", "diff");
      assert.equal(children.length, 2);
      assert.equal(createCalls, 1);
      const firstSvg = createdSvgs[0];
      assert.equal(children[0].className, "nsh-run");
      assert.equal(firstSvg.getAttribute("data-nsh-icon"), "diff");
      assert.equal(firstSvg.getAttribute("stroke"), "currentColor");
      assert.equal(firstSvg.getAttribute("stroke-width"), "1.5");
      assert.equal(firstSvg.getAttribute("width"), "24");
      assert.equal(firstSvg.getAttribute("height"), "24");
      assert.equal(firstSvg.style.width, "24px");
      assert.equal(firstSvg.style.height, "24px");
      assert.equal("color" in firstSvg.style, false);

      // Re-rendering with a new glyphSize updates the existing SVG in place without recreating it.
      mod.mountInlineIcon("host-diff", "diff", 14);
      assert.equal(children.length, 2);
      assert.equal(createCalls, 1);
      assert.equal(firstSvg.getAttribute("width"), "14");
      assert.equal(firstSvg.getAttribute("height"), "14");
      assert.equal(firstSvg.style.width, "14px");
      assert.equal(firstSvg.style.height, "14px");

      // Subsequent resize updates again cleanly.
      mod.mountInlineIcon("host-diff", "diff", 16);
      assert.equal(children.length, 2);
      assert.equal(createCalls, 1);
      assert.equal(firstSvg.getAttribute("width"), "16");
      assert.equal(firstSvg.getAttribute("height"), "16");
      assert.equal(firstSvg.style.width, "16px");
      assert.equal(firstSvg.style.height, "16px");

      // Changing the icon name removes the previous SVG and mounts the new glyph at the active glyphSize.
      mod.mountInlineIcon("host-diff", "arrow-up", 14);
      assert.equal(children.length, 2);
      assert.equal(createCalls, 2);
      const secondSvg = createdSvgs[1];
      assert.notEqual(secondSvg, firstSvg);
      assert.equal(children.includes(firstSvg), false);
      assert.equal(children[1], secondSvg);
      assert.equal(secondSvg.getAttribute("data-nsh-icon"), "arrow-up");
      assert.equal(secondSvg.getAttribute("width"), "14");
      assert.equal(secondSvg.getAttribute("height"), "14");
      assert.equal(secondSvg.style.width, "14px");
      assert.equal(secondSvg.style.height, "14px");
      assert.notEqual(secondSvg.innerHTML, firstSvg.innerHTML);
    } finally {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }
  });
});

describe("UI primitives sizing, focus rings, and keyboard handling", () => {
  it("MenuPanel cleans up timers on unmount, avoids double Enter/Space activation, and uses min-h-8 rows", async () => {
    const menuSrc = await readFile(join(REPO_ROOT, "src/ui/menu.tsx"), "utf8");
    assert.match(
      menuSrc,
      /effect\(\(\) => \(\) => \{\s*clearTimers\(\);\s*\}\);/,
      "MenuPanel must clear pending open/close timers on unmount",
    );
    const keyDownStart = menuSrc.indexOf("const handleKeyDown =");
    const keyDownEnd = menuSrc.indexOf("const activeChildItem =");
    const keyDownBody = menuSrc.slice(keyDownStart, keyDownEnd);
    assert.doesNotMatch(
      keyDownBody,
      /event\.key === "Enter"|event\.key === " "/,
      "MenuPanel handleKeyDown must not duplicate BaseButton onPress activation for Enter/Space",
    );
    assert.match(keyDownBody, /event\.key === "Escape"/, "MenuPanel must keep Escape close handling");
    assert.match(keyDownBody, /event\.key === "ArrowDown"/, "MenuPanel must keep arrow navigation");
    assert.match(
      menuSrc,
      /captureKeys=\{\["up", "down", "left", "right", "home", "end", "escape"\]\}/,
      "MenuPanel captureKeys must omit enter/space while keeping navigation and escape keys",
    );
    assert.match(
      menuSrc,
      /onPress=\{\(\) => handleRowPress\(index\(\), item\(\)\)\}\s*class=\{`min-h-8 /,
      "MenuPanel rows must enforce 32px min-h-8 height floor",
    );
  });

  it("CascadeMenu exposes menu ARIA state, preserves keyboard index on pointer leave, syncs onFocus, and gates hover submenu autofocus", async () => {
    const [menuModel, comboboxModel, menuSrc] = await Promise.all([
      import("../src/ui/menu-model.ts"),
      import("../src/ui/combobox-model.ts"),
      readFile(join(REPO_ROOT, "src/ui/menu.tsx"), "utf8"),
    ]);

    // 1. Pure ARIA prop builders for root trigger and submenu parent rows.
    assert.deepEqual(menuModel.buildMenuTriggerAriaProps(false), {
      "aria-haspopup": "menu",
      "aria-expanded": "false",
    });
    assert.deepEqual(menuModel.buildMenuTriggerAriaProps(true), {
      "aria-haspopup": "menu",
      "aria-expanded": "true",
    });
    assert.deepEqual(menuModel.buildMenuItemAriaProps(false, false), {
      role: "menuitem",
    });
    assert.deepEqual(menuModel.buildMenuItemAriaProps(true, false), {
      role: "menuitem",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
    });
    assert.deepEqual(menuModel.buildMenuItemAriaProps(true, true), {
      role: "menuitem",
      "aria-haspopup": "menu",
      "aria-expanded": "true",
    });

    // 2. Pointer leave clears pointerIndex without resetting keyboard activeIndex; onFocus updates activeIndex.
    const items = [
      { id: "a" },
      { id: "b", disabled: true },
      { id: "c", children: [{ id: "c-1" }] },
      { id: "d" },
    ];
    const state = menuModel.createMenuPanelFocusState();
    menuModel.applyMenuRowFocus(state, 0);
    assert.equal(state.activeIndex, 0);
    menuModel.applyMenuRowEnter(state, 2);
    assert.equal(state.pointerIndex, 2);
    assert.equal(state.activeIndex, 2);
    menuModel.applyMenuRowLeave(state, 2);
    assert.equal(state.pointerIndex, null);
    assert.equal(state.activeIndex, 2);
    assert.equal(menuModel.resolveMenuArrowTarget(items, state.activeIndex, "ArrowDown"), 3);

    // 3. Hover open keeps submenuFocusOnOpen=false, keyboard open sets submenuFocusOnOpen=true.
    menuModel.applyMenuOpenSubmenu(state, 2, false);
    assert.equal(state.openIndex, 2);
    assert.equal(state.submenuFocusOnOpen, false);
    menuModel.applyMenuOpenSubmenu(state, 2, true);
    assert.equal(state.submenuFocusOnOpen, true);
    assert.equal(menuModel.applyMenuCloseSubmenu(state), 2);
    assert.equal(state.openIndex, null);
    assert.equal(state.submenuFocusOnOpen, false);

    // 4. DOM bridge syncs aria-haspopup/aria-expanded on trigger and direct submenu items only.
    const makeEl = (tag, initAttrs = {}) => {
      const attrs = new Map(Object.entries(initAttrs));
      return {
        tagName: tag,
        attrs,
        getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
        setAttribute(name, value) { attrs.set(name, String(value)); },
        removeAttribute(name) { attrs.delete(name); },
      };
    };
    const triggerBtn = makeEl("BUTTON");
    const item0 = makeEl("BUTTON", { role: "menuitem" });
    const item1 = makeEl("BUTTON", { role: "menuitem" });
    const nestedChild = makeEl("BUTTON", { role: "menuitem" });
    const nestedMenu = makeEl("DIV", { role: "menu" });
    const panelEl = {
      ...makeEl("DIV", { role: "menu" }),
      querySelectorAll(sel) {
        return sel === '[role="menuitem"]' ? [item0, item1, nestedChild] : [];
      },
    };
    item0.closest = () => panelEl;
    item1.closest = () => panelEl;
    nestedChild.closest = () => nestedMenu;
    const mockDoc = {
      querySelector(sel) {
        if (sel === '[data-testid="menu-trigger-host"]') return { querySelector: () => triggerBtn };
        if (sel === '[data-testid="menu-panel-host"]') return panelEl;
        return null;
      },
    };

    assert.equal(
      comboboxModel.syncMenuTriggerDom({ triggerHostId: "menu-trigger-host", open: false, globals: { document: mockDoc } }),
      true,
    );
    assert.equal(triggerBtn.getAttribute("aria-haspopup"), "menu");
    assert.equal(triggerBtn.getAttribute("aria-expanded"), "false");

    assert.equal(
      comboboxModel.syncMenuTriggerDom({ triggerHostId: "menu-trigger-host", open: true, globals: { document: mockDoc } }),
      true,
    );
    assert.equal(triggerBtn.getAttribute("aria-expanded"), "true");

    const syncedCount = comboboxModel.syncMenuPanelItemsDom({
      panelTestId: "menu-panel-host",
      items: [
        { hasChildren: false, isOpen: false },
        { hasChildren: true, isOpen: true },
      ],
      globals: { document: mockDoc },
    });
    assert.equal(syncedCount, 2);
    assert.equal(item0.getAttribute("aria-haspopup"), null);
    assert.equal(item1.getAttribute("aria-haspopup"), "menu");
    assert.equal(item1.getAttribute("aria-expanded"), "true");
    assert.equal(nestedChild.getAttribute("aria-haspopup"), null);

    // 5. Source wiring checks in src/ui/menu.tsx.
    assert.match(menuSrc, /syncMenuTriggerDom\(/);
    assert.match(menuSrc, /syncMenuPanelItemsDom\(/);
    assert.match(menuSrc, /onFocus=\{\(\) => handleRowFocus\(index\(\)\)\}/);
    assert.match(menuSrc, /autoFocusFirst=\{submenuFocusOnOpen\(\)\}/);
    assert.match(menuSrc, /openSubmenu\(index, false\)/);
    assert.match(menuSrc, /openSubmenu\(idx, true\)/);
    assert.doesNotMatch(menuSrc, /hoveredIndex\.set\(null\)/);
  });

  it("shared combobox primitive is exported and adopted by CommandPalette, QuickOpenDialog, and Composer", async () => {
    const [uiIndexSrc, paletteSrc, quickOpenSrc, composerSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/ui/index.ts"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/QuickOpenDialog.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8"),
    ]);

    assert.match(uiIndexSrc, /export\s*\{[\s\S]*\bcreateCombobox\b[\s\S]*\}\s*from\s*"\.\/combobox"/);
    assert.match(paletteSrc, /createCombobox\("command-palette"\)/);
    assert.match(paletteSrc, /testID=\{combobox\.inputHostId\}/);
    assert.match(paletteSrc, /testID=\{combobox\.listboxHostId\}/);

    assert.match(quickOpenSrc, /createCombobox\("quick-open"\)/);
    assert.match(quickOpenSrc, /role="listbox"/);
    assert.match(quickOpenSrc, /<BaseButton[\s\S]*?role="option"/);
    // Secondary "@ 引用" button must stay outside the role="option" BaseButton.
    const optionEnd = quickOpenSrc.indexOf("</BaseButton>", quickOpenSrc.indexOf('role="option"'));
    const citeIdx = quickOpenSrc.indexOf('label="@ 引用"');
    assert.ok(optionEnd > 0 && citeIdx > optionEnd, 'QuickOpenDialog "@ 引用" button must remain outside role="option"');

    assert.match(composerSrc, /createCombobox\("composer-slash"\)/);
    assert.match(composerSrc, /createCombobox\("composer-mention"\)/);
    assert.match(composerSrc, /scheduleMultiTrayComboboxSync\(/);
  });

  it("Checkbox uses rounded-[4px] square indicator without altering global radius-sm token", async () => {
    const checkboxSrc = await readFile(join(REPO_ROOT, "src/ui/checkbox.tsx"), "utf8");
    assert.match(checkboxSrc, /indicatorClass="size-4 items-center justify-center rounded-\[4px\]/);
    assert.doesNotMatch(checkboxSrc, /indicatorClass="[^"]*rounded-\(--radius-sm\)/);

    const nshConfig = JSON.parse(await readFile(join(REPO_ROOT, "nsh.json"), "utf8"));
    assert.equal(nshConfig.theme.cssVars.theme["radius-sm"], "8px");
  });

  it("OptionSelect, RowContextMenu, and OtpCodeInput enforce min-h-8 targets and shared focusRingClass", async () => {
    const [selectSrc, contextMenuSrc, otpSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/ui/select.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/ui/context-menu.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/ui/otp-input.tsx"), "utf8"),
    ]);

    assert.match(
      selectSrc,
      /itemClass=\{`min-h-8 [^`]*\$\{focusRingClass\}`\}/,
      "OptionSelect itemClass must include min-h-8 and focusRingClass",
    );

    const menuItemMatches = [...contextMenuSrc.matchAll(/<MenuItem[\s\S]*?class=\{`([^`]+)`\}/g)];
    assert.equal(menuItemMatches.length, 2, "RowContextMenu should style both normal and danger MenuItem blocks");
    for (const match of menuItemMatches) {
      assert.match(match[1], /\bmin-h-8\b/, "RowContextMenu MenuItem must include min-h-8");
      assert.match(match[1], /\$\{focusRingClass\}/, "RowContextMenu MenuItem must include focusRingClass");
    }

    assert.match(otpSrc, /import \{ focusRingClass, motionClasses \} from "\.\.\/theme";/);
    assert.match(otpSrc, /cellClass=\{`[^`]*\$\{focusRingClass\}[^`]*`\}/);
    assert.doesNotMatch(otpSrc, /outline-ring\/40/);
  });
});

describe("sidebar-model: thread navigation history stack", () => {
  it("initializes empty and reports cannot navigate back or forward", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const empty = mod.createNavHistory();
    assert.deepEqual(empty, { entries: [], index: -1 });
    assert.equal(mod.canNavBack(empty), false);
    assert.equal(mod.canNavForward(empty), false);
    assert.equal(mod.stepNavHistory(empty, -1).sessionId, undefined);
    assert.equal(mod.stepNavHistory(empty, 1).sessionId, undefined);
  });

  it("deduplicates consecutive identical IDs, ignores blanks, and steps back/forward without re-pushing", async () => {
    const mod = await import("../src/sidebar-model.ts");
    let state = mod.createNavHistory();
    state = mod.pushNavHistory(state, "   ");
    assert.deepEqual(state, { entries: [], index: -1 });

    state = mod.pushNavHistory(state, "s1");
    state = mod.pushNavHistory(state, "s1");
    assert.deepEqual(state, { entries: ["s1"], index: 0 });
    assert.equal(mod.canNavBack(state), false);

    state = mod.pushNavHistory(state, "s2");
    state = mod.pushNavHistory(state, "s3");
    assert.deepEqual(state, { entries: ["s1", "s2", "s3"], index: 2 });
    assert.equal(mod.canNavBack(state), true);
    assert.equal(mod.canNavForward(state), false);

    const back1 = mod.stepNavHistory(state, -1);
    assert.equal(back1.sessionId, "s2");
    assert.deepEqual(back1.state, { entries: ["s1", "s2", "s3"], index: 1 });
    assert.equal(mod.canNavBack(back1.state), true);
    assert.equal(mod.canNavForward(back1.state), true);

    // Pushing the current active ID at index 1 preserves the forward branch
    const noopPush = mod.pushNavHistory(back1.state, "s2");
    assert.deepEqual(noopPush, { entries: ["s1", "s2", "s3"], index: 1 });

    const back2 = mod.stepNavHistory(back1.state, -1);
    assert.equal(back2.sessionId, "s1");
    assert.equal(back2.state.index, 0);
    assert.equal(mod.canNavBack(back2.state), false);
    assert.equal(mod.canNavForward(back2.state), true);

    const fwd1 = mod.stepNavHistory(back2.state, 1);
    assert.equal(fwd1.sessionId, "s2");
    assert.deepEqual(fwd1.state, { entries: ["s1", "s2", "s3"], index: 1 });
  });

  it("truncates forward branch after stepping back and caps length cleanly", async () => {
    const mod = await import("../src/sidebar-model.ts");
    let state = mod.createNavHistory("s1");
    state = mod.pushNavHistory(state, "s2");
    state = mod.pushNavHistory(state, "s3");
    const back = mod.stepNavHistory(state, -1);
    assert.equal(back.sessionId, "s2");

    const branched = mod.pushNavHistory(back.state, "s4");
    assert.deepEqual(branched, { entries: ["s1", "s2", "s4"], index: 2 });
    assert.equal(mod.canNavForward(branched), false);

    let capped = mod.createNavHistory();
    for (const id of ["a", "b", "c", "d", "e"]) {
      capped = mod.pushNavHistory(capped, id, 3);
    }
    assert.deepEqual(capped, { entries: ["c", "d", "e"], index: 2 });

    let defaultCapped = mod.createNavHistory();
    for (let i = 0; i < 65; i += 1) {
      defaultCapped = mod.pushNavHistory(defaultCapped, `t-${i}`);
    }
    assert.equal(defaultCapped.entries.length, mod.DEFAULT_NAV_HISTORY_CAP);
    assert.equal(defaultCapped.index, mod.DEFAULT_NAV_HISTORY_CAP - 1);
    assert.equal(defaultCapped.entries[0], `t-${65 - mod.DEFAULT_NAV_HISTORY_CAP}`);
  });

  it("reconciles navHistory and button availability against live navigable targets across archive & deletion", async () => {
    const mod = await import("../src/sidebar-model.ts");

    // Case 1: View A -> B, archive B with archives hidden, auto-select A
    let state = mod.createNavHistory("A");
    state = mod.pushNavHistory(state, "B");
    const onlyA = new Set(["A"]);
    assert.equal(mod.canNavBack(state, onlyA, "A"), false);
    assert.equal(mod.canNavForward(state, onlyA, "A"), false);
    assert.equal(mod.stepNavHistory(state, -1, onlyA, "A").sessionId, undefined);
    const reconciled1 = mod.reconcileNavHistory(state, onlyA, "A");
    assert.deepEqual(reconciled1, { entries: ["A"], index: 0 });

    // Case 2: View A -> P, step Back to A, then delete PTY worktree P
    let ptyState = mod.pushNavHistory(mod.createNavHistory("A"), "P");
    ptyState = mod.stepNavHistory(ptyState, -1).state;
    assert.equal(mod.canNavForward(ptyState, onlyA, "A"), false);
    assert.equal(mod.stepNavHistory(ptyState, 1, onlyA, "A").sessionId, undefined);
    const reconciled2 = mod.reconcileNavHistory(ptyState, onlyA, "A");
    assert.deepEqual(reconciled2, { entries: ["A"], index: 0 });

    // Case 3: A -> B -> C, B hidden: Back from C skips B to A, Forward from A skips B to C
    let tri = mod.pushNavHistory(mod.pushNavHistory(mod.createNavHistory("A"), "B"), "C");
    const ac = new Set(["A", "C"]);
    assert.equal(mod.canNavBack(tri, ac, "C"), true);
    const stepBack = mod.stepNavHistory(tri, -1, ac, "C");
    assert.equal(stepBack.sessionId, "A");
    assert.equal(mod.canNavBack(stepBack.state, ac, "A"), false);
    assert.equal(mod.canNavForward(stepBack.state, ac, "A"), true);
    const stepFwd = mod.stepNavHistory(stepBack.state, 1, ac, "A");
    assert.equal(stepFwd.sessionId, "C");

    // Case 4: A -> B -> A, B hidden: Back must not no-op to A
    const aba = mod.pushNavHistory(mod.pushNavHistory(mod.createNavHistory("A"), "B"), "A");
    assert.equal(mod.canNavBack(aba, onlyA, "A"), false);
    assert.deepEqual(mod.reconcileNavHistory(aba, onlyA, "A"), { entries: ["A"], index: 0 });
  });
});

describe("sidebar-model: workspace card carousel", () => {
  it("unifies projects, standalone workspaces, and scratch into ordered cards with 01/N labels and counts", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const cards = mod.buildWorkspaceCards({
      projects: [
        {
          id: "proj-1",
          name: "WMS Core",
          primaryWorkspace: "/repos/wms",
          updatedAt: "2026-12-03T10:00:00.000Z",
        },
      ],
      workspaces: ["/repos/alpha", "/repos/beta"],
      sessions: [
        {
          id: "s-proj-blocked",
          title: "Fix lock",
          workspace: "/repos/wms",
          projectId: "proj-1",
          updatedAt: "2026-12-04T09:00:00.000Z",
          status: "awaiting_approval",
        },
        {
          id: "s-proj-idle",
          title: "Docs",
          workspace: "/repos/wms",
          projectId: "proj-1",
          updatedAt: "2026-12-03T09:00:00.000Z",
          status: "idle",
        },
        {
          id: "s-ws-working",
          title: "Build UI",
          workspace: "/repos/alpha",
          updatedAt: "2026-12-04T08:00:00.000Z",
          status: "running",
        },
        {
          id: "s-scratch-1",
          title: "Quick test",
          workspace: "/tmp/scratch-1",
          updatedAt: "2026-12-04T07:00:00.000Z",
          status: "completed",
        },
        {
          id: "s-dispatcher",
          title: "Dispatcher",
          workspace: "/repos/alpha",
          updatedAt: "2026-12-04T11:00:00.000Z",
          status: "running",
          agentRole: { kind: "dispatcher", ownerId: "root" },
        },
        {
          id: "s-child",
          title: "Subagent",
          workspace: "/repos/alpha",
          parentSessionId: "s-ws-working",
          updatedAt: "2026-12-04T11:00:00.000Z",
          status: "running",
        },
      ],
      threadMetaMap: {
        "s-scratch-1": {
          sessionId: "s-scratch-1",
          isolation: "scratch",
          workspace: "/tmp/scratch-1",
        },
      },
      attentionBySessionId: {
        "s-proj-blocked": "blocked",
        "s-proj-idle": "idle",
        "s-ws-working": "working",
        "s-scratch-1": "done",
      },
    });

    assert.equal(cards.length, 4);
    assert.deepEqual(
      cards.map((c) => ({
        key: c.key,
        kind: c.kind,
        title: c.title,
        indexLabel: c.indexLabel,
        threadCount: c.threadCount,
        attentionCount: c.attentionCount,
      })),
      [
        {
          key: "project:proj-1",
          kind: "project",
          title: "WMS Core",
          indexLabel: "01/04",
          threadCount: 2,
          attentionCount: 1,
        },
        {
          key: "workspace:/repos/alpha",
          kind: "workspace",
          title: "alpha",
          indexLabel: "02/04",
          threadCount: 1,
          attentionCount: 1,
        },
        {
          key: "workspace:/repos/beta",
          kind: "workspace",
          title: "beta",
          indexLabel: "03/04",
          threadCount: 0,
          attentionCount: 0,
        },
        {
          key: "scratch",
          kind: "scratch",
          title: "临时目录",
          indexLabel: "04/04",
          threadCount: 1,
          attentionCount: 1,
        },
      ],
    );
    assert.equal(cards[0].subtitle, "2 个线程");
    assert.equal(cards[0].projectId, "proj-1");
    assert.equal(cards[0].workspacePath, "/repos/wms");
  });

  it("formats double-digit card counters cleanly (02/12) and omits scratch when empty", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const workspaces = Array.from({ length: 12 }, (_, i) => `/repos/ws-${i + 1}`);
    const cards = mod.buildWorkspaceCards({ workspaces, sessions: [] });
    assert.equal(cards.length, 12);
    assert.equal(cards[0].indexLabel, "01/12");
    assert.equal(cards[1].indexLabel, "02/12");
    assert.equal(cards[11].indexLabel, "12/12");
    assert.equal(cards.some((c) => c.kind === "scratch"), false);
  });
});

describe("sidebar-model: 3-bucket deduplicated thread grouping", () => {
  it("assigns every visible session to exactly one bucket and deduplicates conflicting IDs", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const nowMs = Date.parse("2026-12-04T12:00:00.000Z");
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const exactSevenDaysIso = new Date(nowMs - sevenDaysMs).toISOString();
    const olderIso = new Date(nowMs - sevenDaysMs - 1000).toISOString();

    const result = mod.groupSidebarThreads(
      [
        {
          id: "s-blocked",
          title: "Blocked",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T10:00:00.000Z",
          status: "awaiting_approval",
        },
        // Duplicate ID with different status must not create a second row
        {
          id: "s-blocked",
          title: "Blocked stale duplicate",
          workspace: "/repos/a",
          updatedAt: "2026-12-01T10:00:00.000Z",
          status: "idle",
        },
        {
          id: "s-working",
          title: "Working",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T11:00:00.000Z",
          status: "running",
        },
        {
          id: "s-pinned-old",
          title: "Pinned old",
          workspace: "/repos/a",
          updatedAt: olderIso,
          status: "idle",
        },
        {
          id: "s-recent-done",
          title: "Recent done",
          workspace: "/repos/a",
          updatedAt: exactSevenDaysIso,
          status: "completed",
        },
        {
          id: "s-older",
          title: "Older",
          workspace: "/repos/a",
          updatedAt: olderIso,
          status: "idle",
        },
        {
          id: "s-archived-recent",
          title: "Archived recent",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T11:30:00.000Z",
          status: "idle",
          archived: true,
        },
        {
          id: "s-dispatcher",
          title: "Dispatcher",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T11:50:00.000Z",
          status: "running",
          agentRole: { kind: "dispatcher", ownerId: "root" },
        },
        {
          id: "s-child",
          title: "Child",
          workspace: "/repos/a",
          parentSessionId: "s-working",
          updatedAt: "2026-12-04T11:55:00.000Z",
          status: "running",
        },
      ],
      nowMs,
      {
        attentionMap: {
          "s-blocked": "blocked",
          "s-working": "working",
          "s-pinned-old": "idle",
          "s-recent-done": "done",
          "s-older": "idle",
          "s-archived-recent": "idle",
        },
        pinnedIds: new Set(["s-pinned-old"]),
      },
    );

    assert.deepEqual(
      result.active.map((s) => s.id),
      ["s-blocked", "s-working", "s-pinned-old"],
    );
    assert.deepEqual(
      result.recent.map((s) => s.id),
      ["s-recent-done"],
    );
    assert.deepEqual(
      result.older.map((s) => s.id),
      ["s-archived-recent", "s-older"],
    );
    assert.deepEqual(
      result.groups.map((g) => g.label),
      ["进行中", "过去 7 天", "以往的对话"],
    );
    assert.equal(result.totalCount, 6);

    // Verify disjointness across all buckets
    const allIds = result.groups.flatMap((g) => g.sessions.map((s) => s.id));
    assert.equal(new Set(allIds).size, allIds.length);
  });

  it("sorts equal-attention active threads strictly by updatedAt desc rather than putting older pinned threads ahead", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const nowMs = Date.parse("2026-12-04T12:00:00.000Z");
    const result = mod.groupSidebarThreads(
      [
        {
          id: "s-pinned-blocked-old",
          title: "Pinned older blocked",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T09:00:00.000Z",
          status: "awaiting_approval",
        },
        {
          id: "s-newer-blocked",
          title: "Newer blocked",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T11:30:00.000Z",
          status: "awaiting_approval",
        },
        {
          id: "s-pinned-working-old",
          title: "Pinned older working",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T08:00:00.000Z",
          status: "running",
        },
        {
          id: "s-newer-working",
          title: "Newer working",
          workspace: "/repos/a",
          updatedAt: "2026-12-04T10:30:00.000Z",
          status: "running",
        },
        {
          id: "s-pinned-idle",
          title: "Pinned idle",
          workspace: "/repos/a",
          updatedAt: "2026-12-01T10:00:00.000Z",
          status: "idle",
        },
      ],
      nowMs,
      {
        pinnedIds: ["s-pinned-blocked-old", "s-pinned-working-old", "s-pinned-idle"],
      },
    );

    assert.deepEqual(
      result.active.map((s) => s.id),
      [
        "s-newer-blocked",
        "s-pinned-blocked-old",
        "s-newer-working",
        "s-pinned-working-old",
        "s-pinned-idle",
      ],
    );
  });

  it("filters grouped threads accurately by project, workspace, and scratch card keys", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const nowMs = Date.parse("2026-12-04T12:00:00.000Z");
    const sessions = [
      {
        id: "s-proj",
        title: "Proj thread",
        workspace: "/repos/a",
        projectId: "p1",
        updatedAt: "2026-12-04T11:00:00.000Z",
        status: "running",
      },
      {
        id: "s-ws-a",
        title: "WS A thread",
        workspace: "/repos/a",
        updatedAt: "2026-12-04T10:00:00.000Z",
        status: "idle",
      },
      {
        id: "s-scratch",
        title: "Scratch thread",
        workspace: "/tmp/sc-1",
        updatedAt: "2026-12-04T09:00:00.000Z",
        status: "idle",
      },
    ];
    const meta = {
      "s-scratch": { sessionId: "s-scratch", isolation: "scratch", workspace: "/tmp/sc-1" },
    };
    const knownProjectIds = new Set(["p1"]);

    const byProject = mod.groupSidebarThreads(sessions, nowMs, {
      filterCardKey: "project:p1",
      threadMetaMap: meta,
      knownProjectIds,
    });
    assert.deepEqual(byProject.active.map((s) => s.id), ["s-proj"]);
    assert.equal(byProject.totalCount, 1);

    const byWorkspace = mod.groupSidebarThreads(sessions, nowMs, {
      filterCardKey: "workspace:/repos/a",
      threadMetaMap: meta,
      knownProjectIds,
    });
    assert.deepEqual(byWorkspace.recent.map((s) => s.id), ["s-ws-a"]);
    assert.equal(byWorkspace.totalCount, 1);

    const byScratch = mod.groupSidebarThreads(sessions, nowMs, {
      filterCardKey: "scratch",
      threadMetaMap: meta,
      knownProjectIds,
    });
    assert.deepEqual(byScratch.recent.map((s) => s.id), ["s-scratch"]);
    assert.equal(byScratch.totalCount, 1);
  });

  it("keeps src/sidebar-model.ts free of nsh imports and wires store.ts navigation & carousel exports", async () => {
    const modelSource = await readFile(join(REPO_ROOT, "src/sidebar-model.ts"), "utf8");
    assert.doesNotMatch(modelSource, /from\s+["']nsh/);
    assert.doesNotMatch(modelSource, /from\s+["']\.\/protocol/);

    const storeSource = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    for (const symbol of [
      "navHistory",
      "canNavigateBack",
      "canNavigateForward",
      "navigateBack",
      "navigateForward",
      "activeCarouselCardKey",
      "setActiveCarouselCardKey",
      "stepCarouselCard",
      "workspaceCards",
      "activeCarouselCard",
      "sidebarThreadGroups",
    ]) {
      assert.ok(
        storeSource.includes(`export const ${symbol}`) || storeSource.includes(`export async function ${symbol}`) || storeSource.includes(`export function ${symbol}`),
        `src/store.ts must export ${symbol}`,
      );
    }
    assert.match(storeSource, /selectSession[\s\S]*recordNavHistory\(sessionId\)/);
  });

  it("formats sidebar row timestamps cleanly for same-day, recent weekday, and older dates", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const now = new Date(2026, 11, 4, 18, 30, 0).getTime(); // 2026-12-04 (Fri)
    const sameDay = new Date(2026, 11, 4, 17, 44, 0).toISOString();
    const yesterday = new Date(2026, 11, 3, 14, 10, 0).toISOString();
    const monday = new Date(2026, 10, 30, 9, 5, 0).toISOString();
    const older = new Date(2026, 10, 15, 11, 0, 0).toISOString();

    assert.equal(mod.formatSidebarTime(sameDay, now), "17:44");
    assert.equal(mod.formatSidebarTime(yesterday, now), "昨天");
    assert.equal(mod.formatSidebarTime(monday, now), "周一");
    assert.equal(mod.formatSidebarTime(older, now), "11-15");
    assert.equal(mod.formatSidebarTime(undefined, now), "—");
  });

  it("computes bounded carousel pagination dot slices without overflowing", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const cards = mod.buildWorkspaceCards({
      workspaces: Array.from({ length: 14 }, (_, i) => `/repos/ws-${i + 1}`),
      sessions: [],
    });
    const startWindow = mod.getCarouselDotWindow(cards, 0, 9);
    assert.equal(startWindow.length, 9);
    assert.equal(startWindow[0].index, 0);
    assert.equal(startWindow[8].index, 8);

    const midWindow = mod.getCarouselDotWindow(cards, 7, 9);
    assert.equal(midWindow.length, 9);
    assert.equal(midWindow[0].index, 3);
    assert.equal(midWindow[8].index, 11);

    const endWindow = mod.getCarouselDotWindow(cards, 13, 9);
    assert.equal(endWindow.length, 9);
    assert.equal(endWindow[0].index, 5);
    assert.equal(endWindow[8].index, 13);

    // Width-bounded dot counts across docked (32px buttons) and compact drawer (36px buttons) widths
    assert.equal(mod.resolveCarouselMaxDots(220, { compact: false }), 5);
    assert.equal(mod.resolveCarouselMaxDots(252, { compact: false }), 6);
    assert.equal(mod.resolveCarouselMaxDots(340, { compact: false }), 9);
    assert.equal(mod.resolveCarouselMaxDots(300, { compact: true }), 7);
    assert.equal(mod.resolveCarouselMaxDots(268, { compact: true }), 6);

    const docked220 = mod.getCarouselDotWindow(cards, 7, mod.resolveCarouselMaxDots(220, { compact: false }));
    assert.equal(docked220.length, 5);
    assert.equal(docked220[0].index, 5);
    assert.equal(docked220[4].index, 9);

    const compact300 = mod.getCarouselDotWindow(cards, 7, mod.resolveCarouselMaxDots(300, { compact: true }));
    assert.equal(compact300.length, 7);
    assert.equal(compact300[0].index, 4);
    assert.equal(compact300[6].index, 10);
  });

  it("reconcileSessionSelection switches out of hidden archived active thread to prior live history thread", async () => {
    const mod = await import("../src/sidebar-model.ts");
    // Flow: visit X -> A -> B; show archives; archive B; hide archives; refresh
    const history = { entries: ["X", "A", "B"], index: 2 };
    const navigableAfterHide = new Set(["X", "A"]);
    const result = mod.reconcileSessionSelection({
      currentSessionId: "B",
      navHistory: history,
      navigableIds: navigableAfterHide,
      visibleFallbackIds: ["C", "A", "X"],
      explicitEmptyWorkbench: false,
    });

    assert.equal(result.selectedSessionId, "A");
    assert.equal(result.shouldSelectSession, true);
    assert.deepEqual(result.navHistory, { entries: ["X", "A"], index: 1 });
    assert.equal(mod.canNavBack(result.navHistory, navigableAfterHide, result.selectedSessionId), true);
    assert.equal(mod.stepNavHistory(result.navHistory, -1, navigableAfterHide, result.selectedSessionId).sessionId, "X");

    // Two-thread variant: visit A -> B; show archives; archive B; hide archives; refresh
    const twoThreadResult = mod.reconcileSessionSelection({
      currentSessionId: "B",
      navHistory: { entries: ["A", "B"], index: 1 },
      navigableIds: new Set(["A"]),
      visibleFallbackIds: ["A"],
      explicitEmptyWorkbench: false,
    });
    assert.equal(twoThreadResult.selectedSessionId, "A");
    assert.equal(twoThreadResult.shouldSelectSession, true);
    assert.deepEqual(twoThreadResult.navHistory, { entries: ["A"], index: 0 });
  });

  it("reconcileSessionSelection keeps explicit empty Workbench unselected across refreshes while initializing uninitialized selection", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const navHistory = { entries: ["D"], index: 0 };
    const navigable = new Set(["D"]);

    // Explicit empty Workbench must NOT auto-reopen Dispatcher D on refresh
    const explicitEmpty = mod.reconcileSessionSelection({
      currentSessionId: undefined,
      navHistory,
      navigableIds: navigable,
      visibleFallbackIds: ["D"],
      explicitEmptyWorkbench: true,
    });
    assert.equal(explicitEmpty.selectedSessionId, undefined);
    assert.equal(explicitEmpty.shouldSelectSession, false);
    assert.equal(explicitEmpty.clearExplicitEmptyWorkbench, false);
    assert.deepEqual(explicitEmpty.navHistory, { entries: ["D"], index: 0 });

    // Uninitialized selection (boot) DOES auto-select the first visible fallback
    const uninitialized = mod.reconcileSessionSelection({
      currentSessionId: undefined,
      navHistory: { entries: [], index: -1 },
      navigableIds: navigable,
      visibleFallbackIds: ["D"],
      explicitEmptyWorkbench: false,
    });
    assert.equal(uninitialized.selectedSessionId, "D");
    assert.equal(uninitialized.shouldSelectSession, true);
    assert.deepEqual(uninitialized.navHistory, { entries: ["D"], index: 0 });
  });

  it("keeps Back enabled to still-live Dispatcher across PTY -> Dispatcher -> empty Workbench -> Terminal fallback", async () => {
    const mod = await import("../src/sidebar-model.ts");
    const navigable = new Set(["P", "D"]);
    let history = mod.createNavHistory("P");
    history = mod.pushNavHistory(history, "D");
    assert.equal(mod.canNavBack(history, navigable, "D"), true);

    // Leaving D for empty Workbench keeps history intact during refresh
    const afterEmptyRefresh = mod.reconcileSessionSelection({
      currentSessionId: undefined,
      navHistory: history,
      navigableIds: navigable,
      visibleFallbackIds: ["D", "P"],
      explicitEmptyWorkbench: true,
    });
    history = afterEmptyRefresh.navHistory;

    // Switching to Terminal falls back to P and aligns history cursor by recording P
    history = mod.pushNavHistory(history, "P");
    assert.deepEqual(history, { entries: ["P", "D", "P"], index: 2 });
    assert.equal(mod.canNavBack(history, navigable, "P"), true);
    const backStep = mod.stepNavHistory(history, -1, navigable, "P");
    assert.equal(backStep.sessionId, "D");
    assert.equal(mod.canNavForward(backStep.state, navigable, "D"), true);
  });

  it("resolveStageModeForSelection switches Terminal to Chat when selecting/creating a Forge thread", async () => {
    const mod = await import("../src/sidebar-model.ts");
    assert.equal(mod.resolveStageModeForSelection("terminal", false), "chat");
    assert.equal(mod.resolveStageModeForSelection("split", false), "split");
    assert.equal(mod.resolveStageModeForSelection("chat", false), "chat");
    assert.equal(mod.resolveStageModeForSelection("chat", true), "terminal");
    assert.equal(mod.resolveStageModeForSelection("terminal", true), "terminal");
  });

  it("preserves and restores Dispatcher unsent drafts across leaving for empty Workbench and reopening Dispatcher", async () => {
    const mod = await import("../src/sidebar-model.ts");

    // 1. Active Dispatcher ("D") holds an unsent text + image draft
    let state = {
      activeSessionId: "D",
      explicitEmptyWorkbench: false,
      stageMode: "chat",
      composer: {
        text: "scrutiny-unsent-draft",
        images: [{ name: "shot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }],
      },
      drafts: mod.createSessionDraftStore(),
    };

    // 2. Leave Dispatcher for empty Workbench -> draft must be saved and composer cleared
    state = mod.transitionToEmptyWorkbench(state);
    assert.equal(state.activeSessionId, undefined);
    assert.equal(state.explicitEmptyWorkbench, true);
    assert.equal(state.stageMode, "chat");
    assert.equal(state.composer.text, "");
    assert.deepEqual(state.composer.images, []);
    assert.equal(state.drafts.textBySession.get("D"), "scrutiny-unsent-draft");

    // 3. Visit another thread "S1", compose a separate draft, return to empty Workbench
    state = mod.transitionSelectSessionWithDraft(state, "S1", false);
    assert.equal(state.activeSessionId, "S1");
    assert.equal(state.explicitEmptyWorkbench, false);
    assert.equal(state.composer.text, "");

    state = {
      ...state,
      composer: { text: "other-thread-draft", images: [] },
    };
    state = mod.transitionToEmptyWorkbench(state);
    assert.equal(state.composer.text, "");

    // 4. Reopen Dispatcher "D" -> exact Dispatcher draft is restored without losing S1's draft
    state = mod.transitionSelectSessionWithDraft(state, "D", false);
    assert.equal(state.activeSessionId, "D");
    assert.equal(state.explicitEmptyWorkbench, false);
    assert.equal(state.composer.text, "scrutiny-unsent-draft");
    assert.equal(state.composer.images.length, 1);
    assert.equal(state.composer.images[0].name, "shot.png");
    assert.equal(state.drafts.textBySession.get("S1"), "other-thread-draft");

    // 5. Clearing the Dispatcher draft after send leaves it blank on next reopen
    const clearedDrafts = mod.clearSessionDraftInStore(state.drafts, "D");
    const afterSendReopen = mod.transitionSelectSessionWithDraft(
      {
        ...state,
        composer: { text: "", images: [] },
        drafts: clearedDrafts,
      },
      "S1",
      false,
    );
    const backToD = mod.transitionSelectSessionWithDraft(afterSendReopen, "D", false);
    assert.equal(backToD.composer.text, "");
    assert.deepEqual(backToD.composer.images, []);
  });

  it("guards delayed fork/create async reselection against newer Back navigation and keeps navHistory synchronized", async () => {
    const mod = await import("../src/sidebar-model.ts");

    // Case A: Post-select refresh race (history P -> A, fork/create selects C, user clicks Back to A while refresh is pending)
    const navigable = new Set(["P", "A", "C"]);
    let history = mod.pushNavHistory(mod.createNavHistory("P"), "A");
    let guard = mod.createSelectionGuardState(1);
    let activeSessionId = "A";

    const startSeq = guard.seq;
    assert.equal(mod.canApplyAsyncSelection(startSeq, guard), true);

    // Fork/create RPC resolves -> selects C and records history
    guard = mod.bumpSelectionSeq(guard);
    history = mod.pushNavHistory(history, "C");
    activeSessionId = "C";
    const postSelectSeq = guard.seq;
    assert.deepEqual(history, { entries: ["P", "A", "C"], index: 2 });

    // While refreshSessions() is still awaiting, user clicks Back -> A
    const backResult = mod.stepNavHistory(history, -1, navigable, activeSessionId);
    assert.equal(backResult.sessionId, "A");
    history = backResult.state;
    guard = mod.bumpSelectionSeq(guard);
    activeSessionId = backResult.sessionId;
    assert.deepEqual(history, { entries: ["P", "A", "C"], index: 1 });

    // Delayed refreshSessions() completes: guard MUST prevent reselecting C
    assert.equal(
      mod.shouldReselectAfterRefresh(postSelectSeq, guard, activeSessionId, "C"),
      false,
    );
    assert.equal(mod.canApplyAsyncSelection(postSelectSeq, guard), false);
    assert.equal(activeSessionId, "A");
    assert.deepEqual(history, { entries: ["P", "A", "C"], index: 1 });
    assert.equal(mod.canNavBack(history, navigable, activeSessionId), true);
    assert.equal(mod.canNavForward(history, navigable, activeSessionId), true);

    // Case B: Pre-select RPC race (user clicks Back to P before fork/create RPC even resolves)
    const rpcStartSeq = guard.seq;
    const secondBack = mod.stepNavHistory(history, -1, navigable, activeSessionId);
    assert.equal(secondBack.sessionId, "P");
    history = secondBack.state;
    guard = mod.bumpSelectionSeq(guard);
    activeSessionId = secondBack.sessionId;

    // Delayed fork/create RPC resolves with D: guard prevents stealing focus from P
    assert.equal(mod.canApplyAsyncSelection(rpcStartSeq, guard), false);
    assert.equal(activeSessionId, "P");
    assert.deepEqual(history, { entries: ["P", "A", "C"], index: 0 });
  });

  it("resolveSessionDefaultWorkspace preserves base/origin workspace for isolated worktrees and skips scratch", async () => {
    const mod = await import("../src/sidebar-model.ts");

    // Worktree Forge thread: snapshot workspace is private worktree checkout, meta.workspace/repoRoot is base workspace
    assert.equal(
      mod.resolveSessionDefaultWorkspace(
        {
          workspace: "/tmp/run-dir/worktrees/f4b99a53b0/scrutiny-isolated",
          originWorkspace: "/tmp/run-dir/worktrees/f4b99a53b0/scrutiny-isolated",
        },
        {
          isolation: "worktree",
          workspace: "/tmp/forge-nsh/workspace",
          repoRoot: "/tmp/forge-nsh/workspace",
        },
      ),
      "/tmp/forge-nsh/workspace",
    );

    // Scratch thread: must not overwrite default workspace
    assert.equal(
      mod.resolveSessionDefaultWorkspace(
        {
          workspace: "/tmp/run-dir/scratch/temp-dir",
          originWorkspace: "/tmp/run-dir/scratch/temp-dir",
        },
        {
          isolation: "scratch",
          workspace: "/tmp/run-dir/scratch/temp-dir",
        },
      ),
      undefined,
    );

    // Plain shared Forge session without thread meta: uses session originWorkspace/workspace
    assert.equal(
      mod.resolveSessionDefaultWorkspace(
        {
          workspace: "/tmp/forge-nsh/workspace",
          originWorkspace: "/tmp/forge-nsh/workspace",
        },
        undefined,
      ),
      "/tmp/forge-nsh/workspace",
    );
  });
});

describe("CenterHeader worktree status and three-mode stage control", () => {
  it("cycles chat, split, and terminal on desktop while preserving compact chat/terminal switching", async () => {
    const mod = await import("../src/header-model.ts");
    assert.equal(mod.nextHeaderStageMode("chat", true), "split");
    assert.equal(mod.nextHeaderStageMode("split", true), "terminal");
    assert.equal(mod.nextHeaderStageMode("terminal", true), "chat");
    assert.equal(mod.nextHeaderStageMode("chat", false), "terminal");
    assert.equal(mod.nextHeaderStageMode("split", false), "chat");
    assert.equal(mod.nextHeaderStageMode("terminal", false), "chat");
  });

  it("labels every desktop stage action accurately in Chinese", async () => {
    const mod = await import("../src/header-model.ts");
    assert.equal(mod.headerStageActionLabel("chat", true), "打开分屏终端（当前：对话视图）");
    assert.equal(mod.headerStageActionLabel("split", true), "切换到终端视图（当前：分屏终端）");
    assert.equal(mod.headerStageActionLabel("terminal", true), "返回对话视图（当前：终端视图）");
    assert.equal(mod.headerStageActionLabel("chat", false), "切换到终端视图");
    assert.equal(mod.headerStageActionLabel("terminal", false), "返回对话视图");
  });

  it("derives the dirty indicator only from live uncommitted worktree status", async () => {
    const mod = await import("../src/header-model.ts");
    assert.equal(mod.hasUncommittedWorktreeChanges({ totalChanged: 0 }), false);
    assert.equal(mod.hasUncommittedWorktreeChanges({ totalChanged: 2 }), true);
    assert.equal(mod.hasUncommittedWorktreeChanges(undefined), false);
  });

  it("reserves a readable thread title and lets the workspace prefix shrink first", async () => {
    const source = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(source, /min-w-\[120px\]/);
    assert.match(source, /max-w-\[180px\] shrink/);
    assert.match(source, /max-w-\[212px\]/);
    assert.match(source, /hasUncommittedWorktreeChanges\(gitStatusData\(\)\)/);
  });

  it("publishes live worktree git status even when baseline diff rejects, while keeping session & checkout guards", async () => {
    const mod = await import("../src/header-model.ts");
    assert.equal(
      mod.isGitRefreshFresh({
        seq: 3,
        currentSeq: 3,
        sessionId: "sess-1",
        currentSessionId: "sess-1",
        checkoutPath: "/tmp/repo-a",
        currentCheckoutPath: "/tmp/repo-a",
      }),
      true,
    );
    assert.equal(
      mod.isGitRefreshFresh({
        seq: 3,
        currentSeq: 4,
        sessionId: "sess-1",
        currentSessionId: "sess-1",
        checkoutPath: "/tmp/repo-a",
        currentCheckoutPath: "/tmp/repo-a",
      }),
      false,
    );
    assert.equal(
      mod.isGitRefreshFresh({
        seq: 3,
        currentSeq: 3,
        sessionId: "sess-1",
        currentSessionId: "sess-2",
        checkoutPath: "/tmp/repo-a",
        currentCheckoutPath: "/tmp/repo-a",
      }),
      false,
    );
    assert.equal(
      mod.isGitRefreshFresh({
        seq: 3,
        currentSeq: 3,
        sessionId: "sess-1",
        currentSessionId: "sess-1",
        checkoutPath: "/tmp/repo-a",
        currentCheckoutPath: "/tmp/repo-b",
      }),
      false,
    );

    const liveDirtyStatus = { isGitRepo: true, totalChanged: 3, branch: "main" };
    const settled = mod.resolveGitRefreshSettlement({
      status: { status: "fulfilled", value: liveDirtyStatus },
      repo: { status: "fulfilled", value: { isGitRepo: true, branches: ["main"] } },
      diff: { status: "rejected", reason: new Error("bad revision baseRef") },
      log: { status: "fulfilled", value: { isGitRepo: true, commits: [] } },
      pr: { status: "fulfilled", value: { hasPr: false } },
      stash: { status: "fulfilled", value: { ok: true, entries: [] } },
      scripts: { status: "fulfilled", value: [] },
      currentStatus: { isGitRepo: true, totalChanged: 0, branch: "main" },
      currentSelectedPaths: ["README.md"],
      mode: "branch",
    });
    assert.deepEqual(settled.gitStatus, liveDirtyStatus);
    assert.equal(mod.hasUncommittedWorktreeChanges(settled.gitStatus), true);
    assert.equal(settled.gitDiff, undefined);
    assert.equal(settled.gitDiffError, "bad revision baseRef");
    assert.deepEqual(settled.selectedStagePaths, ["README.md"]);

    // Switching to branch mode with a successful diff also preserves working-tree stage selection
    const settledBranchOk = mod.resolveGitRefreshSettlement({
      status: { status: "fulfilled", value: liveDirtyStatus },
      repo: { status: "fulfilled", value: { isGitRepo: true, branches: ["main"] } },
      diff: { status: "fulfilled", value: { isGitRepo: true, files: [], totalAdded: 0, totalRemoved: 0 } },
      log: { status: "fulfilled", value: { isGitRepo: true, commits: [] } },
      pr: { status: "fulfilled", value: { hasPr: false } },
      stash: { status: "fulfilled", value: { ok: true, entries: [] } },
      scripts: { status: "fulfilled", value: [] },
      currentStatus: liveDirtyStatus,
      currentSelectedPaths: ["README.md"],
      mode: "branch",
    });
    assert.deepEqual(settledBranchOk.gitDiff, { isGitRepo: true, files: [], totalAdded: 0, totalRemoved: 0 });
    assert.equal(settledBranchOk.gitDiffError, undefined);
    assert.deepEqual(settledBranchOk.selectedStagePaths, ["README.md"]);

    // Commit scope blocks committing while diff/stage state is unavailable and preserves explicit subset scope
    assert.deepEqual(
      mod.resolveGitCommitScope({
        selectedStagePaths: ["README.md"],
        gitDiffAvailable: false,
        gitDiffError: "bad revision baseRef",
      }),
      {
        ok: false,
        reason: "无法提交：Diff 对比失败（bad revision baseRef），请先刷新或切回工作区",
      },
    );
    assert.deepEqual(
      mod.resolveGitCommitScope({
        selectedStagePaths: ["README.md"],
        gitDiffAvailable: true,
      }),
      {
        ok: true,
        stageAll: false,
        paths: ["README.md"],
      },
    );
    assert.deepEqual(
      mod.resolveGitCommitScope({
        selectedStagePaths: [],
        gitDiffAvailable: true,
      }),
      {
        ok: true,
        stageAll: true,
      },
    );

    const cleanAfterCleanup = { isGitRepo: true, totalChanged: 0, branch: "main" };
    const settledClean = mod.resolveGitRefreshSettlement({
      status: { status: "fulfilled", value: cleanAfterCleanup },
      repo: { status: "rejected", reason: new Error("repo-info failed") },
      diff: { status: "rejected", reason: new Error("bad revision baseRef") },
      log: { status: "rejected", reason: new Error("log failed") },
      pr: { status: "fulfilled", value: { hasPr: false } },
      stash: { status: "fulfilled", value: { ok: true, entries: [] } },
      scripts: { status: "fulfilled", value: [] },
      currentStatus: liveDirtyStatus,
      currentSelectedPaths: ["a.ts"],
      mode: "working",
    });
    assert.deepEqual(settledClean.gitStatus, cleanAfterCleanup);
    assert.equal(mod.hasUncommittedWorktreeChanges(settledClean.gitStatus), false);
    assert.equal(settledClean.gitRepo, undefined);
    assert.deepEqual(settledClean.gitCommits, []);
    assert.equal(settledClean.gitDiff, undefined);
    assert.deepEqual(settledClean.selectedStagePaths, ["a.ts"]);
  });

  it("preserves newer explicit stageMode selections when an earlier PTY spawn completes", async () => {
    const mod = await import("../src/header-model.ts");
    // Rapid desktop click: chat -> split (starts async spawn) -> terminal (while ptyBusy)
    assert.equal(
      mod.resolveAdoptedStageMode({
        requestedOpenMode: "split",
        currentStageMode: "terminal",
        startStageMode: "split",
        currentStageSeq: 2,
        startStageSeq: 1,
      }),
      undefined,
    );
    // Rapid 3-click cycle: chat -> split -> terminal -> chat
    assert.equal(
      mod.resolveAdoptedStageMode({
        requestedOpenMode: "split",
        currentStageMode: "chat",
        startStageMode: "split",
        currentStageSeq: 3,
        startStageSeq: 1,
      }),
      undefined,
    );
    // Uninterrupted chat -> split click
    assert.equal(
      mod.resolveAdoptedStageMode({
        requestedOpenMode: "split",
        currentStageMode: "split",
        startStageMode: "split",
        currentStageSeq: 1,
        startStageSeq: 1,
      }),
      "split",
    );
    // Uninterrupted background spawn from chat (e.g. AgentsTab "+ Shell")
    assert.equal(
      mod.resolveAdoptedStageMode({
        requestedOpenMode: "split",
        currentStageMode: "chat",
        startStageMode: "chat",
        currentStageSeq: 0,
        startStageSeq: 0,
      }),
      "split",
    );
    // Return to chat then back to same mode while spawn was in flight still keeps seq guard
    assert.equal(
      mod.resolveAdoptedStageMode({
        requestedOpenMode: "split",
        currentStageMode: "chat",
        startStageMode: "chat",
        currentStageSeq: 2,
        startStageSeq: 0,
      }),
      undefined,
    );
  });
});
describe("CenterHeader & Composer M2 minimal redesign", () => {
  it("renders all 7 Reicon monochrome icons across Sidebar, CenterHeader, and Composer", async () => {
    const sidebarSrc = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    const headerSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    const composerSrc = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    const combined = `${sidebarSrc}\n${headerSrc}\n${composerSrc}`;

    for (const icon of ["paperclip", "arrow-up", "chevron-left", "panel-left", "kanban", "sliders", "diff"]) {
      assert.match(
        combined,
        new RegExp(`name="${icon}"`),
        `Expected icon "${icon}" to be rendered in Sidebar/CenterHeader/Composer`,
      );
    }
  });

  it("CenterHeader uses 44px height, breadcrumb layout, and monochrome icon-only actions with Chinese labels", async () => {
    const headerSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(headerSrc, /minHeight:\s*44/);
    assert.match(headerSrc, /name="git-branch"/);
    assert.match(headerSrc, /name="diff"/);
    assert.match(headerSrc, /name="terminal"/);
    assert.match(headerSrc, /name="folder"/);
    assert.match(headerSrc, /name="panel-right"/);
    assert.match(headerSrc, /name="more"/);
    assert.match(headerSrc, /hasDirtyChanges\(\)/);
    assert.match(headerSrc, /accessibilityLabel="工作台菜单"/);
    assert.match(headerSrc, /accessibilityLabel="查看工作区文件"/);
  });

  it("Composer uses centered 780px box, paperclip + single compact config popover, and circular arrow-up/stop controls", async () => {
    const composerSrc = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(composerSrc, /max-w-\[780px\]/);
    assert.match(composerSrc, /name="paperclip"/);
    assert.match(composerSrc, /name="sliders"/);
    assert.match(composerSrc, /name="arrow-up"/);
    assert.match(composerSrc, /name="stop"/);
    assert.match(composerSrc, /ComposerConfigTrigger/);
    assert.match(composerSrc, /accessibilityLabel="运行配置面板"/);
    assert.match(composerSrc, /后台发送并新建 \(⌘↵\)/);
    assert.match(composerSrc, /推理强度/);
    assert.match(composerSrc, /执行权限/);
    assert.match(composerSrc, /运行模式/);
    assert.match(composerSrc, /运行中发送/);
    assert.match(composerSrc, /上下文/);
  });
});

describe("Transcript layout, timestamps, turn duration dividers, and Inspector drawer (M2)", () => {
  it("formats turn durations cleanly without 60s rounding overflow", async () => {
    const mod = await import("../src/transcript.ts");
    assert.equal(mod.formatDuration(593_000), "9m 53s");
    assert.equal(mod.formatDuration(119_800), "2m 0s");
    assert.equal(mod.formatDuration(45_000), "45s");
    assert.equal(mod.formatDuration(500), "500ms");
  });

  it("propagates timestamps, retry input, and turn_divider items across completed and running turns", async () => {
    const mod = await import("../src/transcript.ts");
    const t1Start = "2026-12-04T09:25:07.000Z";
    const t1Gen = "2026-12-04T09:35:00.000Z";
    const t1End = "2026-12-04T09:35:00.000Z";
    const t2Start = "2026-12-04T09:36:10.000Z";

    const snapshot = {
      version: 1,
      id: "sess-1",
      title: "Multi-turn",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: t1Start,
      updatedAt: t2Start,
      status: "running",
      messages: [
        { role: "user", content: "First prompt" },
        { role: "assistant", content: "First reply", generationId: "g1" },
        { role: "user", content: "Second prompt" },
        { role: "assistant", content: "Partial second reply", generationId: "g2" },
      ],
      events: [
        { type: "run_started", sessionId: "sess-1", timestamp: t1Start, messageIndex: 0, model: "test-model", permission: "workspace" },
        { type: "generation_finished", sessionId: "sess-1", timestamp: t1Gen, generationId: "g1", status: "completed" },
        { type: "run_finished", sessionId: "sess-1", timestamp: t1End, status: "completed", turns: 1, toolCalls: 0 },
        { type: "run_started", sessionId: "sess-1", timestamp: t2Start, messageIndex: 2, model: "test-model", permission: "workspace" },
      ],
    };

    const items = mod.buildTranscriptItems(snapshot);
    assert.equal(items.length, 5);
    assert.equal(items[0].kind, "user");
    assert.equal(items[0].timestamp, t1Start);

    assert.equal(items[1].kind, "assistant");
    assert.equal(items[1].timestamp, t1Gen);
    assert.deepEqual(items[1].retryInput, { prompt: "First prompt", images: [] });

    assert.equal(items[2].kind, "turn_divider");
    assert.equal(items[2].durationMs, 593_000);

    assert.equal(items[3].kind, "user");
    assert.equal(items[3].timestamp, t2Start);

    // Second turn is still running with no run_finished yet -> no premature turn_divider
    assert.equal(items[4].kind, "assistant");
    assert.deepEqual(items[4].retryInput, { prompt: "Second prompt", images: [] });
  });

  it("keeps steering and synthetic reconciliation rows inside their Core execution turn", async () => {
    const mod = await import("../src/transcript.ts");
    const t0 = "2026-12-04T11:00:00.000Z";
    const t2 = "2026-12-04T11:02:00.000Z";
    const t3 = "2026-12-04T11:03:00.000Z";
    const snapshot = {
      version: 1,
      id: "sess-steering",
      title: "Steering",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: t0,
      updatedAt: t3,
      status: "completed",
      messages: [
        { role: "user", content: "Original request" },
        { role: "assistant", content: "Draft reply", generationId: "draft" },
        { role: "user", content: "Steer toward a narrower answer" },
        { role: "user", content: "Synthetic child reconciliation", origin: "agent_reconciliation" },
        { role: "assistant", content: "Final reply", generationId: "final" },
        { role: "user", content: "Next execution" },
        { role: "assistant", content: "Next reply", generationId: "next" },
      ],
      events: [
        { type: "run_started", sessionId: "sess-steering", timestamp: t0, messageIndex: 0 },
        { type: "run_finished", sessionId: "sess-steering", timestamp: t2, status: "completed" },
        { type: "run_started", sessionId: "sess-steering", timestamp: t2, messageIndex: 5 },
        { type: "run_finished", sessionId: "sess-steering", timestamp: t3, status: "completed" },
      ],
    };

    const items = mod.buildTranscriptItems(snapshot);
    assert.deepEqual(items.map((item) => item.kind), [
      "user",
      "assistant",
      "user",
      "user",
      "assistant",
      "turn_divider",
      "user",
      "assistant",
      "turn_divider",
    ]);
    assert.equal(items.filter((item) => item.kind === "turn_divider").length, 2);
    assert.equal(items[4].text, "Final reply");
    assert.equal(items[4].retryInput.prompt, "Original request");
    assert.notEqual(items[4].retryInput.prompt, "Synthetic child reconciliation");
    assert.equal(items[5].durationMs, 120_000);
    assert.equal(items[7].retryInput.prompt, "Next execution");
  });

  it("reconstructs only the clicked execution input with all images and rejects unreplayable inputs", async () => {
    const mod = await import("../src/transcript.ts");
    const png = { name: "pixel.png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
    const jpeg = { name: "photo.jpg", dataUrl: "data:image/jpeg;base64,/9j/" };
    const base = {
      version: 1,
      id: "sess-retry",
      title: "Retry",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: "2026-12-04T12:00:00.000Z",
      updatedAt: "2026-12-04T12:03:00.000Z",
      status: "completed",
    };
    const mixedAndImageOnly = {
      ...base,
      messages: [
        { role: "user", content: "Compare these", images: [png, jpeg] },
        { role: "assistant", content: "Mixed reply" },
        { role: "user", content: "", images: [png] },
        { role: "assistant", content: "Image-only reply" },
      ],
      events: [
        { type: "run_started", sessionId: "sess-retry", timestamp: "2026-12-04T12:00:00.000Z", messageIndex: 0 },
        { type: "run_finished", sessionId: "sess-retry", timestamp: "2026-12-04T12:01:00.000Z", status: "completed" },
        { type: "run_started", sessionId: "sess-retry", timestamp: "2026-12-04T12:02:00.000Z", messageIndex: 2 },
        { type: "run_finished", sessionId: "sess-retry", timestamp: "2026-12-04T12:03:00.000Z", status: "completed" },
      ],
    };

    const items = mod.buildTranscriptItems(mixedAndImageOnly);
    const replies = items.filter((item) => item.kind === "assistant");
    assert.deepEqual(replies[0].retryInput, { prompt: "Compare these", images: [png, jpeg] });
    assert.deepEqual(replies[1].retryInput, { prompt: "", images: [png] });
    assert.deepEqual(mod.findLatestReplayableTurnInput(mixedAndImageOnly), { prompt: "", images: [png] });

    const invalidLatest = {
      ...mixedAndImageOnly,
      messages: [
        ...mixedAndImageOnly.messages,
        { role: "user", content: "Earlier text must not be reused", images: [{ name: "missing-data.png" }] },
        { role: "assistant", content: "Cannot faithfully replay" },
      ],
      events: [
        ...mixedAndImageOnly.events,
        { type: "run_started", sessionId: "sess-retry", timestamp: "2026-12-04T12:04:00.000Z", messageIndex: 4 },
        { type: "run_finished", sessionId: "sess-retry", timestamp: "2026-12-04T12:05:00.000Z", status: "completed" },
      ],
    };
    const invalidItems = mod.buildTranscriptItems(invalidLatest);
    const invalidReply = invalidItems.findLast((item) => item.kind === "assistant");
    assert.equal(invalidReply.retryInput, undefined);
    assert.equal(mod.findLatestReplayableTurnInput(invalidLatest), undefined);
  });

  it("falls back to tool duration sum for turn_divider when run_finished is absent and preserves offset IDs", async () => {
    const mod = await import("../src/transcript.ts");
    const snapshot = {
      version: 1,
      id: "sess-2",
      title: "Tool fallback",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: "2026-12-04T10:00:00.000Z",
      updatedAt: "2026-12-04T10:00:05.000Z",
      status: "completed",
      transcript: {
        messageOffset: 4,
        eventOffset: 0,
        messageEnd: 7,
        eventEnd: 2,
        totalMessages: 7,
        firstTurn: 3,
        hasMore: true,
      },
      messages: [
        { role: "user", content: "Run check" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call-1", type: "function", function: { name: "run_command", arguments: '{"command":"ls"}' } }],
        },
        { role: "tool", tool_call_id: "call-1", content: '{"stdout":"ok","exit_code":0,"duration_ms":2400}' },
        { role: "assistant", content: "All good." },
      ],
      events: [],
    };

    const items = mod.buildTranscriptItems(snapshot);
    assert.equal(items[0].id, "sess-2:user-4");
    assert.equal(items[1].id, "sess-2:tools-5");
    assert.equal(items[2].id, "sess-2:assistant-7");
    assert.equal(items[3].kind, "turn_divider");
    assert.equal(items[3].id, "sess-2:turn-divider-4");
    assert.equal(items[3].durationMs, 2400);
  });

  it("enforces Inspector collapsed default, >= 400px default width, >= 360px clamp/upgrade, right-edge handle, and named tabs", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    assert.match(storeSrc, /export const inspectorOpen = signal\(false\);/);
    assert.match(storeSrc, /export const reviewWidth = signal\(400\);/);
    assert.match(storeSrc, /parsed\.reviewWidth < 360[\s\S]{0,80}\?\s*400/);
    assert.match(storeSrc, /setReviewWidth[\s\S]{0,120}Math\.max\(360,/);

    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    assert.match(appSrc, /visible=\{inspectorOpen\(\)\}[\s\S]{0,120}minSize=\{360\}/);
    assert.match(appSrc, /!inspectorOpen\(\)[\s\S]{0,240}accessibilityLabel="展开审阅抽屉"/);

    const inspectorSrc = await readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8");
    assert.match(inspectorSrc, /<Tab[\s\S]{0,160}accessibilityLabel=\{tabCountLabel\(tab\.id\)\}/);
    assert.match(inspectorSrc, /minHeight:\s*44/);

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /id:\s*`trace:\$\{traceBuffer\[0\]!\.id\}`/);
    assert.match(transcriptSrc, /pointer-events-none absolute inset-x-0 bottom-3 items-center[\s\S]{0,400}rounded-full[\s\S]{0,400}name="arrow-down"/);
  });

  it("VAL-THEME-005: unmounts Inspector and Sidebar contents when collapsed so zero stray inline SVGs or tabs remain in DOM/a11y", async () => {
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    assert.match(appSrc, /visible=\{inspectorOpen\(\)\}[\s\S]{0,200}<If when=\{inspectorOpen\(\)\}>[\s\S]{0,80}<Inspector \/>/);
    assert.match(appSrc, /visible=\{!sidebarCollapsed\(\)\}[\s\S]{0,200}<If when=\{!sidebarCollapsed\(\)\}>[\s\S]{0,80}<Sidebar \/>/);
    assert.match(appSrc, /activeSessionId\(\);[\s\S]{0,200}queueMicrotask\(\(\) => \{[\s\S]{0,80}resetFilesForSession\(\)/);

    const inspectorSrc = await readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8");
    assert.match(inspectorSrc, /return \(\s*<If when=\{inspectorOpen\(\)\}>/);
    assert.doesNotMatch(inspectorSrc, /resetFilesForSession/);
  });
});

describe("session-pagination: concurrency guard, refresh cursor, metadata merge, and scroll anchor (S2)", () => {
  it("snapshotVersion-concurrency-guard: enforces per-session monotonic snapshotVersion across overlapping loadEarlierSessionPage and refreshSession", async () => {
    const mod = await import("../src/session-pagination.ts");
    let sync = mod.createSessionPageSyncState();

    // Refresh starts for s1 (v1), then loadEarlierSessionPage starts for s1 (v2)
    const refreshReq = mod.beginSessionRequest(sync, "s1");
    sync = refreshReq.state;
    assert.equal(refreshReq.snapshotVersion, 1);

    const earlierReq = mod.beginSessionRequest(sync, "s1");
    sync = earlierReq.state;
    assert.equal(earlierReq.snapshotVersion, 2);

    // Independent session s2 keeps its own monotonic counter
    const s2Req = mod.beginSessionRequest(sync, "s2");
    sync = s2Req.state;
    assert.equal(s2Req.snapshotVersion, 1);

    // Newer v2 commits, stale v1 refresh is rejected; s2 v1 remains valid
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", earlierReq.snapshotVersion), true);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", refreshReq.snapshotVersion), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s2", s2Req.snapshotVersion), true);

    // Reverse race: loadEarlier starts (v3), newer refresh starts (v4) -> stale v3 is rejected
    const staleEarlier = mod.beginSessionRequest(sync, "s1");
    sync = staleEarlier.state;
    const newerRefresh = mod.beginSessionRequest(sync, "s1");
    sync = newerRefresh.state;
    assert.equal(staleEarlier.snapshotVersion, 3);
    assert.equal(newerRefresh.snapshotVersion, 4);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", staleEarlier.snapshotVersion), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", newerRefresh.snapshotVersion), true);

    // Invalid inputs are rejected safely
    assert.equal(mod.shouldCommitSessionResponse(sync, "", 1), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", 0), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", -1), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", Number.NaN), false);
  });

  it("buildRefreshPageRequest preserves { from: 0 } when messageOffset === 0 and handles positive/missing offsets", async () => {
    const mod = await import("../src/session-pagination.ts");
    assert.equal(mod.buildRefreshPageRequest(undefined), undefined);
    assert.deepEqual(mod.buildRefreshPageRequest({ messageOffset: 0 }), { from: 0 });
    assert.deepEqual(mod.buildRefreshPageRequest({ messageOffset: 16 }), { from: 16 });
    assert.equal(mod.buildRefreshPageRequest({ messageOffset: -1 }), undefined);
    assert.equal(mod.buildRefreshPageRequest({ messageOffset: Number.NaN }), undefined);
  });

  it("mergeSessionMetadata preserves messages, events, changes, and transcript pagination metadata on rename/archive", async () => {
    const mod = await import("../src/session-pagination.ts");
    const existing = {
      id: "s1",
      title: "原标题",
      workspace: "/tmp/ws",
      model: "gpt-5.4",
      createdAt: "2026-12-04T08:00:00.000Z",
      updatedAt: "2026-12-04T09:00:00.000Z",
      status: "completed",
      archived: false,
      messages: [
        { role: "user", content: "Turn 4" },
        { role: "assistant", content: "Reply 4" },
      ],
      events: [{ type: "run_started", sessionId: "s1", timestamp: "2026-12-04T08:00:00.000Z" }],
      changes: [{ path: "a.ts", kind: "modified" }],
      transcript: {
        messageOffset: 6,
        eventOffset: 3,
        messageEnd: 10,
        eventEnd: 8,
        totalMessages: 10,
        firstTurn: 4,
        hasMore: true,
      },
    };
    const renamedFromServer = {
      id: "s1",
      title: "新标题",
      workspace: "/tmp/ws",
      model: "gpt-5.4",
      createdAt: "2026-12-04T08:00:00.000Z",
      updatedAt: "2026-12-04T09:05:00.000Z",
      status: "completed",
      archived: true,
      // Server rename/archive returns full raw arrays without transcript metadata
      messages: [
        { role: "user", content: "Turn 1" },
        { role: "assistant", content: "Reply 1" },
        { role: "user", content: "Turn 4" },
        { role: "assistant", content: "Reply 4" },
      ],
      events: [],
    };

    assert.equal(mod.mergeSessionMetadata(undefined, renamedFromServer), undefined);

    const merged = mod.mergeSessionMetadata(existing, renamedFromServer);
    assert.ok(merged);
    assert.equal(merged.title, "新标题");
    assert.equal(merged.archived, true);
    assert.equal(merged.updatedAt, "2026-12-04T09:05:00.000Z");
    assert.deepEqual(merged.messages, existing.messages);
    assert.deepEqual(merged.events, existing.events);
    assert.deepEqual(merged.changes, existing.changes);
    assert.deepEqual(merged.transcript, existing.transcript);
  });

  it("mergeEarlierSessionPage prepends earlier messages/events/changes and updates pagination cursor", async () => {
    const mod = await import("../src/session-pagination.ts");
    const latest = {
      id: "s1",
      title: "Long",
      workspace: "/tmp/ws",
      model: "gpt-5.4",
      createdAt: "2026-12-04T08:00:00.000Z",
      updatedAt: "2026-12-04T09:00:00.000Z",
      status: "completed",
      messages: [{ role: "user", content: "Turn 5" }],
      events: [{ type: "run_started", sessionId: "s1", timestamp: "2026-12-04T08:50:00.000Z" }],
      changes: [{ path: "b.ts", kind: "modified" }],
      transcript: {
        messageOffset: 8,
        eventOffset: 4,
        messageEnd: 10,
        eventEnd: 6,
        totalMessages: 10,
        firstTurn: 5,
        hasMore: true,
      },
    };
    const earlier = {
      snapshot: {
        ...latest,
        messages: [{ role: "user", content: "Turn 4" }],
        events: [{ type: "run_started", sessionId: "s1", timestamp: "2026-12-04T08:40:00.000Z" }],
        changes: [{ path: "a.ts", kind: "created" }],
      },
      page: {
        messageOffset: 6,
        eventOffset: 2,
        messageEnd: 8,
        eventEnd: 4,
        totalMessages: 10,
        firstTurn: 4,
        hasMore: true,
        usageBefore: { totalTokens: 1200 },
      },
    };

    const merged = mod.mergeEarlierSessionPage(latest, earlier);
    assert.equal(merged.messages.length, 2);
    assert.equal(merged.messages[0].content, "Turn 4");
    assert.equal(merged.messages[1].content, "Turn 5");
    assert.equal(merged.events.length, 2);
    assert.equal(merged.changes.length, 2);
    assert.deepEqual(merged.transcript, {
      messageOffset: 6,
      eventOffset: 2,
      messageEnd: 10,
      eventEnd: 6,
      totalMessages: 10,
      firstTurn: 4,
      hasMore: true,
      usageBefore: { totalTokens: 1200 },
    });
  });

  it("computePrependScrollTarget restores anchor offset to eliminate +361px prepend jump", async () => {
    const mod = await import("../src/session-pagination.ts");
    assert.equal(
      mod.computePrependScrollTarget({
        prevOffsetY: 0,
        prevContentHeight: 600,
        nextContentHeight: 961,
      }),
      361,
    );
    assert.equal(
      mod.computePrependScrollTarget({
        prevOffsetY: 48,
        prevContentHeight: 600,
        nextContentHeight: 961,
      }),
      409,
    );
    assert.equal(
      mod.computePrependScrollTarget({
        prevOffsetY: 120,
        prevContentHeight: 961,
        nextContentHeight: 800,
      }),
      120,
    );
    assert.equal(
      mod.computePrependScrollTarget({
        prevOffsetY: -10,
        prevContentHeight: Number.NaN,
        nextContentHeight: 500,
      }),
      500,
    );
  });

  it("keeps src/session-pagination.ts free of nsh imports and wires store.ts & Transcript.tsx", async () => {
    const paginationSrc = await readFile(join(REPO_ROOT, "src/session-pagination.ts"), "utf8");
    assert.equal(/\bfrom\s+["']nsh/.test(paginationSrc), false);

    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    assert.match(storeSrc, /from\s+["']\.\/session-pagination["']/);
    assert.match(storeSrc, /beginSessionRequest/);
    assert.match(storeSrc, /shouldCommitSessionResponse/);
    assert.match(storeSrc, /buildRefreshPageRequest/);
    assert.match(storeSrc, /mergeSessionMetadata/);
    assert.match(storeSrc, /mergeEarlierSessionPage/);

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /from\s+["']\.\.\/session-pagination["']/);
    assert.match(transcriptSrc, /computePrependScrollPlan/);
    assert.match(transcriptSrc, /scrollRef\?\.scrollTo\(\s*\{\s*y:\s*targetY,\s*animated:\s*false\s*\}\s*\)/);
  });

  it("VAL-PAGINATION-002: reconciles tail from newly accepted cursor when prepend supersedes an in-flight refresh", async () => {
    const mod = await import("../src/session-pagination.ts");
    let sync = mod.createSessionPageSyncState();

    // 1. Run-completion refresh starts at v1
    const refreshReq = mod.beginSessionRequest(sync, "s1", "refresh");
    sync = refreshReq.state;

    // 2. Before refresh resolves, prepend starts at v2 (superseding v1)
    const earlierReq = mod.beginSessionRequest(sync, "s1", "earlier");
    sync = earlierReq.state;

    // 3. Stale v1 refresh is rejected in either response order
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", refreshReq.snapshotVersion), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", earlierReq.snapshotVersion), true);

    const cachedLatest = {
      id: "s1",
      title: "Chat",
      workspace: "/tmp/ws",
      model: "gpt-5.4",
      createdAt: "2026-12-04T08:00:00.000Z",
      updatedAt: "2026-12-04T09:00:00.000Z",
      status: "running",
      messages: [{ role: "user", content: "Turn 2" }],
      events: [],
      transcript: {
        messageOffset: 4,
        eventOffset: 2,
        messageEnd: 5,
        eventEnd: 4,
        totalMessages: 5,
        firstTurn: 2,
        hasMore: true,
      },
    };
    const earlierPage = {
      snapshot: {
        ...cachedLatest,
        messages: [{ role: "user", content: "Turn 1" }, { role: "assistant", content: "Reply 1" }],
      },
      page: {
        messageOffset: 2,
        eventOffset: 0,
        messageEnd: 4,
        eventEnd: 2,
        totalMessages: 6,
        firstTurn: 1,
        hasMore: true,
      },
    };
    const merged = mod.mergeEarlierSessionPage(cachedLatest, earlierPage);
    const reconcile = mod.consumeTailReconcileAfterPrepend(sync, "s1", merged);
    sync = reconcile.state;
    assert.equal(reconcile.shouldReconcile, true);
    // Follow-up refresh request uses newly accepted cursor (from: 2)
    assert.deepEqual(mod.buildRefreshPageRequest(merged.transcript), { from: 2 });

    // 4. Subsequent prepend after a completed refresh with matching totalMessages does not trigger unnecessary reconcile
    const cleanRefresh = mod.beginSessionRequest(sync, "s1", "refresh");
    sync = cleanRefresh.state;
    sync = mod.completeSessionRequest(sync, "s1", cleanRefresh.snapshotVersion);
    const cleanEarlier = mod.beginSessionRequest(sync, "s1", "earlier");
    sync = cleanEarlier.state;
    const syncedSnapshot = {
      ...merged,
      transcript: {
        ...merged.transcript,
        messageOffset: 0,
        messageEnd: 6,
        totalMessages: 6,
        hasMore: false,
      },
    };
    const noReconcile = mod.consumeTailReconcileAfterPrepend(sync, "s1", syncedSnapshot);
    assert.equal(noReconcile.shouldReconcile, false);
  });

  it("VAL-PAGINATION-003: retries transient from:0 failures with the same cursor and preserves loaded history on persistent failure", async () => {
    const mod = await import("../src/session-pagination.ts");

    assert.equal(mod.isInvalidPageCursorError(new Error("HTTP 502")), false);
    assert.equal(mod.isInvalidPageCursorError(new TypeError("Failed to fetch")), false);
    assert.equal(
      mod.isInvalidPageCursorError({ code: "busy", message: "Session is locked" }),
      false,
    );
    assert.equal(
      mod.isInvalidPageCursorError({
        code: "invalid_input",
        message: "The session page cursor is not an existing execution-turn boundary.",
      }),
      true,
    );

    // Transient failure at from:0 retries with { from: 0 } and succeeds without falling back to tail
    const seenRequests = [];
    let attempt = 0;
    const retriedResult = await mod.fetchSessionPageWithPolicy(
      async (req) => {
        seenRequests.push(req);
        attempt += 1;
        if (attempt === 1) throw new Error("HTTP 503");
        return {
          snapshot: {
            id: "s1",
            title: "Full",
            workspace: "/tmp/ws",
            model: "gpt-5.4",
            createdAt: "2026-12-04T08:00:00.000Z",
            updatedAt: "2026-12-04T09:00:00.000Z",
            status: "completed",
            messages: [{ role: "user", content: "First" }, { role: "assistant", content: "Reply" }],
            events: [],
          },
          page: {
            messageOffset: 0,
            eventOffset: 0,
            messageEnd: 2,
            eventEnd: 2,
            totalMessages: 2,
            firstTurn: 1,
            hasMore: false,
          },
        };
      },
      { from: 0 },
    );
    assert.deepEqual(seenRequests, [{ from: 0 }, { from: 0 }]);
    assert.equal(retriedResult.page.messageOffset, 0);

    // Persistent failure at from:0 throws (preserving caller's loaded page) and never requests unqualified tail
    const persistentRequests = [];
    await assert.rejects(
      () =>
        mod.fetchSessionPageWithPolicy(
          async (req) => {
            persistentRequests.push(req);
            throw new Error("network timeout");
          },
          { from: 0 },
        ),
      /network timeout/,
    );
    assert.deepEqual(persistentRequests, [{ from: 0 }, { from: 0 }]);

    // Proven invalid cursor at positive offset falls back to tail
    const invalidCursorRequests = [];
    await mod.fetchSessionPageWithPolicy(
      async (req) => {
        invalidCursorRequests.push(req);
        if (req?.from === 8) {
          throw Object.assign(
            new Error("The session page cursor is not an existing execution-turn boundary."),
            { code: "invalid_input" },
          );
        }
        return {
          snapshot: {
            id: "s1",
            title: "Tail",
            workspace: "/tmp/ws",
            model: "gpt-5.4",
            createdAt: "2026-12-04T08:00:00.000Z",
            updatedAt: "2026-12-04T09:00:00.000Z",
            status: "completed",
            messages: [],
            events: [],
          },
          page: {
            messageOffset: 0,
            eventOffset: 0,
            messageEnd: 0,
            eventEnd: 0,
            totalMessages: 0,
            firstTurn: 1,
            hasMore: false,
          },
        };
      },
      { from: 8 },
    );
    assert.deepEqual(invalidCursorRequests, [{ from: 8 }, undefined]);
  });

  it("VAL-PAGINATION-004: invalidates older page responses on metadata mutations and merges newer title/archive state", async () => {
    const mod = await import("../src/session-pagination.ts");
    let sync = mod.createSessionPageSyncState();

    // Refresh starts before rename/archive
    const staleRefresh = mod.beginSessionRequest(sync, "s1", "refresh");
    sync = staleRefresh.state;

    // Rename & archive commit metadata mutations
    const renameMut = mod.recordSessionMetadataMutation(sync, "s1", {
      title: "重命名后标题",
      updatedAt: "2026-12-04T10:00:00.000Z",
    });
    sync = renameMut.state;
    assert.equal(renameMut.shouldReconcileTail, true);

    const archiveMut = mod.recordSessionMetadataMutation(sync, "s1", {
      archived: true,
      updatedAt: "2026-12-04T10:01:00.000Z",
    });
    sync = archiveMut.state;

    // Stale page captured before rename/archive is rejected by version gate
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", staleRefresh.snapshotVersion), false);

    // Even if merged via metadata guard, newer title/archive wins while incoming messages are preserved
    const incomingOlderMeta = {
      id: "s1",
      title: "旧标题",
      workspace: "/tmp/ws",
      model: "gpt-5.4",
      createdAt: "2026-12-04T08:00:00.000Z",
      updatedAt: "2026-12-04T09:00:00.000Z",
      status: "completed",
      archived: false,
      messages: [{ role: "user", content: "Loaded message" }],
      events: [],
      transcript: {
        messageOffset: 2,
        eventOffset: 1,
        messageEnd: 4,
        eventEnd: 2,
        totalMessages: 4,
        firstTurn: 2,
        hasMore: true,
      },
    };
    const reconciled = mod.reconcileCommittedPageMetadata(
      incomingOlderMeta,
      sync,
      "s1",
      staleRefresh.snapshotVersion,
    );
    assert.equal(reconciled.title, "重命名后标题");
    assert.equal(reconciled.archived, true);
    assert.deepEqual(reconciled.messages, incomingOlderMeta.messages);
    assert.deepEqual(reconciled.transcript, incomingOlderMeta.transcript);
  });

  it("VAL-PAGINATION-004: compactSession acquires ticket after durable write, prefers newer post-compact read, and retains valid paged state on read failure", async () => {
    const mod = await import("../src/session-pagination.ts");
    let sync = mod.createSessionPageSyncState();

    // Pre-compact refresh starts while compaction is awaiting Core write
    const preCompactRefresh = mod.beginSessionRequest(sync, "s1", "refresh");
    sync = preCompactRefresh.state;

    // Durable compaction write completes -> ticket acquired AFTER write invalidates pre-compact refresh
    const postCompactTicket = mod.beginSessionRequest(sync, "s1", "refresh");
    sync = postCompactTicket.state;
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", preCompactRefresh.snapshotVersion), false);
    assert.equal(mod.shouldCommitSessionResponse(sync, "s1", postCompactTicket.snapshotVersion), true);

    // Check store.ts calls compactSession RPC before beginSessionRequest and does not fall back to unpaged snapshot
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    const compactMatch = storeSrc.match(/export async function compactSession[\s\S]*?\n\}/);
    assert.ok(compactMatch, "compactSession function should exist in src/store.ts");
    const compactBody = compactMatch[0];
    const rpcIdx = compactBody.indexOf('client.rpc<SessionSnapshot>("compactSession"');
    const ticketIdx = compactBody.indexOf("beginSessionRequest(");
    assert.ok(rpcIdx >= 0 && ticketIdx > rpcIdx, "compactSession must acquire page ticket after compact RPC");
    assert.equal(/\.catch\(\(\)\s*=>\s*snapshot\)/.test(compactBody), false);
    assert.match(compactBody, /reconcileCommittedPageMetadata|putSnapshot\(paged\)/);
  });

  it("VAL-PAGINATION-001: keys pendingScrollAnchor by sessionId + requestId so A/B prepends never clear each other", async () => {
    const mod = await import("../src/session-pagination.ts");
    let reg = mod.createPrependAnchorRegistry();

    const anchorA = mod.registerPendingPrependAnchor(reg, {
      sessionId: "A",
      prevMessageOffset: 8,
      prevOffsetY: 0,
      prevContentHeight: 600,
    });
    reg = anchorA.registry;

    const anchorB = mod.registerPendingPrependAnchor(reg, {
      sessionId: "B",
      prevMessageOffset: 10,
      prevOffsetY: 0,
      prevContentHeight: 500,
    });
    reg = anchorB.registry;

    // A completes without changing offset (or fails) -> only A is cleared, B remains intact
    reg = mod.shouldClearAnchorAfterLoad(reg, "A", anchorA.anchor.requestId, 8);
    assert.equal(mod.getPendingPrependAnchor(reg, "A"), undefined);
    assert.deepEqual(mod.getPendingPrependAnchor(reg, "B"), anchorB.anchor);

    // Re-register B with a newer requestId; old requestId cleanup cannot erase newer B anchor
    const anchorB2 = mod.registerPendingPrependAnchor(reg, {
      sessionId: "B",
      prevMessageOffset: 10,
      prevOffsetY: 12,
      prevContentHeight: 520,
    });
    reg = anchorB2.registry;
    reg = mod.shouldClearAnchorAfterLoad(reg, "B", anchorB.anchor.requestId, 10);
    assert.deepEqual(mod.getPendingPrependAnchor(reg, "B"), anchorB2.anchor);

    // B2 succeeds (offset reduced to 6) -> anchor stays until layout measurement consumes it
    reg = mod.shouldClearAnchorAfterLoad(reg, "B", anchorB2.anchor.requestId, 6);
    assert.deepEqual(mod.getPendingPrependAnchor(reg, "B"), anchorB2.anchor);
    reg = mod.clearPendingPrependAnchor(reg, "B", anchorB2.anchor.requestId);
    assert.equal(mod.getPendingPrependAnchor(reg, "B"), undefined);
  });

  it("VAL-PAGINATION-001: computePrependScrollPlan preserves trailing scroll extent on short-tail fixtures and clamps cleanly", async () => {
    const mod = await import("../src/session-pagination.ts");

    // Short tail: 180px content + 48px vertical padding in 700px viewport; prepend adds 1000px
    const shortTail = mod.computePrependScrollPlan({
      prevOffsetY: 0,
      prevContentHeight: 180,
      nextContentHeight: 1180,
      viewportHeight: 700,
      verticalPadding: 48,
    });
    assert.equal(shortTail.targetY, 1000);
    assert.equal(shortTail.trailingReserve, 472);
    assert.equal(shortTail.maxScrollY, 1000);

    // Even shorter result where post-prepend height is still under viewport
    const stillShort = mod.computePrependScrollPlan({
      prevOffsetY: 0,
      prevContentHeight: 180,
      nextContentHeight: 480,
      viewportHeight: 700,
      verticalPadding: 48,
    });
    assert.equal(stillShort.targetY, 300);
    assert.equal(stillShort.trailingReserve, 472);
    assert.equal(stillShort.maxScrollY, 300);

    // Tall transcript already has sufficient scrollable extent -> zero trailing reserve
    const tallTranscript = mod.computePrependScrollPlan({
      prevOffsetY: 20,
      prevContentHeight: 900,
      nextContentHeight: 1500,
      viewportHeight: 700,
      verticalPadding: 48,
    });
    assert.equal(tallTranscript.targetY, 620);
    assert.equal(tallTranscript.trailingReserve, 0);
    assert.equal(tallTranscript.maxScrollY, 848);
  });

  it("VAL-STAGE-002: pairs each run_started with its own matching/first run_finished so a later unanchored cancellation never inflates duration", async () => {
    const mod = await import("../src/transcript.ts");
    const tStart = "2026-12-04T10:00:00.000Z";
    const tFinish = "2026-12-04T10:01:00.000Z";
    const tCancel = "2026-12-04T10:06:00.000Z";

    const snapshot = {
      version: 1,
      id: "sess-unanchored-cancel",
      title: "Cancel after complete",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: tStart,
      updatedAt: tCancel,
      status: "cancelled",
      messages: [
        { role: "user", content: "First task" },
        { role: "assistant", content: "Done in 60s", generationId: "g1" },
      ],
      events: [
        { type: "run_started", sessionId: "sess-unanchored-cancel", timestamp: tStart, turn: 1, messageIndex: 0 },
        { type: "run_finished", sessionId: "sess-unanchored-cancel", timestamp: tFinish, turn: 1, status: "completed", turns: 1, toolCalls: 0 },
        // Subsequent run cancelled during memory restore before persisting its own run_started:
        { type: "run_finished", sessionId: "sess-unanchored-cancel", timestamp: tCancel, status: "cancelled", turns: 0, toolCalls: 0 },
      ],
    };

    const items = mod.buildTranscriptItems(snapshot);
    const divider = items.find((item) => item.kind === "turn_divider");
    assert.ok(divider);
    assert.equal(divider.durationMs, 60_000);

    // Matching runId takes precedence over earlier/later unmatched run_finished in the slice
    const runIdSnap = {
      ...snapshot,
      id: "sess-runid-match",
      events: [
        { type: "run_started", sessionId: "sess-runid-match", runId: "run-2", timestamp: tStart, messageIndex: 0 },
        { type: "run_finished", sessionId: "sess-runid-match", runId: "run-1", timestamp: "2026-12-04T10:00:10.000Z", status: "cancelled", turns: 0, toolCalls: 0 },
        { type: "run_finished", sessionId: "sess-runid-match", runId: "run-2", timestamp: tFinish, status: "completed", turns: 1, toolCalls: 0 },
        { type: "run_finished", sessionId: "sess-runid-match", runId: "run-3", timestamp: tCancel, status: "cancelled", turns: 0, toolCalls: 0 },
      ],
    };
    const runIdDivider = mod.buildTranscriptItems(runIdSnap).find((item) => item.kind === "turn_divider");
    assert.ok(runIdDivider);
    assert.equal(runIdDivider.durationMs, 60_000);
  });

  it("VAL-STAGE-002: legacy unindexed starts with steering user rows preserve proven original in full history and hide ambiguous retry on projected tail", async () => {
    const mod = await import("../src/transcript.ts");
    const coreShared = await import("../vendor/forge-core/dist/shared/index.js");
    const t0 = "2026-12-04T11:00:00.000Z";
    const t1 = "2026-12-04T11:01:00.000Z";
    const t2 = "2026-12-04T11:02:00.000Z";
    const t3 = "2026-12-04T11:03:00.000Z";

    // Legacy persisted Core execution: unindexed run_started + steering persisted as plain user row
    const legacySteering = {
      version: 1,
      id: "sess-legacy-steer",
      title: "Legacy steer",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: t0,
      updatedAt: t1,
      status: "completed",
      messages: [
        { role: "user", content: "Original request" },
        { role: "assistant", content: "Draft reply", generationId: "g-draft" },
        { role: "user", content: "Steer toward shorter answer" },
        { role: "assistant", content: "Final reply", generationId: "g-final" },
      ],
      events: [
        { type: "run_started", sessionId: "sess-legacy-steer", timestamp: t0 },
        { type: "run_finished", sessionId: "sess-legacy-steer", timestamp: t1, status: "completed", turns: 2, toolCalls: 0 },
      ],
    };

    // Complete history (messageOffset === 0): reliably identifies "Original request" and never replays steering
    const items = mod.buildTranscriptItems(legacySteering);
    const replies = items.filter((item) => item.kind === "assistant");
    assert.equal(replies.length, 2);
    assert.deepEqual(replies[0].retryInput, { prompt: "Original request", images: [] });
    assert.deepEqual(replies[1].retryInput, { prompt: "Original request", images: [] });
    assert.deepEqual(mod.findLatestReplayableTurnInput(legacySteering), { prompt: "Original request", images: [] });
    const legacyDividers = items.filter((item) => item.kind === "turn_divider");
    assert.equal(legacyDividers.length, 1);
    assert.equal(legacyDividers[0].durationMs, 60_000);

    // Production Core default tail projection (messageOffset=2, firstTurn=2, 1 user row + 1 unindexed start):
    // must NOT treat local 1:1 count equality as proof -> hides retry on steering tail!
    const coreProjected = coreShared.paginateSession(legacySteering, {});
    assert.equal(coreProjected.page.messageOffset, 2);
    assert.equal(coreProjected.page.firstTurn, 2);
    const projectedTailSnap = { ...coreProjected.snapshot, transcript: coreProjected.page };
    const tailReplies = mod.buildTranscriptItems(projectedTailSnap).filter((item) => item.kind === "assistant");
    assert.equal(tailReplies.length, 1);
    assert.equal(tailReplies[0].retryInput, undefined);
    assert.equal(mod.findLatestReplayableTurnInput(projectedTailSnap), undefined);

    // Multi-run legacy prefix followed by an explicit anchored turn
    const mixedLegacyAndExplicit = {
      ...legacySteering,
      id: "sess-legacy-mixed",
      updatedAt: t3,
      messages: [
        ...legacySteering.messages,
        { role: "user", content: "Explicit follow-up" },
        { role: "assistant", content: "Explicit reply", generationId: "g-explicit" },
      ],
      events: [
        ...legacySteering.events,
        { type: "run_started", sessionId: "sess-legacy-mixed", timestamp: t2, messageIndex: 4 },
        { type: "run_finished", sessionId: "sess-legacy-mixed", timestamp: t3, status: "completed", turns: 1, toolCalls: 0 },
      ],
    };
    const mixedReplies = mod.buildTranscriptItems(mixedLegacyAndExplicit).filter((item) => item.kind === "assistant");
    assert.deepEqual(mixedReplies[1].retryInput, { prompt: "Original request", images: [] });
    assert.deepEqual(mixedReplies[2].retryInput, { prompt: "Explicit follow-up", images: [] });
    assert.deepEqual(mod.findLatestReplayableTurnInput(mixedLegacyAndExplicit), { prompt: "Explicit follow-up", images: [] });

    // Partial tail slice from messageOffset=2 through explicit turn keeps explicit follow-up replayable while hiding truncated legacy steering retry
    const mixedFrom2 = coreShared.paginateSession(mixedLegacyAndExplicit, { from: 2 });
    const mixedFrom2Snap = { ...mixedFrom2.snapshot, transcript: mixedFrom2.page };
    const mixedFrom2Replies = mod.buildTranscriptItems(mixedFrom2Snap).filter((item) => item.kind === "assistant");
    assert.equal(mixedFrom2Replies.length, 2);
    assert.equal(mixedFrom2Replies[0].retryInput, undefined);
    assert.deepEqual(mixedFrom2Replies[1].retryInput, { prompt: "Explicit follow-up", images: [] });
    assert.deepEqual(mod.findLatestReplayableTurnInput(mixedFrom2Snap), { prompt: "Explicit follow-up", images: [] });

    // Aligned complete legacy turns (2 user rows === 2 unindexed starts, messageOffset === 0) still allow retry cleanly
    const alignedLegacy = {
      ...legacySteering,
      id: "sess-legacy-aligned",
      events: [
        { type: "run_started", sessionId: "sess-legacy-aligned", timestamp: t0 },
        { type: "run_finished", sessionId: "sess-legacy-aligned", timestamp: t1, status: "completed" },
        { type: "run_started", sessionId: "sess-legacy-aligned", timestamp: t2 },
        { type: "run_finished", sessionId: "sess-legacy-aligned", timestamp: t3, status: "completed" },
      ],
    };
    const alignedReplies = mod.buildTranscriptItems(alignedLegacy).filter((item) => item.kind === "assistant");
    assert.deepEqual(alignedReplies[0].retryInput, { prompt: "Original request", images: [] });
    assert.deepEqual(alignedReplies[1].retryInput, { prompt: "Steer toward shorter answer", images: [] });
  });

  it("VAL-STAGE-002: failure-banner retry replays the exact failed attempt input rather than a newer historical turn", async () => {
    const mod = await import("../src/transcript.ts");
    // >= 12-byte Core-valid base64 PNG fixture
    const validPng = {
      name: "older.png",
      dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    };
    const snapshot = {
      version: 1,
      id: "sess-banner-retry",
      title: "Banner retry",
      workspace: "/tmp/ws",
      model: "test-model",
      createdAt: "2026-12-04T12:00:00.000Z",
      updatedAt: "2026-12-04T12:05:00.000Z",
      status: "completed",
      messages: [
        { role: "user", content: "Older prompt", images: [validPng] },
        { role: "assistant", content: "Older reply" },
        { role: "user", content: "Newer historical prompt" },
        { role: "assistant", content: "Newer reply" },
      ],
      events: [
        { type: "run_started", sessionId: "sess-banner-retry", timestamp: "2026-12-04T12:00:00.000Z", messageIndex: 0 },
        { type: "run_finished", sessionId: "sess-banner-retry", timestamp: "2026-12-04T12:01:00.000Z", status: "completed" },
        { type: "run_started", sessionId: "sess-banner-retry", timestamp: "2026-12-04T12:02:00.000Z", messageIndex: 2 },
        { type: "run_finished", sessionId: "sess-banner-retry", timestamp: "2026-12-04T12:03:00.000Z", status: "completed" },
      ],
    };

    // Case 1: User clicked retry on "Older prompt", startRun acknowledged runId then failed provider selection before run_started
    const failedBeforeJournal = {
      runId: "run-failed-provider",
      input: { prompt: "Older prompt", images: [validPng] },
      journaled: false,
      baselineMessages: 4,
    };
    assert.deepEqual(
      mod.resolveFailureRetryInput(snapshot, failedBeforeJournal),
      { prompt: "Older prompt", images: [validPng] },
    );

    // Case 2: External/untracked attempt failed before run_started -> suppress retry instead of replaying Newer historical prompt
    assert.equal(
      mod.resolveFailureRetryInput(snapshot, { runId: "run-external", journaled: false }),
      undefined,
    );

    // Case 3: Persisted unanchored trailing cancellation/failure -> suppress retry on cold load
    const unanchoredFailureSnap = {
      ...snapshot,
      status: "cancelled",
      events: [
        ...snapshot.events,
        { type: "run_finished", sessionId: "sess-banner-retry", timestamp: "2026-12-04T12:06:00.000Z", status: "cancelled" },
      ],
    };
    assert.equal(mod.resolveFailureRetryInput(unanchoredFailureSnap, undefined), undefined);

    // Case 4: Journaled run failed inside runtime -> replays the journaled failed turn
    const journaledFailureSnap = {
      ...snapshot,
      status: "failed",
      events: [
        snapshot.events[0],
        snapshot.events[1],
        snapshot.events[2],
        { type: "run_finished", sessionId: "sess-banner-retry", timestamp: "2026-12-04T12:03:00.000Z", status: "failed" },
      ],
    };
    assert.deepEqual(
      mod.resolveFailureRetryInput(journaledFailureSnap, undefined),
      { prompt: "Newer historical prompt", images: [] },
    );

    // Case 5: Both transport orders (ack-before-terminal AND terminal-before-ack) preserve failed state & exact retry input
    const attemptInput = { prompt: "Older prompt", images: [validPng] };
    const initialRunState = {
      runId: undefined,
      status: "running",
      activity: "正在启动执行",
      error: undefined,
      lastAttempt: {
        input: attemptInput,
        journaled: false,
        baselineMessages: 4,
      },
    };

    // Order A: startRun ack arrives first, then run_finished failure arrives
    const afterAckFirst = mod.reconcileStartRunAck(initialRunState, {
      runId: "run-order-a",
      attemptInput,
      baselineMessages: 4,
      acceptedActivity: "已受理请求",
    });
    assert.equal(afterAckFirst.status, "running");
    assert.equal(afterAckFirst.runId, "run-order-a");
    assert.equal(afterAckFirst.lastAttempt?.runId, "run-order-a");
    const afterTerminalSecond = mod.reconcileRunFinishedState(
      { ...afterAckFirst, error: "No provider configured" },
      { runId: "run-order-a", status: "failed" },
    );
    assert.equal(afterTerminalSecond.status, "failed");
    assert.equal(afterTerminalSecond.activity, undefined);
    assert.deepEqual(mod.resolveFailureRetryInput(snapshot, afterTerminalSecond.lastAttempt), attemptInput);

    // Order B: pre-journal run_finished failure arrives BEFORE startRun RPC ack resolves
    const afterTerminalFirst = mod.reconcileRunFinishedState(
      { ...initialRunState, error: "No provider configured" },
      { runId: "run-order-b", status: "failed" },
    );
    assert.equal(afterTerminalFirst.status, "failed");
    assert.equal(afterTerminalFirst.runId, "run-order-b");
    assert.equal(afterTerminalFirst.lastAttempt?.runId, "run-order-b");
    const afterLateAck = mod.reconcileStartRunAck(afterTerminalFirst, {
      runId: "run-order-b",
      attemptInput,
      baselineMessages: 4,
      acceptedActivity: "已受理请求",
    });
    assert.equal(afterLateAck.status, "failed");
    assert.equal(afterLateAck.activity, undefined);
    assert.equal(afterLateAck.error, "No provider configured");
    assert.equal(afterLateAck.runId, "run-order-b");
    assert.deepEqual(afterLateAck.lastAttempt, {
      runId: "run-order-b",
      input: attemptInput,
      journaled: false,
      baselineMessages: 4,
    });
    assert.deepEqual(mod.resolveFailureRetryInput(snapshot, afterLateAck.lastAttempt), attemptInput);

    // Completed run_finished before startRun ack also stays completed without recreating lastAttempt
    const afterCompletedFirst = mod.reconcileRunFinishedState(initialRunState, {
      runId: "run-order-c",
      status: "completed",
    });
    const afterLateAckCompleted = mod.reconcileStartRunAck(afterCompletedFirst, {
      runId: "run-order-c",
      attemptInput,
      baselineMessages: 4,
      acceptedActivity: "已受理请求",
    });
    assert.equal(afterLateAckCompleted.status, "completed");
    assert.equal(afterLateAckCompleted.lastAttempt, undefined);

    // Verify store.ts wires canRetryLastTurn & retryLastTurn through resolveFailureRetryInput and reconcileStartRunAck
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    assert.match(storeSrc, /resolveFailureRetryInput/);
    assert.match(storeSrc, /reconcileStartRunAck/);
    assert.match(storeSrc, /reconcileRunFinishedState/);
  });

  it("VAL-PAGINATION-001: deferred reserve scroll restore verifies { sessionId, requestId } and spacer readiness before consuming", async () => {
    const mod = await import("../src/session-pagination.ts");
    const pendingB = {
      sessionId: "B",
      requestId: 2,
      targetY: 960,
      minReserve: 472,
    };

    // Stale callback from thread A (requestId 1) must not consume thread B's pending reserve
    assert.equal(
      mod.canConsumePendingReserveScroll(pendingB, {
        activeSessionId: "B",
        sessionId: "A",
        requestId: 1,
        measuredReserveHeight: 472,
      }),
      false,
    );

    // Stale callback from an older request in same thread B (requestId 1) must not consume requestId 2
    assert.equal(
      mod.canConsumePendingReserveScroll(pendingB, {
        activeSessionId: "B",
        sessionId: "B",
        requestId: 1,
        measuredReserveHeight: 472,
      }),
      false,
    );

    // Matching sessionId + requestId must wait until spacer height >= minReserve - 1
    assert.equal(
      mod.canConsumePendingReserveScroll(pendingB, {
        activeSessionId: "B",
        sessionId: "B",
        requestId: 2,
        measuredReserveHeight: 0,
      }),
      false,
    );
    assert.equal(
      mod.canConsumePendingReserveScroll(pendingB, {
        activeSessionId: "B",
        sessionId: "B",
        requestId: 2,
        measuredReserveHeight: 472,
      }),
      true,
    );

    // Reachable extent check rejects premature consumption when natural max cannot reach targetY yet
    assert.equal(
      mod.canConsumePendingReserveScroll(
        { sessionId: "B", requestId: 2, targetY: 1000, minReserve: 400 },
        {
          activeSessionId: "B",
          sessionId: "B",
          requestId: 2,
          measuredReserveHeight: 400,
          reachableMaxScrollY: 600,
        },
      ),
      false,
    );
    assert.equal(
      mod.canConsumePendingReserveScroll(
        { sessionId: "B", requestId: 2, targetY: 1000, minReserve: 400 },
        {
          activeSessionId: "B",
          sessionId: "B",
          requestId: 2,
          measuredReserveHeight: 400,
          reachableMaxScrollY: 1000,
        },
      ),
      true,
    );

    // Simulate spacer onLayout & async measure ownership interleaving across A (500px) and B (400px, naturalMax=600, target=1000)
    const state = mod.createReserveScrollState();
    const scrolled = [];
    let currentSession = "A";
    let currentNaturalMax = 700;
    const applyLayout = (sessionId, requestId, height) =>
      mod.applyReserveSpacerLayout(state, {
        activeSessionId: currentSession,
        sessionId,
        requestId,
        measuredReserveHeight: height,
        reachableMaxScrollY: currentNaturalMax + height,
        onScrollTo: (y) => scrolled.push({ sessionId: currentSession, y }),
      });

    mod.armPendingReserveScroll(state, { sessionId: "A", requestId: 1, targetY: 1200, minReserve: 500 });
    currentSession = "B";
    currentNaturalMax = 600;
    mod.armPendingReserveScroll(state, { sessionId: "B", requestId: 2, targetY: 1000, minReserve: 400 });

    // Obsolete A(500) layout callback arrives after B is armed -> must be ignored!
    assert.equal(applyLayout("A", 1, 500), false);
    assert.equal(scrolled.length, 0);
    assert.equal(state.pending?.sessionId, "B");
    assert.equal(state.measuredByToken.get("B:2"), undefined);

    // Same-thread obsolete B(requestId=1, 500px) layout callback -> must be ignored!
    assert.equal(applyLayout("B", 1, 500), false);
    assert.equal(scrolled.length, 0);
    assert.equal(state.pending?.requestId, 2);

    // B's initial 0px layout -> must wait
    assert.equal(applyLayout("B", 2, 0), false);
    assert.equal(scrolled.length, 0);

    // B's matching 400px layout -> consumes and scrolls to targetY=1000
    assert.equal(applyLayout("B", 2, 400), true);
    assert.deepEqual(scrolled, [{ sessionId: "B", y: 1000 }]);
    assert.equal(state.pending, undefined);

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /canConsumePendingReserveScroll/);
    assert.match(transcriptSrc, /applyReserveSpacerLayout/);
    assert.match(transcriptSrc, /spacerSessionId/);
    assert.match(transcriptSrc, /spacerRequestId/);
  });

  it("VAL-PAGINATION-001: row-anchored prepend scroll compensation ignores +120px growth below the anchored row", async () => {
    const mod = await import("../src/session-pagination.ts");

    // Prepend moves anchored user row from y=30 to y=1030 (+1000px), while live output below grows +120px
    // (total content height goes 180 -> 1300). Target must stay 1000px (0px row error), NOT 1120px (120px error).
    const plan = mod.computePrependScrollPlan({
      prevOffsetY: 0,
      prevContentHeight: 180,
      nextContentHeight: 1300,
      prevAnchorY: 30,
      nextAnchorY: 1030,
      viewportHeight: 700,
      verticalPadding: 48,
    });
    assert.equal(plan.targetY, 1000);
    assert.equal(plan.trailingReserve, 352);

    // Anchored row viewport offset before: 24 + 30 - 0 = 54
    // Anchored row viewport offset after: 24 + 1030 - 1000 = 54 (0px error <= 40px)
    const errorPx = Math.abs((24 + 1030 - plan.targetY) - (24 + 30 - 0));
    assert.ok(errorPx <= 40, `Expected <= 40px error, got ${errorPx}`);

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /anchorCandidates/);
    assert.match(transcriptSrc, /prevAnchorY/);
  });
});

describe("copy.ts: centralized Chinese localization & ARIA copy module (M3)", () => {
  it("keeps src/copy.ts pure TypeScript free of nsh imports and JSX", async () => {
    const copySrc = await readFile(join(REPO_ROOT, "src/copy.ts"), "utf8");
    assert.doesNotMatch(copySrc, /from\s+["']nsh/);
    assert.doesNotMatch(copySrc, /<[A-Z][A-Za-z0-9]*[\s>]/);
  });

  it("maps session, attention, connection, work-item, dispatch, and file-change statuses to Chinese", async () => {
    const copy = await import("../src/copy.ts");

    assert.equal(copy.statusLabelZh("running"), "运行中");
    assert.equal(copy.statusLabelZh("awaiting_approval"), "待审批");
    assert.equal(copy.statusLabelZh("completed"), "已完成");
    assert.equal(copy.statusLabelZh("cancelled"), "已取消");
    assert.equal(copy.statusLabelZh("failed"), "执行失败");
    assert.equal(copy.statusLabelZh("interrupted"), "已中断");
    assert.equal(copy.statusLabelZh(undefined), "空闲");

    assert.equal(copy.attentionLabelZh("blocked"), "等待确认");
    assert.equal(copy.attentionLabelZh("working"), "执行中");
    assert.equal(copy.attentionLabelZh("done"), "待查看");
    assert.equal(copy.attentionLabelZh("idle"), "空闲");

    assert.equal(copy.connectionLabelZh("online"), "在线");
    assert.equal(copy.connectionLabelZh("live"), "在线");
    assert.equal(copy.connectionLabelZh("connecting"), "连接中");
    assert.equal(copy.connectionLabelZh("offline"), "离线");

    assert.equal(copy.workItemStatusLabelZh("queued"), "排队中");
    assert.equal(copy.workItemStatusLabelZh("blocked"), "等待确认");
    assert.equal(copy.dispatchActionLabelZh("created"), "新建会话");
    assert.equal(copy.dispatchActionLabelZh("spawned"), "CLI 终端");
    assert.equal(copy.noticeKindLabelZh("approval_requested"), "待审批");
    assert.equal(copy.fileChangeKindLabelZh("created"), "新增");
    assert.equal(copy.fileChangeKindLabelZh("modified"), "修改");
    assert.equal(copy.fileChangeKindLabelZh("deleted"), "删除");
  });

  it("maps built-in, browser, MCP, and fallback tool names to concise Chinese titles", async () => {
    const copy = await import("../src/copy.ts");

    assert.equal(copy.describeToolTitleZh("read_file"), "读取文件");
    assert.equal(copy.describeToolTitleZh("edit_file"), "编辑文件");
    assert.equal(copy.describeToolTitleZh("write_file"), "写入文件");
    assert.equal(copy.describeToolTitleZh("run_command"), "执行命令");
    assert.equal(copy.describeToolTitleZh("grep"), "搜索文件");
    assert.equal(copy.describeToolTitleZh("web_search"), "联网搜索");
    assert.equal(copy.describeToolTitleZh("spawn_agent"), "子代理");
    assert.equal(copy.describeToolTitleZh("update_plan"), "更新计划");
    assert.equal(copy.describeToolTitleZh("browser_navigate"), "浏览器操作");
    assert.equal(copy.describeToolTitleZh("mcp__github__list_issues"), "MCP / github / list_issues");
    assert.equal(copy.describeToolTitleZh("custom_action"), "custom action");
  });

  it("provides Chinese permission, theme, reasoning, and non-empty ARIA label constants & helpers", async () => {
    const copy = await import("../src/copy.ts");

    assert.equal(copy.permissionLabelZh("readonly"), "只读");
    assert.equal(copy.permissionLabelZh("workspace"), "询问");
    assert.equal(copy.permissionLabelZh("unrestricted"), "自动");
    assert.equal(copy.PERMISSION_OPTIONS_ZH.length, 3);
    assert.deepEqual(
      copy.THEME_OPTIONS_ZH.map((o) => o.label),
      ["跟随系统", "浅色", "深色"],
    );
    assert.equal(copy.REASONING_OPTIONS_ZH[0].title, "模型默认");

    for (const [key, val] of Object.entries(copy.ARIA_LABELS)) {
      assert.equal(typeof val, "string", `ARIA_LABELS.${key} must be string`);
      assert.ok(val.trim().length > 0, `ARIA_LABELS.${key} must be non-empty`);
      assert.match(val, /[\u4e00-\u9fff]/, `ARIA_LABELS.${key} must contain Chinese copy`);
    }

    assert.match(copy.ariaOpenSettingsSection("通用设置"), /通用设置/);
    assert.match(copy.ariaPermissionOption("询问"), /询问/);
    assert.match(copy.ariaSearchSelect("模型预设"), /模型预设/);
    assert.match(copy.ariaRemoveWorktree("feat/demo"), /feat\/demo/);
    assert.match(copy.ariaInspectDiff("src/copy.ts"), /src\/copy\.ts/);

    assert.equal(copy.ptyReasonLabelZh("Ready"), "已就绪");
    assert.equal(copy.ptyReasonLabelZh("Running"), "运行中");
    assert.equal(copy.ptyReasonLabelZh("Working"), "执行中");
    assert.equal(copy.ptyReasonLabelZh("Approve"), "待审批");
    assert.equal(copy.ptyReasonLabelZh("Exited"), "已退出");
    assert.equal(copy.ptyReasonLabelZh("Running · npm test"), "运行中 · npm test");
    assert.equal(copy.ptyReasonLabelZh("Exit 1"), "退出 1");
    assert.equal(copy.ptyReasonLabelZh("zsh"), "zsh");
  });

  it("translates common read-only vendor/forge-core upstream errors to Chinese", async () => {
    const copy = await import(new URL("../src/copy.ts", import.meta.url).href);
    assert.equal(
      copy.translateUpstreamErrorZh("Select a model before creating a session."),
      "请先在设置中选择模型，再创建会话。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("Configure a provider endpoint before listing models."),
      "请先配置模型来源的 API 地址，再刷新模型列表。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("Configure a provider endpoint before continuing."),
      "请先在「模型与来源」中配置有效的模型来源。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("Configure a valid provider endpoint and timeout."),
      "请配置有效的模型服务地址与超时时间。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("Settings are currently locked."),
      "设置正在保存中，请稍后重试。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("This session is already locked."),
      "当前会话正在执行中，请稍后重试。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh('Project "demo-proj" was not found.'),
      "未找到项目“demo-proj”。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("The exact model ID was not found in configured sources. Check endpoint."),
      "在已配置的模型来源中未找到该精确模型 ID，请检查端点或模型 ID。",
    );
    assert.equal(
      copy.translateUpstreamErrorZh("已经配置好的中文错误提示"),
      "已经配置好的中文错误提示",
    );
  });
});

describe("responsive, monochrome DiffView, favicon, and stacking polish (M4/M5)", () => {
  it("uses monochrome DiffView classes and softWrap toggle in ChangesTab.tsx", async () => {
    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /MONOCHROME_DIFF_CLASSES/);
    assert.match(changesSrc, /classes=\{MONOCHROME_DIFF_CLASSES\}/);
    assert.match(changesSrc, /softWrap=\{diffSoftWrap\(\)\}/);
    assert.doesNotMatch(changesSrc, /163,\s*74|#16a34a/i);
  });

  it("keeps EmptyTranscript free of transform-creating createMotion so modals paint cleanly above it", async () => {
    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    const emptyBlock = transcriptSrc.slice(
      transcriptSrc.indexOf("function EmptyTranscript"),
      transcriptSrc.indexOf("function isDurableEntry"),
    );
    assert.doesNotMatch(emptyBlock, /createMotion/);
  });

  it("serves GET/HEAD /favicon.ico in scripts/forge-nsh.mjs before dev/static routing", async () => {
    const serverSrc = await readFile(join(REPO_ROOT, "scripts/forge-nsh.mjs"), "utf8");
    assert.match(serverSrc, /target\.pathname === "\/favicon\.ico"/);
    assert.match(serverSrc, /FAVICON_SVG/);
  });

  it("keeps carousel dots and the Inspector edge handle at 32/36px hit targets", async () => {
    const sidebarSrc = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    assert.match(
      sidebarSrc,
      /accessibilityLabel=\{`切换到工作区[\s\S]{0,280}props\.compact \? "size-9 min-h-9" : "size-8 min-h-8"/,
    );
    assert.match(appSrc, /group pointer-events-auto h-14 w-8/);
  });

  it("keeps shared compact controls at 32px desktop and 36px mobile minimums", async () => {
    const buttonSrc = await readFile(join(REPO_ROOT, "src/ui/button.tsx"), "utf8");
    const segmentedSrc = await readFile(join(REPO_ROOT, "src/ui/segmented-control.tsx"), "utf8");
    assert.match(buttonSrc, /xs: "min-h-8 px-2\.5 py-1"/);
    assert.match(segmentedSrc, /minHeight: isRegular\(\) \? 32 : 36/);
  });
});

describe("Phase 2A: persistent draft LRU, fuzzy file search, cache-hit switch, HTTP 409/timeout & store contracts", () => {
  it("serializes and deserializes per-thread drafts with bounded 50-entry LRU and 32 KiB char budget", async () => {
    const mod = await import("../src/sidebar-model.ts");
    let store = mod.createSessionDraftStore();
    for (let i = 1; i <= 60; i += 1) {
      store = mod.saveSessionDraftToStore(store, `s-${i}`, { text: `draft-${i}`, images: [] });
    }
    const serialized = mod.serializeDraftStore(store, {
      activeSessionId: "s-active",
      activeText: "unsent active text",
      recentPrompts: ["fix tests", "fix tests", "  ", "refactor git"],
    });

    assert.equal(serialized.version, 1);
    assert.equal(serialized.drafts.length, mod.MAX_PERSISTED_DRAFTS);
    assert.equal(serialized.drafts[serialized.drafts.length - 1].sessionId, "s-active");
    assert.equal(serialized.drafts[0].sessionId, "s-12");
    assert.deepEqual(serialized.recentPrompts, ["fix tests", "refactor git"]);

    const restored = mod.deserializeDraftStore(serialized);
    assert.equal(restored.drafts.textBySession.size, mod.MAX_PERSISTED_DRAFTS);
    assert.equal(restored.drafts.textBySession.get("s-active"), "unsent active text");
    assert.equal(restored.drafts.textBySession.get("s-1"), undefined);
    assert.deepEqual(restored.recentPrompts, ["fix tests", "refactor git"]);

    // Enforce total char budget cap
    let huge = mod.createSessionDraftStore();
    huge = mod.saveSessionDraftToStore(huge, "old", { text: "a".repeat(20_000), images: [] });
    huge = mod.saveSessionDraftToStore(huge, "new", { text: "b".repeat(20_000), images: [] });
    const capped = mod.serializeDraftStore(huge, { maxTotalChars: 32 * 1024 });
    const totalChars = capped.drafts.reduce((sum, entry) => sum + entry.text.length, 0);
    assert.ok(totalChars <= 32 * 1024, `Expected totalChars <= 32768, got ${totalChars}`);
    assert.equal(capped.drafts[capped.drafts.length - 1].sessionId, "new");

    // Draft session IDs include active draft and exclude cleared active session
    const withActive = mod.getDraftSessionIds(restored.drafts, "s-new", "hello");
    assert.equal(withActive.has("s-new"), true);
    const clearedActive = mod.getDraftSessionIds(restored.drafts, "s-active", "   ");
    assert.equal(clearedActive.has("s-active"), false);
  });

  it("ranks fuzzy file search matches with modified/recent boosts and maintains 20s SWR workspace cache", async () => {
    const fileSearchSrc = await readFile(join(REPO_ROOT, "src/file-search.ts"), "utf8");
    assert.equal(/\bfrom\s+["']nsh/.test(fileSearchSrc), false, "src/file-search.ts must stay pure TS without nsh imports");

    const mod = await import("../src/file-search.ts");
    const files = [
      "README.md",
      "src/store.ts",
      "src/review-store.ts",
      "src/components/Composer.tsx",
      "src/components/CommandPalette.tsx",
      "src/components/review/ChangesTab.tsx",
    ];

    // Fuzzy subsequence + basename priority
    const cmp = mod.fuzzyFilterFiles(files, "comp");
    assert.equal(cmp.files[0], "src/components/Composer.tsx");
    assert.ok(cmp.files.includes("src/components/CommandPalette.tsx"));

    // Empty query boosts modified files first, then recently opened files
    const emptyRanked = mod.fuzzyFilterFiles(files, "", {
      modifiedPaths: ["src/review-store.ts"],
      recentPaths: ["src/components/review/ChangesTab.tsx"],
    });
    assert.equal(emptyRanked.files[0], "src/review-store.ts");
    assert.equal(emptyRanked.files[1], "src/components/review/ChangesTab.tsx");

    // SWR cache TTL, LRU eviction, and invalidation
    let cache = mod.createFileIndexCache({ ttlMs: 20_000, maxWorkspaces: 2 });
    cache = mod.setCachedFileIndex(cache, { rootPath: "/repo/a/", files: ["a.ts"], fetchedAt: 1_000 });
    cache = mod.setCachedFileIndex(cache, { rootPath: "/repo/b", files: ["b.ts"], fetchedAt: 2_000 });
    const entryA = mod.getCachedFileIndex(cache, "/repo/a");
    assert.ok(entryA);
    assert.equal(mod.isFileIndexFresh(entryA, 15_000, 20_000), true);
    assert.equal(mod.isFileIndexFresh(entryA, 25_000, 20_000), false);

    // Adding a 3rd workspace evicts LRU (/repo/a)
    cache = mod.setCachedFileIndex(cache, { rootPath: "/repo/c", files: ["c.ts"], fetchedAt: 3_000 });
    assert.equal(mod.getCachedFileIndex(cache, "/repo/a"), undefined);
    assert.ok(mod.getCachedFileIndex(cache, "/repo/b"));
    assert.ok(mod.getCachedFileIndex(cache, "/repo/c"));

    cache = mod.invalidateFileIndex(cache, "/repo/b");
    assert.equal(mod.getCachedFileIndex(cache, "/repo/b"), undefined);

    // Bounded top-K ordering, exact total match counts, and boosts across limit: 8, 40, and >= files.length
    const manyFiles = [];
    for (let i = 0; i < 65; i += 1) {
      const idx = String(i).padStart(2, "0");
      manyFiles.push(`src/features/mod${idx}/Panel${idx}.tsx`);
    }
    manyFiles.push(
      "src/components/QuickOpenDialog.tsx",
      "src/components/quickopendialog.tsx",
      "src/utils/fooBar.ts",
      "src/utils/foobar.ts",
    );
    const modifiedList = ["src/features/mod42/Panel42.tsx", "src/features/mod05/Panel05.tsx"];
    const recentList = ["src/features/mod60/Panel60.tsx", "src/features/mod12/Panel12.tsx"];

    const referenceRank = (list, query, opts = {}) => {
      const modSet = new Set(opts.modifiedPaths ?? []);
      const recRank = new Map();
      const recents = opts.recentPaths ?? [];
      for (let i = 0; i < recents.length; i += 1) {
        if (recents[i] && !recRank.has(recents[i])) recRank.set(recents[i], recents.length - i);
      }
      const trimmed = query.trim();
      const scored = [];
      for (const path of list) {
        const base = mod.scoreFuzzyFileMatch(path, query);
        if (base === null) continue;
        let boost = 0;
        if (modSet.has(path)) boost += trimmed ? 320 : 2_000;
        const r = recRank.get(path);
        if (r !== undefined) boost += (trimmed ? 180 : 1_000) + r * 20;
        scored.push({ path, score: base + boost });
      }
      scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return scored;
    };

    for (const query of ["", "   ", "panel", "qod"]) {
      const expected = referenceRank(manyFiles, query, {
        modifiedPaths: modifiedList,
        recentPaths: recentList,
      });
      for (const limit of [8, 40, manyFiles.length + 10]) {
        const actual = mod.fuzzyFilterFiles(manyFiles, query, {
          limit,
          modifiedPaths: modifiedList,
          recentPaths: recentList,
        });
        assert.equal(actual.total, expected.length, `total mismatch for query=${JSON.stringify(query)} limit=${limit}`);
        assert.deepEqual(
          actual.files,
          expected.slice(0, limit).map((item) => item.path),
          `top-K order mismatch for query=${JSON.stringify(query)} limit=${limit}`,
        );
      }
    }

    // CamelCase word-boundary scoring preserved in both scoreFuzzyFileMatch and fuzzyFilterFiles
    const camelSubScore = mod.scoreFuzzyFileMatch("src/components/QuickOpenDialog.tsx", "open");
    const flatSubScore = mod.scoreFuzzyFileMatch("src/components/quickopendialog.tsx", "open");
    assert.ok(camelSubScore !== null && flatSubScore !== null);
    assert.ok(camelSubScore > flatSubScore, `Expected camelCase boundary bonus (${camelSubScore} > ${flatSubScore})`);

    const camelSeqScore = mod.scoreFuzzyFileMatch("src/utils/fooBar.ts", "fb");
    const flatSeqScore = mod.scoreFuzzyFileMatch("src/utils/foobar.ts", "fb");
    assert.ok(camelSeqScore !== null && flatSeqScore !== null);
    assert.ok(camelSeqScore > flatSeqScore, `Expected camelCase subsequence boundary bonus (${camelSeqScore} > ${flatSeqScore})`);

    const camelRanked = mod.fuzzyFilterFiles(
      ["src/components/quickopendialog.tsx", "src/components/QuickOpenDialog.tsx"],
      "open",
    );
    assert.equal(camelRanked.files[0], "src/components/QuickOpenDialog.tsx");

    // Empty and whitespace-only queries produce identical results
    const emptyRes = mod.fuzzyFilterFiles(manyFiles, "", { limit: 8, modifiedPaths: modifiedList, recentPaths: recentList });
    const spaceRes = mod.fuzzyFilterFiles(manyFiles, "   \t  ", { limit: 8, modifiedPaths: modifiedList, recentPaths: recentList });
    assert.deepEqual(spaceRes, emptyRes);
    assert.equal(emptyRes.total, manyFiles.length);

    // Prepared metadata cache reuse across repeated calls with the same array reference,
    // and rebuild if the array length changes
    const mutableFiles = ["src/alpha.ts", "src/beta.ts", "src/gamma.ts"];
    const firstPass = mod.fuzzyFilterFiles(mutableFiles, "beta", { limit: 8 });
    const secondPass = mod.fuzzyFilterFiles(mutableFiles, "gamma", { limit: 8 });
    assert.deepEqual(firstPass, { files: ["src/beta.ts"], total: 1 });
    assert.deepEqual(secondPass, { files: ["src/gamma.ts"], total: 1 });
    mutableFiles.push("src/delta.ts");
    const afterPush = mod.fuzzyFilterFiles(mutableFiles, "delta", { limit: 8 });
    assert.deepEqual(afterPush, { files: ["src/delta.ts"], total: 1 });
  });

  it("supports 0-RPC cache-hit switching, background stale tracking, and empty session page creation", async () => {
    const mod = await import("../src/session-pagination.ts");
    const cachedSnap = {
      updatedAt: "2026-12-06T08:00:00.000Z",
      status: "idle",
      transcript: mod.createEmptySessionPageInfo(0, 0),
    };
    const matchingSummary = { updatedAt: "2026-12-06T08:00:00.000Z", status: "idle" };

    // Idle + matching updatedAt + not stale => skip RPC
    assert.equal(
      mod.shouldSkipSessionRefresh({
        cachedSnapshot: cachedSnap,
        summary: matchingSummary,
        runStatus: "idle",
        isStale: false,
      }),
      true,
    );

    // Stale background session => must refresh
    let tracker = mod.createStaleSessionTracker();
    tracker = mod.markSessionStale(tracker, "s-bg");
    assert.equal(mod.isSessionStale(tracker, "s-bg"), true);
    assert.equal(
      mod.shouldSkipSessionRefresh({
        cachedSnapshot: cachedSnap,
        summary: matchingSummary,
        runStatus: "idle",
        isStale: mod.isSessionStale(tracker, "s-bg"),
      }),
      false,
    );
    tracker = mod.clearSessionStale(tracker, "s-bg");
    assert.equal(mod.isSessionStale(tracker, "s-bg"), false);

    // Running session or newer updatedAt => must refresh
    assert.equal(
      mod.shouldSkipSessionRefresh({
        cachedSnapshot: cachedSnap,
        summary: { updatedAt: "2026-12-06T08:05:00.000Z", status: "idle" },
      }),
      false,
    );
    assert.equal(
      mod.shouldSkipSessionRefresh({
        cachedSnapshot: cachedSnap,
        summary: matchingSummary,
        runStatus: "running",
      }),
      false,
    );

    const pageInfo = mod.createEmptySessionPageInfo(0, 0);
    assert.deepEqual(pageInfo, {
      messageOffset: 0,
      eventOffset: 0,
      messageEnd: 0,
      eventEnd: 0,
      totalMessages: 0,
      firstTurn: 1,
      hasMore: false,
    });
  });

  it("preserves HTTP 409 conflict payload on HttpStatusError and enforces fetchWithTimeout", async () => {
    const httpSrc = await readFile(join(REPO_ROOT, "src/http-client.ts"), "utf8");
    assert.equal(/\bfrom\s+["']nsh/.test(httpSrc), false, "src/http-client.ts must stay pure TS without nsh imports");

    const mod = await import("../src/http-client.ts");
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            error: "工作区正被其他运行中的会话占用",
            conflict: { kind: "forge", sessionId: "sess-busy-1", title: "重构网关" },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );

      let caught;
      try {
        await mod.postJson("/api/git/checkout", { path: "/repo", branch: "main" });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof mod.HttpStatusError);
      assert.equal(caught.status, 409);
      assert.equal(caught.message, "工作区正被其他运行中的会话占用");
      assert.deepEqual(caught.conflict, { kind: "forge", sessionId: "sess-busy-1", title: "重构网关" });

      // Timeout aborts hanging requests cleanly
      globalThis.fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });

      await assert.rejects(
        () => mod.fetchWithTimeout("/api/slow", { timeoutMs: 25 }),
        /请求超时/,
      );
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("wires Phase 2A contracts across pty-store, pty-client, review-store, store, copy, and App.tsx", async () => {
    const ptyClientSrc = await readFile(join(REPO_ROOT, "src/pty-client.ts"), "utf8");
    assert.match(ptyClientSrc, /export function ptyWsUrl\(paneId: string, offset\?: number\)/);
    assert.match(ptyClientSrc, /&offset=\$\{encodeURIComponent/);

    const ptyStoreSrc = await readFile(join(REPO_ROOT, "src/pty-store.ts"), "utf8");
    assert.match(ptyStoreSrc, /export const busyPaneIds = signal<ReadonlySet<string>>/);
    assert.match(ptyStoreSrc, /export const spawningPane = signal\(false\)/);
    assert.match(ptyStoreSrc, /export const ptyBusy = computed\(\(\) => spawningPane\(\) \|\| busyPaneIds\(\)\.size > 0\)/);
    assert.match(ptyStoreSrc, /export const panesByThreadMap = computed/);
    assert.match(ptyStoreSrc, /export const lastGitPulse = signal<GitPulseEvent>/);
    assert.match(ptyStoreSrc, /export function reconnectFleetEventsNow/);

    const reviewStoreSrc = await readFile(join(REPO_ROOT, "src/review-store.ts"), "utf8");
    assert.match(reviewStoreSrc, /export const commitDiffLoading = signal\(false\)/);
    assert.match(reviewStoreSrc, /export const pendingJumpLine = signal<number \| undefined>/);
    assert.match(reviewStoreSrc, /export async function openWorkspaceFileAtLine/);
    assert.match(reviewStoreSrc, /export function citeFileSelectionIntoComposer/);
    assert.match(reviewStoreSrc, /export async function searchWorkspaceFilesFast/);
    assert.match(reviewStoreSrc, /sizeBytes: res\.sizeBytes/);
    assert.match(reviewStoreSrc, /跳转冲突会话/);
    assert.match(reviewStoreSrc, /强制执行/);

    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    assert.match(storeSrc, /forge-nsh:composer-drafts:v1/);
    assert.match(storeSrc, /forge-nsh:active-session:v1/);
    assert.match(storeSrc, /export const draftSessionIds = computed/);
    assert.match(storeSrc, /export const composerFocusTick = signal\(0\)/);
    assert.match(storeSrc, /export const transcriptSearchOpen = signal\(false\)/);
    assert.match(storeSrc, /export function closeAllModals/);
    assert.match(storeSrc, /export function openPendingBoard/);
    assert.match(storeSrc, /export async function sendOrCreateThread/);
    assert.match(storeSrc, /export async function reconnectNow/);
    assert.match(storeSrc, /client\.onLeaseExpired/);
    assert.match(storeSrc, /visibilitychange/);
    assert.match(storeSrc, /actionLabel: "撤销"/);

    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    assert.match(appSrc, /"mod\+l":/);
    assert.match(appSrc, /"mod\+shift\+f":/);
    assert.match(appSrc, /"alt\+\[":/);
    assert.match(appSrc, /"alt\+\]":/);
    assert.match(appSrc, /"mod\+shift\+y":/);
    assert.match(appSrc, /"mod\+shift\+n":/);
    assert.match(appSrc, /"mod\+shift\+p":/);
    assert.match(appSrc, /lastGitPulse\(\)/);

    const copy = await import("../src/copy.ts");
    assert.equal(copy.ariaCiteLines("src/store.ts", 12, 20), "引用 src/store.ts:L12-L20 到输入框");
    assert.equal(copy.ariaCiteLines("src/store.ts", 12), "引用 src/store.ts:L12 到输入框");
    assert.equal(copy.ariaOpenFileAtLine("src/store.ts", 42), "在文件预览中打开 src/store.ts 第 42 行");
    assert.equal(copy.fileStageBadgeZh({ untracked: true }), "未跟踪");
    assert.equal(copy.fileStageBadgeZh({ staged: true, unstaged: false }), "已暂存");
    assert.equal(copy.fileStageBadgeZh({ staged: true, unstaged: true }), "未暂存");
  });
});

describe("Reactive isolation, per-directory file loading, and Git refresh coalescing", () => {
  it("guards App.tsx session-reset & empty-workspace effects with dedupe keys and queueMicrotask", async () => {
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    assert.match(
      appSrc,
      /let lastResetSessionId: string \| undefined;[\s\S]{0,220}effect\(\(\) => \{[\s\S]{0,160}if \(id === lastResetSessionId\) return;[\s\S]{0,160}queueMicrotask\(\(\) => \{[\s\S]{0,120}resetFilesForSession\(\)/,
      "App.tsx must guard activeSessionId() reset effect with lastResetSessionId and defer resetFilesForSession() in queueMicrotask",
    );
    assert.match(
      appSrc,
      /let lastEmptyWorkspaceGitKey = "";[\s\S]{0,280}queueMicrotask\(\(\) => \{[\s\S]{0,140}void refreshGitForActive\(\)/,
      "App.tsx must guard empty-workspace Git refresh effect and defer refreshGitForActive() in queueMicrotask",
    );

    const reviewStoreSrc = await readFile(join(REPO_ROOT, "src/review-store.ts"), "utf8");
    assert.match(reviewStoreSrc, /import \{ batch, signal, untracked \} from "nsh";/);
    assert.match(reviewStoreSrc, /export const fileWorkspaceRoot = signal<string>\(""\);/);
    assert.match(reviewStoreSrc, /const filesListSeqByDir = new Map<string, number>\(\);/);
  });

  it("keeps resetFilesForSession() reactively isolated and preserves filePreview across same-repo thread switches", async () => {
    const nsh = await import("nsh");
    const store = await import("../src/store.ts");
    const review = await import("../src/review-store.ts");

    const prevRpc = store.client.rpc;
    try {
      store.connectionState.set("online");
      store.workspace.set("/tmp/ws-alpha");
      store.activeSessionId.set("sess-a1");
      store.client.rpc = async (method, params) => {
        if (method === "listWorkspaceEntries") {
          return {
            workspace: "/tmp/ws-alpha",
            path: params?.path ?? ".",
            parentPath: null,
            entries: [
              { name: "src", path: "src", kind: "directory" },
              { name: "README.md", path: "README.md", kind: "file" },
            ],
            truncated: false,
          };
        }
        if (method === "readWorkspaceFile") {
          return {
            path: params?.path ?? "README.md",
            sizeBytes: 12,
            content: "# Hello\n",
            truncated: false,
            binary: false,
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      };

      // Simulate an effect that calls resetFilesForSession() synchronously (defense-in-depth).
      let effectRuns = 0;
      const dispose = nsh.effect(() => {
        store.activeSessionId();
        effectRuns += 1;
        review.resetFilesForSession();
      });

      try {
        assert.equal(effectRuns, 1);

        // Loading root directory sets fileRootPath(".") and fileWorkspaceRoot("/tmp/ws-alpha").
        // It must NEVER re-trigger the effect or wipe filePreview.
        await review.loadWorkspaceDirectory();
        assert.equal(effectRuns, 1, "fileRootPath.set('.') must NOT re-trigger session reset effect");
        assert.equal(review.fileRootPath(), ".");
        assert.equal(review.fileWorkspaceRoot(), "/tmp/ws-alpha");
        assert.equal(review.fileEntriesByDir()["."]?.length, 2);

        await review.openWorkspaceFile("README.md");
        assert.equal(effectRuns, 1);
        assert.equal(review.selectedFilePath(), "README.md");
        assert.equal(review.filePreview()?.path, "README.md");
        assert.equal(review.filePreview()?.content, "# Hello\n");

        // Switch to another session in the SAME repo (/tmp/ws-alpha): file tree & preview stay intact!
        store.activeSessionId.set("sess-a2");
        assert.equal(effectRuns, 2);
        assert.equal(review.fileRootPath(), ".");
        assert.equal(review.fileWorkspaceRoot(), "/tmp/ws-alpha");
        assert.equal(review.fileEntriesByDir()["."]?.length, 2);
        assert.equal(review.selectedFilePath(), "README.md");
        assert.equal(review.filePreview()?.content, "# Hello\n");

        // Switch to another session in a DIFFERENT repo (/tmp/ws-beta): file tree & preview wipe cleanly!
        nsh.batch(() => {
          store.workspace.set("/tmp/ws-beta");
          store.activeSessionId.set("sess-b1");
        });
        assert.equal(effectRuns, 3);
        assert.equal(review.fileRootPath(), "");
        assert.equal(review.fileWorkspaceRoot(), "");
        assert.deepEqual(review.fileEntriesByDir(), {});
        assert.equal(review.selectedFilePath(), undefined);
        assert.equal(review.filePreview(), undefined);
      } finally {
        dispose();
      }
    } finally {
      store.client.rpc = prevRpc;
      review.resetFilesForSession();
    }
  });

  it("allows concurrent loadWorkspaceDirectory(dir) calls for different directories without cancelling each other", async () => {
    const store = await import("../src/store.ts");
    const review = await import("../src/review-store.ts");

    const prevRpc = store.client.rpc;
    try {
      store.connectionState.set("online");
      store.workspace.set("/tmp/ws-concurrent");
      store.activeSessionId.set("sess-conc-1");
      review.resetFilesForSession();

      const deferred = new Map();
      const makeDeferred = (key) => {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        deferred.set(key, { promise, resolve });
        return promise;
      };

      let srcCallCount = 0;
      store.client.rpc = async (method, params) => {
        assert.equal(method, "listWorkspaceEntries");
        const dir = params?.path ?? ".";
        if (dir === "src") {
          srcCallCount += 1;
          return makeDeferred(`src#${srcCallCount}`);
        }
        return makeDeferred(dir);
      };

      // Concurrent ancestor loads: "src" and "src/api" must BOTH land regardless of completion order.
      const pSrc = review.loadWorkspaceDirectory("src");
      const pApi = review.loadWorkspaceDirectory("src/api");
      assert.equal(review.filesLoading(), true);

      // Resolve "src/api" first, then "src" second (reverse order).
      deferred.get("src/api").resolve({
        workspace: "/tmp/ws-concurrent",
        path: "src/api",
        parentPath: "src",
        entries: [{ name: "client.ts", path: "src/api/client.ts", kind: "file" }],
        truncated: false,
      });
      await pApi;
      assert.equal(review.filesLoading(), true, "filesLoading stays true while 'src' is still in flight");

      deferred.get("src#1").resolve({
        workspace: "/tmp/ws-concurrent",
        path: "src",
        parentPath: ".",
        entries: [{ name: "api", path: "src/api", kind: "directory" }],
        truncated: false,
      });
      await pSrc;
      assert.equal(review.filesLoading(), false);

      assert.deepEqual(
        review.fileEntriesByDir()["src"]?.map((e) => e.path),
        ["src/api"],
        "Earlier ancestor dir 'src' must NOT be discarded by concurrent 'src/api' load",
      );
      assert.deepEqual(
        review.fileEntriesByDir()["src/api"]?.map((e) => e.path),
        ["src/api/client.ts"],
      );

      // Same-directory race: newer call for "src" must supersede older call for "src".
      const pOld = review.loadWorkspaceDirectory("src");
      const pNew = review.loadWorkspaceDirectory("src");
      deferred.get("src#3").resolve({
        workspace: "/tmp/ws-concurrent",
        path: "src",
        parentPath: ".",
        entries: [{ name: "fresh.ts", path: "src/fresh.ts", kind: "file" }],
        truncated: false,
      });
      await pNew;
      deferred.get("src#2").resolve({
        workspace: "/tmp/ws-concurrent",
        path: "src",
        parentPath: ".",
        entries: [{ name: "stale.ts", path: "src/stale.ts", kind: "file" }],
        truncated: false,
      });
      await pOld;

      assert.deepEqual(
        review.fileEntriesByDir()["src"]?.map((e) => e.path),
        ["src/fresh.ts"],
        "Stale response for the same directory must be ignored",
      );
      assert.equal(review.filesLoading(), false);
    } finally {
      store.client.rpc = prevRpc;
      review.resetFilesForSession();
    }
  });

  it("isolates refreshGitForActive() from reactive effect feedback loops and coalesces identical concurrent requests", async () => {
    const nsh = await import("nsh");
    const store = await import("../src/store.ts");
    const review = await import("../src/review-store.ts");

    const prevFetch = globalThis.fetch;
    try {
      store.connectionState.set("online");
      store.inspectorOpen.set(false);
      store.workspace.set("/tmp/ws-git-loop");
      store.activeSessionId.set("sess-git-1");
      review.resetFilesForSession();

      let statusCalls = 0;
      let diffCalls = 0;
      let logCalls = 0;
      let releaseStatus;
      let releaseDiff;

      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes("/api/git/status")) {
          statusCalls += 1;
          await new Promise((r) => { releaseStatus = r; });
          return new Response(
            JSON.stringify({
              path: "/tmp/ws-git-loop",
              repoRoot: "/tmp/ws-git-loop",
              isGitRepo: true,
              branch: "main",
              ahead: 0,
              behind: 0,
              staged: [],
              unstaged: [{ path: "a.ts", status: "M" }],
              untracked: [],
              totalChanged: 1,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.includes("/api/git/diff")) {
          diffCalls += 1;
          await new Promise((r) => { releaseDiff = r; });
          return new Response(
            JSON.stringify({
              isGitRepo: true,
              repoRoot: "/tmp/ws-git-loop",
              branch: "main",
              files: [{ path: "a.ts", kind: "modified", added: 3, removed: 1, patch: "", staged: false, unstaged: true, untracked: false }],
              totalAdded: 3,
              totalRemoved: 1,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.includes("/api/git/log")) {
          logCalls += 1;
          return new Response(JSON.stringify({ isGitRepo: true, commits: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true, isGitRepo: true, branches: ["main"], worktrees: [], dirtyCount: 1, entries: [], scripts: [], hasPr: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      // Even if a caller invokes refreshGitForActive() synchronously inside an effect,
      // settling gitStatusData.set(...) MUST NOT re-trigger the effect!
      let effectRuns = 0;
      let firstPromise;
      const dispose = nsh.effect(() => {
        store.activeSessionId();
        effectRuns += 1;
        firstPromise = review.refreshGitForActive();
      });

      try {
        assert.equal(effectRuns, 1);
        assert.equal(statusCalls, 1);
        assert.equal(diffCalls, 1);

        // Concurrent identical call (upgrading to includeDeferred: true) must coalesce onto the in-flight Tier 1 request!
        const secondPromise = review.refreshGitForActive({ includeDeferred: true });
        assert.equal(statusCalls, 1, "Identical concurrent refreshGitForActive must coalesce status calls");
        assert.equal(diffCalls, 1, "Identical concurrent refreshGitForActive must coalesce diff calls");

        releaseStatus();
        releaseDiff();
        await Promise.all([firstPromise, secondPromise]);
        // Wait a microtask for deferred Tier 2 dispatch.
        await Promise.resolve();

        assert.equal(effectRuns, 1, "Settling gitStatusData() must NEVER create a reactive feedback loop");
        assert.equal(review.gitStatusData()?.branch, "main");
        assert.equal(review.gitDiffData()?.totalAdded, 3);
        assert.equal(logCalls, 1, "Coalesced includeDeferred upgrade must still trigger Tier 2 gitLog");
      } finally {
        dispose();
      }
    } finally {
      globalThis.fetch = prevFetch;
      review.resetFilesForSession();
    }
  });
});

describe("Design foundation tokens, theme elevation, and UI primitive contracts", () => {
  it("defines overlay-scrim, surface-composer, and two-layer shadow tokens with WCAG AA contrast", async () => {
    const raw = await readFile(join(REPO_ROOT, "nsh.json"), "utf8");
    const config = JSON.parse(raw);
    const { light, dark } = config.theme.cssVars;

    for (const [mode, palette] of [["light", light], ["dark", dark]]) {
      for (const key of [
        "overlay-scrim",
        "overlay-scrim-soft",
        "surface-composer",
        "shadow-color",
        "shadow-ambient",
        "shadow-ring",
      ]) {
        assert.equal(typeof palette[key], "string", `${mode}.${key} must be defined`);
        assert.match(palette[key], /^#[0-9a-fA-F]{6,8}$/, `${mode}.${key} must be hex color`);
      }

      for (const fgToken of ["foreground", "muted-foreground", "dim-foreground", "accent-text"]) {
        const ratio = contrastRatio(palette[fgToken], palette["surface-composer"]);
        assert.ok(
          ratio >= 4.5,
          `${mode}.${fgToken} on ${mode}.surface-composer contrast ${ratio.toFixed(2)}:1 < 4.5:1`,
        );
      }

      const inlineCodeRatio = contrastRatio(palette["code-foreground"], palette["surface-raised"]);
      assert.ok(
        inlineCodeRatio >= 4.5,
        `${mode}.code-foreground on ${mode}.surface-raised contrast ${inlineCodeRatio.toFixed(2)}:1 < 4.5:1`,
      );
    }

    assert.equal(light["surface-composer"], "#ffffff");
    assert.equal(dark["surface-composer"], "#1b1b1f");
    assert.equal(light["overlay-scrim"], "#18181b38");
    assert.equal(dark["overlay-scrim"], "#09090b99");
  });

  it("exports modalScrimClass, composerShadow, stat textClass, and pt-10 codeBlockScroll in src/theme.ts", async () => {
    const themeSrc = await readFile(join(REPO_ROOT, "src/theme.ts"), "utf8");
    assert.match(themeSrc, /export const modalScrimClass = "bg-overlay-scrim"/);
    assert.match(themeSrc, /export const popoverScrimClass = "bg-overlay-scrim-soft"/);
    assert.match(themeSrc, /export function composerShadow\(\): string/);
    assert.match(themeSrc, /stat:\s*"font-mono text-\[12px\] font-medium leading-4 tabular-nums"/);
    assert.match(themeSrc, /codeBlockScroll:\s*"[^"]*\bpt-10\b/);
    assert.match(themeSrc, /code:\s*"[^"]*\bbg-surface-raised\b/);
    assert.doesNotMatch(themeSrc, /bg-gradient-/);

    const selectSrc = await readFile(join(REPO_ROOT, "src/ui/select.tsx"), "utf8");
    assert.match(selectSrc, /backdropClass=\{popoverScrimClass\}/);
    assert.doesNotMatch(selectSrc, /bg-black\/20/);

    const kbdSrc = await readFile(join(REPO_ROOT, "src/ui/kbd.tsx"), "utf8");
    assert.match(kbdSrc, /text-\[12px\][^"]*tabular-nums/);

    const emptySrc = await readFile(join(REPO_ROOT, "src/ui/empty-state.tsx"), "utf8");
    assert.match(emptySrc, /size-12[^"]*rounded-\(--radius-xl\)/);
    assert.match(emptySrc, /text-\[14px\] font-semibold/);

    const switchSrc = await readFile(join(REPO_ROOT, "src/ui/switch.tsx"), "utf8");
    assert.match(switchSrc, /border-border-strong/);
  });
});

describe("Responsive 3-tier workbench layout and self-measuring header density", () => {
  it("resolveWorkbenchLayout switches smoothly between compact, medium, and wide tiers", async () => {
    const mod = await import("../src/header-model.ts");

    for (const width of [390, 740, 820, 899]) {
      assert.deepEqual(mod.resolveWorkbenchLayout(width, "regular"), {
        tier: "compact",
        dockSidebar: false,
        dockInspector: false,
      });
    }
    assert.deepEqual(mod.resolveWorkbenchLayout(1440, "compact"), {
      tier: "compact",
      dockSidebar: false,
      dockInspector: false,
    });

    for (const width of [900, 980, 1199]) {
      assert.deepEqual(mod.resolveWorkbenchLayout(width, "regular"), {
        tier: "medium",
        dockSidebar: true,
        dockInspector: false,
      });
    }

    for (const width of [1200, 1440]) {
      assert.deepEqual(mod.resolveWorkbenchLayout(width, "regular"), {
        tier: "wide",
        dockSidebar: true,
        dockInspector: true,
      });
    }
  });

  it("resolveHeaderDensity adapts header chrome to measured width without collisions", async () => {
    const mod = await import("../src/header-model.ts");

    assert.deepEqual(mod.resolveHeaderDensity(320, false), {
      showWorkspacePrefix: false,
      showTitleMinWidth: false,
      showSeparateFilesButtons: false,
      showDiffText: false,
      showBranchText: false,
    });
    for (const width of [420, 440, 480, 519]) {
      assert.deepEqual(mod.resolveHeaderDensity(width, true), {
        showWorkspacePrefix: false,
        showTitleMinWidth: false,
        showSeparateFilesButtons: false,
        showDiffText: false,
        showBranchText: false,
      });
    }
    assert.deepEqual(mod.resolveHeaderDensity(520, true), {
      showWorkspacePrefix: false,
      showTitleMinWidth: false,
      showSeparateFilesButtons: true,
      showDiffText: false,
      showBranchText: false,
    });
    assert.deepEqual(mod.resolveHeaderDensity(560, true), {
      showWorkspacePrefix: false,
      showTitleMinWidth: true,
      showSeparateFilesButtons: true,
      showDiffText: false,
      showBranchText: false,
    });
    assert.deepEqual(mod.resolveHeaderDensity(620, true), {
      showWorkspacePrefix: false,
      showTitleMinWidth: true,
      showSeparateFilesButtons: true,
      showDiffText: true,
      showBranchText: false,
    });
    assert.deepEqual(mod.resolveHeaderDensity(700, true), {
      showWorkspacePrefix: true,
      showTitleMinWidth: true,
      showSeparateFilesButtons: true,
      showDiffText: true,
      showBranchText: false,
    });
    for (const width of [760, 900, 1280]) {
      assert.deepEqual(mod.resolveHeaderDensity(width, true), {
        showWorkspacePrefix: true,
        showTitleMinWidth: true,
        showSeparateFilesButtons: true,
        showDiffText: true,
        showBranchText: true,
      });
    }
  });

  it("shouldUseCompactTerminalActions accounts for pane width and conditional inline controls", async () => {
    const mod = await import("../src/header-model.ts");

    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 0 }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 560 }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 650 }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 719 }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 720 }), false);

    // Conditional inline buttons raise the width required before expanding the inline toolbar
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 720, hasDockControls: true }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 844, hasDockControls: true }), false);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 760, hasRestartButton: true }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 788, hasRestartButton: true }), false);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 740, hasSettleButton: true }), true);
    assert.equal(mod.shouldUseCompactTerminalActions({ paneWidth: 756, hasSettleButton: true }), false);
    assert.equal(
      mod.shouldUseCompactTerminalActions({
        paneWidth: 960,
        hasFailedExit: true,
        hasRestartButton: true,
        hasSettleButton: true,
        hasDockControls: true,
      }),
      true,
    );
    assert.equal(
      mod.shouldUseCompactTerminalActions({
        paneWidth: 1040,
        hasFailedExit: true,
        hasRestartButton: true,
        hasSettleButton: true,
        hasDockControls: true,
      }),
      false,
    );
  });

  it("wires calibrated overflow paths in TerminalPane, Sidebar, and Inspector", async () => {
    const paneSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8");
    assert.match(paneSrc, /shouldUseCompactTerminalActions/);
    assert.doesNotMatch(paneSrc, /absolute right-full/);

    const sidebarSrc = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.match(sidebarSrc, /resolveCarouselMaxDots/);
    assert.match(sidebarSrc, /onLayout=\{/);

    const inspectorSrc = await readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8");
    assert.match(inspectorSrc, /<Scroll horizontal class="min-w-0 flex-1" contentClass="flex-row items-center">[\s\S]*<Tabs/);
    assert.match(inspectorSrc, /accessibilityLabel="关闭审阅抽屉"/);
  });

  it("computeModalLayout keeps dialog width and total height within viewport bounds across viewports", async () => {
    const mod = await import("../src/header-model.ts");

    const cases = [
      { vw: 360, vh: 600, chromeHeight: 160, preferredTopMargin: 16, preferredScrollMaxHeight: 480 },
      { vw: 390, vh: 660, chromeHeight: 160, preferredTopMargin: 16, preferredScrollMaxHeight: 480 },
      { vw: 390, vh: 844, chromeHeight: 160, preferredTopMargin: 16, preferredScrollMaxHeight: 480 },
      { vw: 640, vh: 420, chromeHeight: 160, preferredTopMargin: 32, preferredScrollMaxHeight: 480 },
      { vw: 740, vh: 680, chromeHeight: 160, preferredTopMargin: 32, preferredScrollMaxHeight: 480 },
      { vw: 980, vh: 640, chromeHeight: 160, preferredTopMargin: 32, preferredScrollMaxHeight: 480 },
      { vw: 1440, vh: 900, chromeHeight: 188, preferredTopMargin: 32, preferredScrollMaxHeight: 600 },
      { vw: 1920, vh: 1080, chromeHeight: 188, preferredTopMargin: 32, preferredScrollMaxHeight: 600 },
    ];

    for (const c of cases) {
      const layout = mod.computeModalLayout(c.vw, c.vh, {
        preferredMaxWidth: 540,
        preferredTopMargin: c.preferredTopMargin,
        preferredScrollMaxHeight: c.preferredScrollMaxHeight,
        chromeHeight: c.chromeHeight,
      });
      const expectedHorizontalMargin = c.vw < 640 ? 10 : 16;
      assert.ok(
        layout.dialogWidth + expectedHorizontalMargin * 2 <= c.vw,
        `dialogWidth ${layout.dialogWidth} exceeds viewport width ${c.vw}`,
      );
      assert.ok(
        layout.marginTop + c.chromeHeight + layout.scrollMaxHeight + layout.marginBottom <= c.vh,
        `modal height (${layout.marginTop} + ${c.chromeHeight} + ${layout.scrollMaxHeight} + ${layout.marginBottom}) exceeds vh=${c.vh}`,
      );
      assert.ok(layout.cardMaxHeight <= c.vh - layout.marginTop - layout.marginBottom);
      assert.ok(layout.scrollMaxHeight >= 120);
    }
  });

  it("wires computeModalLayout and viewportHeight into all dialog components", async () => {
    const dialogFiles = [
      "src/components/NewThreadDialog.tsx",
      "src/components/ProjectDialog.tsx",
      "src/components/PendingBoardDialog.tsx",
      "src/components/ShortcutsDialog.tsx",
      "src/components/Dialogs.tsx",
      "src/components/CommandPalette.tsx",
      "src/components/QuickOpenDialog.tsx",
    ];
    for (const rel of dialogFiles) {
      const src = await readFile(join(REPO_ROOT, rel), "utf8");
      assert.match(src, /computeModalLayout/, `${rel} should use computeModalLayout`);
      assert.match(src, /viewportHeight/, `${rel} should read viewportHeight`);
    }
  });
});

describe("Claude independent theme preset & WCAG AA contrast", () => {
  it("keeps src/theme-presets.ts pure TypeScript with 100% nsh.json token key parity", async () => {
    const presetSrc = await readFile(join(REPO_ROOT, "src/theme-presets.ts"), "utf8");
    assert.doesNotMatch(presetSrc, /from\s+["']nsh/);

    const mod = await import("../src/theme-presets.ts");
    const nshConfig = JSON.parse(await readFile(join(REPO_ROOT, "nsh.json"), "utf8"));

    assert.equal(mod.normalizeThemePreset("claude"), "claude");
    assert.equal(mod.normalizeThemePreset("default"), "default");
    assert.equal(mod.normalizeThemePreset("unknown"), "default");
    assert.equal(mod.resolveRuntimeTheme("default"), null);
    assert.equal(mod.resolveRuntimeTheme("claude"), mod.CLAUDE_THEME);
    assert.deepEqual(
      mod.THEME_PRESETS.map((p) => p.id),
      ["default", "claude"],
    );

    for (const section of ["theme", "light", "dark"]) {
      const expectedKeys = Object.keys(nshConfig.theme.cssVars[section]).sort();
      const actualKeys = Object.keys(mod.CLAUDE_THEME.cssVars[section]).sort();
      assert.deepEqual(actualKeys, expectedKeys, `Token key mismatch in CLAUDE_THEME.cssVars.${section}`);
      for (const key of actualKeys) {
        assert.equal(typeof mod.CLAUDE_THEME.cssVars[section][key], "string");
      }
    }
  });

  it("satisfies WCAG AA contrast across Claude Light and Claude Dark palettes", async () => {
    const { CLAUDE_THEME } = await import("../src/theme-presets.ts");
    for (const [mode, palette] of [
      ["light", CLAUDE_THEME.cssVars.light],
      ["dark", CLAUDE_THEME.cssVars.dark],
    ]) {
      assert.ok(contrastRatio(palette.foreground, palette.background) >= 7, `${mode} foreground/background < 7:1`);
      assert.ok(contrastRatio(palette.foreground, palette.card) >= 7, `${mode} foreground/card < 7:1`);
      assert.ok(contrastRatio(palette.foreground, palette.sidebar) >= 7, `${mode} foreground/sidebar < 7:1`);
      assert.ok(contrastRatio(palette.foreground, palette["surface-composer"]) >= 7, `${mode} foreground/surface-composer < 7:1`);
      assert.ok(contrastRatio(palette["muted-foreground"], palette.background) >= 4.5, `${mode} muted/background < 4.5:1`);
      assert.ok(contrastRatio(palette["muted-foreground"], palette.card) >= 4.5, `${mode} muted/card < 4.5:1`);
      assert.ok(contrastRatio(palette["dim-foreground"], palette.background) >= 4.5, `${mode} dim/background < 4.5:1`);
      assert.ok(contrastRatio(palette["primary-foreground"], palette.primary) >= 4.5, `${mode} primary-fg/primary < 4.5:1`);
      assert.ok(contrastRatio(palette["accent-text"], palette.background) >= 4.5, `${mode} accent-text/background < 4.5:1`);
      assert.ok(contrastRatio(palette["accent-text"], palette["primary-soft"]) >= 4.5, `${mode} accent-text/primary-soft < 4.5:1`);
      assert.ok(contrastRatio(palette["accent-text"], palette["surface-soft"]) >= 4.5, `${mode} accent-text/surface-soft < 4.5:1`);
      assert.ok(contrastRatio(palette["danger-foreground"], palette.background) >= 4.5, `${mode} danger/background < 4.5:1`);
      assert.ok(contrastRatio(palette["danger-foreground"], palette["danger-soft"]) >= 4.5, `${mode} danger/danger-soft < 4.5:1`);
      assert.ok(contrastRatio(palette["terminal-fg"], palette["terminal-bg"]) >= 7, `${mode} terminal < 7:1`);
    }
  });

  it("wires runtime setTheme preset switching and persistence cleanly without design guardrail violations", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    const themeSrc = await readFile(join(REPO_ROOT, "src/theme.ts"), "utf8");
    const generalSrc = await readFile(join(REPO_ROOT, "src/components/settings/GeneralSettings.tsx"), "utf8");
    const headerSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    const paletteSrc = await readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8");

    assert.match(themeSrc, /setTheme\(resolveRuntimeTheme\(/);
    assert.match(storeSrc, /syncRuntimeThemePreset\(/);
    assert.doesNotMatch(storeSrc, /if\s*\(\s*nextPreset\s*!==\s*"default"\s*\)\s*setTheme\(/);
    assert.match(storeSrc, /THEME_PRESET_STORAGE_KEY/);
    assert.match(generalSrc, /applyThemePreset/);
    assert.match(generalSrc, /配色方案/);
    assert.match(headerSrc, /id:\s*"theme-preset"/);
    assert.match(headerSrc, /id:\s*"preset-claude"/);
    assert.match(paletteSrc, /id:\s*"theme-preset:claude"/);

    for (const [name, src] of [
      ["GeneralSettings.tsx", generalSrc],
      ["CenterHeader.tsx", headerSrc],
      ["CommandPalette.tsx", paletteSrc],
    ]) {
      assert.equal(/\btext-primary(?!-foreground)\b/.test(src), false, `${name} must not use bare text-primary`);
      assert.doesNotMatch(src, /bg-gradient-/, `${name} must not use gradients`);
    }
  });

  it("centralizes reactiveToken and syncRuntimeThemePreset so icons, emblems, shadows, and diffs update in the same render pass", async () => {
    const nshRuntime = await import("nsh");
    const nshConfig = JSON.parse(await readFile(join(REPO_ROOT, "nsh.json"), "utf8"));
    const { CLAUDE_THEME } = await import("../src/theme-presets.ts");
    const themeMod = await import("../src/theme.ts");

    nshRuntime.__configureDefaultThemePalette(nshConfig.theme.cssVars);
    nshRuntime.__clearSetThemeCalls();
    nshRuntime.setColorScheme("light");
    themeMod.syncRuntimeThemePreset("default");
    nshRuntime.__clearSetThemeCalls();

    const observed = [];
    const dispose = nshRuntime.effect(() => {
      observed.push({
        preset: themeMod.themePreset(),
        scheme: nshRuntime.colorScheme(),
        accent: themeMod.reactiveToken("accent-text"),
        diffAdded: themeMod.reactiveToken("diff-line-added"),
        diffWordDeleted: themeMod.reactiveToken("diff-word-deleted"),
        shadow: themeMod.cardShadow(),
      });
    });

    try {
      assert.equal(observed.length, 1);
      assert.equal(observed.at(-1).preset, "default");
      assert.equal(observed.at(-1).accent, nshConfig.theme.cssVars.light["accent-text"]);
      assert.equal(observed.at(-1).diffAdded, nshConfig.theme.cssVars.light["diff-line-added"]);
      assert.equal(observed.at(-1).diffWordDeleted, nshConfig.theme.cssVars.light["diff-word-deleted"]);
      assert.ok(observed.at(-1).shadow.includes(nshConfig.theme.cssVars.light["shadow-color"]));

      // Default -> Claude (light): setTheme(CLAUDE_THEME) must finish before reactiveToken() re-evaluates
      themeMod.syncRuntimeThemePreset("claude");
      assert.equal(observed.length, 2);
      assert.equal(observed.at(-1).preset, "claude");
      assert.equal(observed.at(-1).accent, CLAUDE_THEME.cssVars.light["accent-text"]);
      assert.equal(observed.at(-1).diffAdded, CLAUDE_THEME.cssVars.light["diff-line-added"]);
      assert.equal(observed.at(-1).diffWordDeleted, CLAUDE_THEME.cssVars.light["diff-word-deleted"]);
      assert.ok(observed.at(-1).shadow.includes(CLAUDE_THEME.cssVars.light["shadow-color"]));
      assert.equal(nshRuntime.__getSetThemeCalls().at(-1), CLAUDE_THEME);

      // Switch light -> dark while in Claude
      nshRuntime.setColorScheme("dark");
      assert.equal(observed.length, 3);
      assert.equal(observed.at(-1).accent, CLAUDE_THEME.cssVars.dark["accent-text"]);
      assert.equal(observed.at(-1).diffAdded, CLAUDE_THEME.cssVars.dark["diff-line-added"]);
      assert.equal(observed.at(-1).diffWordDeleted, CLAUDE_THEME.cssVars.dark["diff-word-deleted"]);

      // Claude -> Default (dark): must call setTheme(null) before notifying subscribers
      themeMod.syncRuntimeThemePreset("default");
      assert.equal(observed.length, 4);
      assert.equal(observed.at(-1).preset, "default");
      assert.equal(observed.at(-1).accent, nshConfig.theme.cssVars.dark["accent-text"]);
      assert.equal(observed.at(-1).diffAdded, nshConfig.theme.cssVars.dark["diff-line-added"]);
      assert.equal(observed.at(-1).diffWordDeleted, nshConfig.theme.cssVars.dark["diff-word-deleted"]);
      assert.equal(nshRuntime.__getSetThemeCalls().at(-1), null);

      // Simulate runtime Claude override active while themePreset() is already "default":
      // hydrating "default" must still call setTheme(null) and notify reactive token consumers.
      nshRuntime.setTheme(CLAUDE_THEME);
      nshRuntime.__clearSetThemeCalls();
      themeMod.syncRuntimeThemePreset("default");
      assert.equal(observed.length, 5);
      assert.deepEqual(nshRuntime.__getSetThemeCalls(), [null]);
      assert.equal(observed.at(-1).accent, nshConfig.theme.cssVars.dark["accent-text"]);
    } finally {
      dispose();
    }
  });

  it("enforces zero hardcoded RGBA diff colors, zero store imports in src/ui and src/theme.ts, and zero bare token() calls", async () => {
    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.doesNotMatch(changesSrc, /rgba\(/, "ChangesTab.tsx must not contain hardcoded rgba() diff colors");
    for (const diffToken of [
      "diff-line-added",
      "diff-word-added",
      "diff-indicator-added",
      "diff-word-deleted",
    ]) {
      assert.ok(changesSrc.includes(`reactiveToken("${diffToken}")`), `ChangesTab.tsx should read ${diffToken} via reactiveToken()`);
    }

    const themeSrc = await readFile(join(REPO_ROOT, "src/theme.ts"), "utf8");
    assert.doesNotMatch(themeSrc, /from\s+["']\.\/store["']/, "src/theme.ts must not import from src/store.ts");

    const uiEntries = await readdir(join(REPO_ROOT, "src/ui"), { withFileTypes: true });
    for (const entry of uiEntries) {
      if (!entry.isFile() || (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx"))) continue;
      const src = await readFile(join(REPO_ROOT, "src/ui", entry.name), "utf8");
      assert.doesNotMatch(src, /from\s+["']\.\.\/store["']/, `src/ui/${entry.name} must not import from src/store.ts`);
      assert.doesNotMatch(src, /\btoken\(/, `src/ui/${entry.name} must not call bare token()`);
    }

    const emblemsSrc = await readFile(join(REPO_ROOT, "src/ui/animated-emblems.tsx"), "utf8");
    assert.match(emblemsSrc, /import\s+\{\s*reactiveToken\s*\}\s+from\s+["']\.\.\/theme["']/);

    const iconSrc = await readFile(join(REPO_ROOT, "src/ui/icon.tsx"), "utf8");
    assert.match(iconSrc, /import\s+\{\s*reactiveToken\s*\}\s+from\s+["']\.\.\/theme["']/);
  });
});

describe("Lifted draft stores and discard confirmation guards", () => {
  it("protects dirty file edits on Cancel, Back, file switch, openWorkspaceFileAtLine, and suppresses duplicate dialogs", async () => {
    const nsh = await import("nsh");
    const nshBase = await import("nsh/base");
    const store = await import("../src/store.ts");
    const review = await import("../src/review-store.ts");

    const prevRpc = store.client.rpc;
    const dialogs = [];
    let nextDialogAction = "stay";
    let deferredDialog;

    nshBase.__setAlertDialogHandler(async (options) => {
      dialogs.push(options);
      if (deferredDialog) {
        return await deferredDialog.promise;
      }
      return { action: nextDialogAction };
    });

    try {
      store.connectionState.set("online");
      store.workspace.set("/tmp/ws-draft-guard");
      store.activeSessionId.set("sess-dg-1");
      review.resetFilesForSession();

      store.client.rpc = async (method, params) => {
        if (method === "readWorkspaceFile") {
          const p = params?.path ?? "a.ts";
          return {
            path: p,
            sizeBytes: 20,
            content: `content-of-${p}\n`,
            truncated: false,
            binary: false,
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      };

      assert.equal(await review.openWorkspaceFile("a.ts"), true);
      assert.equal(review.filePreview()?.path, "a.ts");
      assert.equal(review.fileEditing(), false);
      assert.equal(review.fileEditorDirty(), false);

      // Start editing without changing content: Cancel should not prompt.
      review.startEditingWorkspaceFile();
      assert.equal(review.fileEditing(), true);
      assert.equal(review.fileEditorDirty(), false);
      assert.equal(await review.requestCancelFileEdit(), true);
      assert.equal(dialogs.length, 0);
      assert.equal(review.fileEditing(), false);

      // Make dirty edits.
      review.startEditingWorkspaceFile();
      review.updateFileEditDraft("unsaved-edit-a");
      assert.equal(review.fileEditorDirty(), true);

      // 1. Cancel with "stay" preserves draft.
      nextDialogAction = "stay";
      assert.equal(await review.requestCancelFileEdit(), false);
      assert.equal(dialogs.length, 1);
      assert.equal(review.fileEditing(), true);
      assert.equal(review.fileEditDraft(), "unsaved-edit-a");

      // 2. Back with "stay" preserves preview & draft.
      assert.equal(await review.requestCloseFilePreview(), false);
      assert.equal(dialogs.length, 2);
      assert.equal(review.filePreview()?.path, "a.ts");
      assert.equal(review.fileEditDraft(), "unsaved-edit-a");

      // 3. Opening a different file via openWorkspaceFile with "stay" keeps a.ts and its draft.
      assert.equal(await review.openWorkspaceFile("b.ts"), false);
      assert.equal(dialogs.length, 3);
      assert.equal(review.selectedFilePath(), "a.ts");
      assert.equal(review.filePreview()?.path, "a.ts");
      assert.equal(review.fileEditDraft(), "unsaved-edit-a");

      // 4. External navigation via openWorkspaceFileAtLine("b.ts", 42) with "stay" does not clobber pendingJumpLine or draft.
      review.pendingJumpLine.set(undefined);
      assert.equal(await review.openWorkspaceFileAtLine("b.ts", 42), false);
      assert.equal(dialogs.length, 4);
      assert.equal(review.selectedFilePath(), "a.ts");
      assert.equal(review.pendingJumpLine(), undefined);
      assert.equal(review.fileEditDraft(), "unsaved-edit-a");

      // 5. Jumping to a line in the SAME file while editing preserves draft without prompting.
      assert.equal(await review.openWorkspaceFileAtLine("a.ts", 7), true);
      assert.equal(dialogs.length, 4);
      assert.equal(review.pendingJumpLine(), 7);
      assert.equal(review.fileEditDraft(), "unsaved-edit-a");

      // 6. Concurrent destructive triggers open only ONE dialog.
      let resolveDeferred;
      deferredDialog = { promise: new Promise((r) => { resolveDeferred = r; }) };
      const first = review.requestCancelFileEdit();
      const second = review.openWorkspaceFile("b.ts");
      assert.equal(dialogs.length, 5, "duplicate confirmation dialog must be prevented");
      assert.equal(await second, false);
      resolveDeferred({ action: "stay" });
      assert.equal(await first, false);
      deferredDialog = undefined;

      // 7. Confirming "discard" on openWorkspaceFileAtLine switches cleanly to b.ts and resets edit state.
      nextDialogAction = "discard";
      assert.equal(await review.openWorkspaceFileAtLine("b.ts", 12), true);
      assert.equal(dialogs.length, 6);
      assert.equal(review.selectedFilePath(), "b.ts");
      assert.equal(review.filePreview()?.path, "b.ts");
      assert.equal(review.filePreview()?.content, "content-of-b.ts\n");
      assert.equal(review.fileEditing(), false);
      assert.equal(review.fileEditorDirty(), false);
      assert.equal(review.pendingJumpLine(), 12);

      // 8. Session switch within same repo preserves dirty draft; different repo clears it cleanly.
      review.startEditingWorkspaceFile();
      review.updateFileEditDraft("unsaved-edit-b");
      assert.equal(review.fileEditorDirty(), true);
      store.activeSessionId.set("sess-dg-2");
      review.resetFilesForSession();
      assert.equal(review.fileEditing(), true);
      assert.equal(review.fileEditDraft(), "unsaved-edit-b");

      nsh.batch(() => {
        store.workspace.set("/tmp/ws-other-repo");
        store.activeSessionId.set("sess-dg-other");
      });
      review.resetFilesForSession();
      assert.equal(review.filePreview(), undefined);
      assert.equal(review.fileEditing(), false);
      assert.equal(review.fileEditDraft(), "");
      assert.equal(review.fileEditorDirty(), false);
    } finally {
      nshBase.__setAlertDialogHandler(async () => ({ action: "discard" }));
      store.client.rpc = prevRpc;
      review.resetFilesForSession();
    }
  });

  it("persists super-agent drafts across refreshes and profile saves, and guards requestCloseSettings", async () => {
    const nshBase = await import("nsh/base");
    const store = await import("../src/store.ts");
    const settingsMod = await import("../src/settings/index.ts");

    const prevRpc = store.client.rpc;
    const dialogs = [];
    let nextDialogAction = "stay";
    nshBase.__setAlertDialogHandler(async (options) => {
      dialogs.push(options);
      return { action: nextDialogAction };
    });

    const baseSettings = {
      baseUrl: "https://api.example.com/v1",
      model: "gpt-test",
      theme: "system",
      defaultPermission: "workspace",
      requestTimeoutMs: 60000,
      contextBudgetChars: 100000,
      hasApiKey: true,
      isConfigured: true,
      agentProfiles: [],
      superAgent: {
        enabled: false,
        workspace: "/tmp/repo-sa",
        routerProfileId: "router-1",
        workerProfileId: "worker-1",
        maxWorkers: 2,
        workItems: { backend: "local" },
        github: { login: "octocat", repos: ["org/repo"], webhook: { port: 8787 }, hasWebhookSecret: true },
        board: { url: "", projectId: "", accountable: "", hasToken: false },
      },
    };

    try {
      store.connectionState.set("online");
      store.workspace.set("/tmp/repo-sa");
      store.settingsOpen.set(true);
      store.coreSettings.set(baseSettings);

      store.client.rpc = async (method, params) => {
        if (method === "getSettings") {
          return {
            ...baseSettings,
            superAgent: { ...baseSettings.superAgent, maxWorkers: 4 },
          };
        }
        if (method === "updateSettings") {
          const input = params?.input;
          if (input?.agent?.type === "save") {
            return {
              ...baseSettings,
              agentProfiles: [{ ...input.agent.profile, revision: 1 }],
            };
          }
          if (input?.agent?.type === "remove") {
            return {
              ...baseSettings,
              agentProfiles: [],
            };
          }
          if (input?.settings?.superAgent) {
            return {
              ...baseSettings,
              superAgent: {
                ...baseSettings.superAgent,
                ...input.settings.superAgent,
                github: {
                  ...baseSettings.superAgent.github,
                  ...input.settings.superAgent.github,
                  hasWebhookSecret: true,
                },
              },
            };
          }
        }
        if (method === "listModels") return [];
        if (method === "listProviderPresets") return [];
        throw new Error(`Unexpected RPC: ${method}`);
      };

      settingsMod.seedSettingsFormsFromCache();
      assert.equal(settingsMod.superAgentLoaded(), true);
      assert.equal(settingsMod.superAgentDirty(), false);
      assert.equal(settingsMod.superAgentDraft().githubLogin, "octocat");

      // Edit super-agent config fields including write-only secret.
      settingsMod.updateSuperAgentDraft({
        enabled: true,
        githubLogin: "edited-user",
        webhookSecret: "top-secret-value",
        boardToken: "board-secret-token",
      });
      assert.equal(settingsMod.superAgentConfigDirty(), true);
      assert.equal(settingsMod.superAgentDirty(), true);

      // Refreshing settings (prepareSettingsPage) must NOT overwrite dirty super-agent config fields.
      await settingsMod.prepareSettingsPage();
      assert.equal(settingsMod.superAgentDraft().enabled, true);
      assert.equal(settingsMod.superAgentDraft().githubLogin, "edited-user");
      assert.equal(settingsMod.superAgentDraft().webhookSecret, "top-secret-value");
      assert.equal(settingsMod.superAgentDraft().boardToken, "board-secret-token");

      // Saving an agent profile must NOT overwrite dirty super-agent config fields.
      settingsMod.toggleAgentProfileDraft();
      settingsMod.updateAgentProfileDraft({
        id: "reviewer",
        name: "Reviewer",
        description: "Code reviewer",
        instructions: "Review carefully",
      });
      assert.equal(settingsMod.agentProfileDirty(), true);
      assert.equal(
        await settingsMod.saveAgentProfile({
          id: "reviewer",
          name: "Reviewer",
          description: "Code reviewer",
          whenToUse: "Code reviewer",
          instructions: "Review carefully",
          isolation: "worktree",
          permission: "workspace",
        }),
        true,
      );
      assert.equal(settingsMod.agentProfileDirty(), false);
      assert.equal(settingsMod.superAgentDraft().githubLogin, "edited-user");
      assert.equal(settingsMod.superAgentDraft().webhookSecret, "top-secret-value");

      // Removing an agent profile must NOT overwrite dirty super-agent config fields.
      assert.equal(await settingsMod.removeAgentProfile("reviewer"), true);
      assert.equal(settingsMod.superAgentDraft().githubLogin, "edited-user");
      assert.equal(settingsMod.superAgentDraft().boardToken, "board-secret-token");

      // requestCloseSettings prompts when super-agent draft is dirty; "stay" keeps settings open and draft intact.
      nextDialogAction = "stay";
      await settingsMod.requestCloseSettings();
      assert.equal(dialogs.length, 1);
      assert.equal(store.settingsOpen(), true);
      assert.equal(settingsMod.superAgentDraft().githubLogin, "edited-user");
      assert.equal(settingsMod.superAgentDraft().webhookSecret, "top-secret-value");

      // Confirmed discard resets all super-agent fields including write-only secrets & profile draft, and closes Settings.
      settingsMod.toggleAgentProfileDraft();
      settingsMod.updateAgentProfileDraft({ id: "temp-role", name: "Temp" });
      nextDialogAction = "discard";
      await settingsMod.requestCloseSettings();
      assert.equal(dialogs.length, 2);
      assert.equal(store.settingsOpen(), false);
      assert.equal(settingsMod.superAgentDirty(), false);
      assert.equal(settingsMod.superAgentDraft().githubLogin, "octocat");
      assert.equal(settingsMod.superAgentDraft().webhookSecret, "");
      assert.equal(settingsMod.superAgentDraft().boardToken, "");
      assert.equal(settingsMod.agentProfileDraft().open, false);
      assert.equal(settingsMod.agentProfileDraft().id, "");

      // Write-only secret alone marks superAgentDirty and triggers requestCloseSettings confirmation.
      store.settingsOpen.set(true);
      settingsMod.updateSuperAgentDraft({ webhookSecret: "only-secret" });
      assert.equal(settingsMod.superAgentDirty(), true);
      nextDialogAction = "discard";
      await settingsMod.requestCloseSettings();
      assert.equal(dialogs.length, 3);
      assert.equal(store.settingsOpen(), false);
      assert.equal(settingsMod.superAgentDraft().webhookSecret, "");
      assert.equal(settingsMod.superAgentDirty(), false);
    } finally {
      nshBase.__setAlertDialogHandler(async () => ({ action: "discard" }));
      store.client.rpc = prevRpc;
      settingsMod.resetSuperAgentDraft();
      store.settingsOpen.set(false);
    }
  });

  it("wires lifted draft stores cleanly in FilesTab.tsx, QuickOpenDialog.tsx, and SuperAgentSettings.tsx", async () => {
    const filesTabSrc = await readFile(join(REPO_ROOT, "src/components/review/FilesTab.tsx"), "utf8");
    const quickOpenSrc = await readFile(join(REPO_ROOT, "src/components/QuickOpenDialog.tsx"), "utf8");
    const superAgentSrc = await readFile(join(REPO_ROOT, "src/components/settings/SuperAgentSettings.tsx"), "utf8");

    assert.doesNotMatch(filesTabSrc, /const editing = signal\(/);
    assert.doesNotMatch(filesTabSrc, /const editDraft = signal\(/);
    assert.doesNotMatch(filesTabSrc, /\bediting\s*\(/);
    assert.doesNotMatch(filesTabSrc, /\beditDraft\s*\(/);
    assert.match(filesTabSrc, /requestCloseFilePreview/);
    assert.match(filesTabSrc, /requestCancelFileEdit/);
    assert.match(filesTabSrc, /fileEditorDirty/);
    assert.match(quickOpenSrc, /openWorkspaceFile\(relPath\)\.then\(\(opened\) =>/);

    assert.doesNotMatch(superAgentSrc, /effect\(\(\) => \{\s*const sa = coreSettings\(\)\?\.superAgent;/);
    assert.match(superAgentSrc, /superAgentDraft\(\)/);
    assert.match(superAgentSrc, /agentProfileDraft\(\)/);
    assert.match(superAgentSrc, /updateSuperAgentDraft/);
    assert.match(superAgentSrc, /saveSuperAgentConfig/);
  });
});

describe("Decouple tool-loop refreshes and coalesce session summary updates", () => {
  function makeSummary(id, index, overrides = {}) {
    return {
      version: 1,
      id,
      title: `Session ${index}`,
      workspace: "/tmp/repo",
      model: "gpt-test",
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: `2026-12-20T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
      status: "idle",
      ...overrides,
    };
  }

  function makePage(id, overrides = {}) {
    const messages = overrides.messages ?? [
      { role: "user", content: "Run tools" },
    ];
    return {
      snapshot: {
        version: 1,
        id,
        title: overrides.title ?? `Session ${id}`,
        workspace: "/tmp/repo",
        model: overrides.model ?? "gpt-test",
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: overrides.updatedAt ?? "2026-12-20T00:01:00.000Z",
        status: overrides.status ?? "running",
        messages,
        events: overrides.events ?? [],
      },
      page: {
        messageOffset: 0,
        eventOffset: 0,
        messageEnd: messages.length,
        eventEnd: (overrides.events ?? []).length,
        totalMessages: messages.length,
        firstTurn: 0,
        hasMore: false,
      },
    };
  }

  async function flushMicrotasks(rounds = 6) {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  }

  it("updates runStates immediately on tool_started without scheduling refreshSession, reconciles on tool_finished, and defers overlapping fetchSessionPage calls", async (t) => {
    const store = await import("../src/store.ts");
    const prevRpc = store.client.rpc;
    const prevSessions = store.sessions();
    const prevActive = store.activeSessionId();
    const prevConn = store.connectionState();
    const prevRunStates = store.runStates();
    const prevSnapshots = store.snapshots();
    const prevQueues = store.inputQueues();

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const rpcCalls = [];
    let pendingResolvers = [];
    let toolOutputCount = 0;

    try {
      store.__storeRefreshInternals.resetTimers();
      store.connectionState.set("online");
      store.sessions.set([makeSummary("s-active", 1, { status: "running" })]);
      store.activeSessionId.set("s-active");
      store.runStates.set({});
      store.snapshots.set({});
      store.inputQueues.set({});

      store.client.rpc = async (method, params) => {
        rpcCalls.push({ method, params });
        if (method === "getSessionPage") {
          toolOutputCount += 1;
          const count = toolOutputCount;
          if (pendingResolvers.length > 0 || deferMode) {
            return await new Promise((resolve) => {
              pendingResolvers.push(() =>
                resolve(
                  makePage("s-active", {
                    status: "running",
                    updatedAt: `2026-12-20T00:02:0${count}.000Z`,
                    messages: [
                      { role: "user", content: "Run tools" },
                      { role: "tool", content: `tool output #${count}` },
                    ],
                  }),
                ),
              );
            });
          }
          return makePage("s-active", {
            status: "running",
            updatedAt: `2026-12-20T00:02:0${count}.000Z`,
            messages: [
              { role: "user", content: "Run tools" },
              { role: "tool", content: `tool output #${count}` },
            ],
          });
        }
        return null;
      };
      let deferMode = false;

      // 1. tool_started updates runStates immediately without scheduling refreshSession.
      store.ingestHostEvents([
        {
          runId: "run-1",
          event: {
            type: "tool_started",
            sessionId: "s-active",
            timestamp: "2026-12-20T00:01:01.000Z",
            call: {
              id: "call-1",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"src/store.ts"}' },
            },
          },
        },
      ]);

      const runAfterStart = store.runStates()["s-active"];
      assert.equal(runAfterStart?.currentTool, "read_file");
      assert.equal(runAfterStart?.currentToolTarget, "src/store.ts");
      assert.match(runAfterStart?.activity ?? "", /src\/store\.ts/);

      t.mock.timers.tick(1000);
      await flushMicrotasks();
      assert.equal(
        rpcCalls.filter((c) => c.method === "getSessionPage").length,
        0,
        "tool_started must not schedule refreshSession / getSessionPage",
      );

      // 2. tool_finished schedules coalesced refreshSession and reconciles persisted output.
      store.ingestHostEvents([
        {
          runId: "run-1",
          event: {
            type: "tool_finished",
            sessionId: "s-active",
            timestamp: "2026-12-20T00:01:02.000Z",
            result: { isError: false },
          },
        },
      ]);
      assert.equal(store.runStates()["s-active"]?.currentTool, undefined);
      assert.equal(store.runStates()["s-active"]?.activity, "工具执行完成");

      t.mock.timers.tick(store.__storeRefreshInternals.SESSION_REFRESH_COALESCE_MS);
      await flushMicrotasks();
      assert.equal(rpcCalls.filter((c) => c.method === "getSessionPage").length, 1);
      assert.equal(store.snapshots()["s-active"]?.messages.at(-1)?.content, "tool output #1");

      // 3. While a refresh is in flight, subsequent tool_finished events defer instead of overlapping.
      deferMode = true;
      store.ingestHostEvents([
        {
          runId: "run-1",
          event: {
            type: "tool_finished",
            sessionId: "s-active",
            timestamp: "2026-12-20T00:01:03.000Z",
            result: { isError: false },
          },
        },
      ]);
      t.mock.timers.tick(store.__storeRefreshInternals.SESSION_REFRESH_COALESCE_MS);
      await flushMicrotasks();
      assert.equal(rpcCalls.filter((c) => c.method === "getSessionPage").length, 2);
      assert.equal(pendingResolvers.length, 1);

      // Emit two more tool_finished events while request #2 is still in flight.
      store.ingestHostEvents([
        {
          runId: "run-1",
          event: {
            type: "tool_finished",
            sessionId: "s-active",
            timestamp: "2026-12-20T00:01:04.000Z",
            result: { isError: false },
          },
        },
      ]);
      t.mock.timers.tick(1000);
      await flushMicrotasks();
      assert.equal(
        rpcCalls.filter((c) => c.method === "getSessionPage").length,
        2,
        "must not fire overlapping getSessionPage while a refresh for the same session is in flight",
      );

      // Resolve in-flight request #2 -> deferred coalesced refresh fires after coalesce window.
      deferMode = false;
      const resolveInFlight = pendingResolvers.shift();
      resolveInFlight();
      await flushMicrotasks();
      assert.equal(rpcCalls.filter((c) => c.method === "getSessionPage").length, 2);

      t.mock.timers.tick(store.__storeRefreshInternals.SESSION_REFRESH_COALESCE_MS);
      await flushMicrotasks();
      assert.equal(rpcCalls.filter((c) => c.method === "getSessionPage").length, 3);
      assert.equal(store.snapshots()["s-active"]?.messages.at(-1)?.content, "tool output #3");
    } finally {
      store.__storeRefreshInternals.resetTimers();
      t.mock.timers.reset();
      store.client.rpc = prevRpc;
      store.sessions.set(prevSessions);
      store.activeSessionId.set(prevActive);
      store.connectionState.set(prevConn);
      store.runStates.set(prevRunStates);
      store.snapshots.set(prevSnapshots);
      store.inputQueues.set(prevQueues);
    }
  });

  it("gates refreshInputQueue to explicit queue mutations, session selection, run start/finish, and non-empty queues", async (t) => {
    const store = await import("../src/store.ts");
    const prevRpc = store.client.rpc;
    const prevSessions = store.sessions();
    const prevActive = store.activeSessionId();
    const prevConn = store.connectionState();
    const prevRunStates = store.runStates();
    const prevSnapshots = store.snapshots();
    const prevQueues = store.inputQueues();
    const prevComposerText = store.composerText();

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const listInputsCalls = [];
    let serverQueue = [];

    try {
      store.__storeRefreshInternals.resetTimers();
      store.connectionState.set("online");
      store.sessions.set([
        makeSummary("s-q1", 1, { status: "running" }),
        makeSummary("s-q2", 2, { status: "idle" }),
      ]);
      store.activeSessionId.set("s-q1");
      store.runStates.set({ "s-q1": { status: "running", streamingText: "", streamingReasoning: "" } });
      store.snapshots.set({});
      store.inputQueues.set({});

      store.client.rpc = async (method, params) => {
        if (method === "getSessionPage") {
          return makePage(params.sessionId, { status: "running" });
        }
        if (method === "listInputs") {
          listInputsCalls.push(params.sessionId);
          return { sessionId: params.sessionId, items: serverQueue.slice() };
        }
        if (method === "enqueueInput") {
          serverQueue = [
            ...serverQueue,
            { inputId: params.input.inputId, input: params.input.input },
          ];
          return serverQueue.at(-1);
        }
        if (method === "cancelInput") {
          serverQueue = serverQueue.filter((item) => item.inputId !== params.inputId);
          return true;
        }
        if (method === "listSessions") {
          return store.sessions();
        }
        return null;
      };

      // 1. Tool refresh with empty queue -> ZERO listInputs calls.
      store.ingestHostEvents([
        {
          runId: "run-q",
          event: {
            type: "tool_finished",
            sessionId: "s-q1",
            timestamp: "2026-12-20T00:05:01.000Z",
            result: { isError: false },
          },
        },
      ]);
      t.mock.timers.tick(store.__storeRefreshInternals.SESSION_REFRESH_COALESCE_MS);
      await flushMicrotasks();
      assert.equal(listInputsCalls.length, 0, "empty queue must not trigger listInputs on tool refresh");

      // 2. Explicit queue mutation (enqueueActive) -> triggers listInputs and populates inputQueues.
      store.composerText.set("follow up prompt");
      await store.enqueueActive();
      assert.equal(listInputsCalls.length, 1);
      assert.equal(store.inputQueues()["s-q1"]?.items.length, 1);

      // 3. Tool refresh when queue already has items -> triggers listInputs to keep queue fresh.
      store.ingestHostEvents([
        {
          runId: "run-q",
          event: {
            type: "tool_finished",
            sessionId: "s-q1",
            timestamp: "2026-12-20T00:05:02.000Z",
            result: { isError: false },
          },
        },
      ]);
      t.mock.timers.tick(store.__storeRefreshInternals.SESSION_REFRESH_COALESCE_MS);
      await flushMicrotasks();
      assert.equal(listInputsCalls.length, 2, "non-empty queue must refresh via listInputs on tool refresh");

      // 4. Explicit cancel mutation -> triggers listInputs and empties queue.
      const inputId = store.inputQueues()["s-q1"].items[0].inputId;
      await store.cancelQueuedInput("s-q1", inputId);
      assert.equal(listInputsCalls.length, 3);
      assert.equal(store.inputQueues()["s-q1"]?.items.length, 0);

      // 5. run_started and run_finished -> trigger listInputs for active session.
      store.ingestHostEvents([
        {
          runId: "run-q2",
          event: {
            type: "run_started",
            sessionId: "s-q1",
            timestamp: "2026-12-20T00:05:03.000Z",
          },
        },
      ]);
      await flushMicrotasks();
      assert.equal(listInputsCalls.length, 4, "run_started must refresh input queue for active session");

      store.ingestHostEvents([
        {
          runId: "run-q2",
          event: {
            type: "run_finished",
            sessionId: "s-q1",
            status: "completed",
            timestamp: "2026-12-20T00:05:04.000Z",
          },
        },
      ]);
      await flushMicrotasks();
      assert.equal(listInputsCalls.length, 5, "run_finished must refresh input queue for active session");

      // 6. Session selection -> triggers listInputs for newly selected session.
      await store.selectSession("s-q2");
      await flushMicrotasks();
      assert.equal(listInputsCalls.at(-1), "s-q2");
    } finally {
      store.__storeRefreshInternals.resetTimers();
      t.mock.timers.reset();
      store.client.rpc = prevRpc;
      store.sessions.set(prevSessions);
      store.activeSessionId.set(prevActive);
      store.connectionState.set(prevConn);
      store.runStates.set(prevRunStates);
      store.snapshots.set(prevSnapshots);
      store.inputQueues.set(prevQueues);
      store.composerText.set(prevComposerText);
    }
  });

  it("guards updateSummary against no-op patches and coalesces timestamp-only host updates while applying status/title/model immediately", async (t) => {
    const nsh = await import("nsh");
    const store = await import("../src/store.ts");
    const prevSessions = store.sessions();
    const prevActive = store.activeSessionId();
    const prevConn = store.connectionState();

    t.mock.timers.enable({ apis: ["setTimeout"] });
    let sortRecomputes = 0;
    const dispose = nsh.effect(() => {
      store.sortedSessions();
      sortRecomputes += 1;
    });

    try {
      store.__storeRefreshInternals.resetTimers();
      store.connectionState.set("online");
      const initial = [
        makeSummary("s-0", 0, { title: "Alpha", status: "running", model: "gpt-test", updatedAt: "2026-12-20T00:00:10.000Z" }),
        makeSummary("s-1", 1, { title: "Beta", status: "idle", model: "gpt-test", updatedAt: "2026-12-20T00:00:20.000Z" }),
      ];
      store.sessions.set(initial);
      store.activeSessionId.set("s-0");
      sortRecomputes = 0;

      const refBefore = store.sessions();
      // Exact no-op patch -> same array reference, zero sortedSessions recomputes.
      store.__storeRefreshInternals.updateSummary("s-0", {
        title: "Alpha",
        status: "running",
        model: "gpt-test",
        updatedAt: "2026-12-20T00:00:10.000Z",
      });
      assert.equal(store.sessions(), refBefore, "no-op updateSummary must preserve sessions() reference");
      assert.equal(sortRecomputes, 0, "no-op updateSummary must not re-run sortedSessions");

      // Unknown session ID -> same array reference, zero recomputes.
      store.__storeRefreshInternals.updateSummary("s-missing", { status: "running" });
      assert.equal(store.sessions(), refBefore);
      assert.equal(sortRecomputes, 0);

      // Timestamp-only host events coalesce onto the coarse timer instead of writing per event.
      store.ingestHostEvents([
        {
          runId: "r1",
          event: { type: "tool_started", sessionId: "s-0", timestamp: "2026-12-20T00:00:30.000Z" },
        },
        {
          runId: "r1",
          event: { type: "tool_finished", sessionId: "s-0", timestamp: "2026-12-20T00:00:31.000Z" },
        },
      ]);
      assert.equal(store.sessions(), refBefore, "timestamp-only events must coalesce instead of cloning sessions() immediately");
      assert.equal(sortRecomputes, 0);

      t.mock.timers.tick(store.__storeRefreshInternals.SUMMARY_TIMESTAMP_COALESCE_MS);
      assert.notEqual(store.sessions(), refBefore);
      assert.equal(sortRecomputes, 1);
      assert.equal(store.sessions().find((s) => s.id === "s-0")?.updatedAt, "2026-12-20T00:00:31.000Z");
      assert.equal(store.sortedSessions()[0]?.id, "s-0", "sidebar ordering reflects coalesced timestamp");

      // Status/title/model patches still apply immediately without waiting for the coarse timer.
      store.ingestHostEvents([
        {
          runId: "r1",
          event: { type: "title_changed", sessionId: "s-1", title: "Beta Renamed", timestamp: "2026-12-20T00:00:32.000Z" },
        },
      ]);
      assert.equal(sortRecomputes, 2);
      assert.equal(store.sessions().find((s) => s.id === "s-1")?.title, "Beta Renamed");
      assert.equal(store.sessions().find((s) => s.id === "s-1")?.updatedAt, "2026-12-20T00:00:32.000Z");
    } finally {
      dispose();
      store.__storeRefreshInternals.resetTimers();
      t.mock.timers.reset();
      store.sessions.set(prevSessions);
      store.activeSessionId.set(prevActive);
      store.connectionState.set(prevConn);
    }
  });

  it("benchmark: 20-tool-call host event burst across a 50-session fleet records before-and-after RPC, sessions() write, and sortedSessions counts", async (t) => {
    const nsh = await import("nsh");
    const store = await import("../src/store.ts");
    const prevRpc = store.client.rpc;
    const prevSessions = store.sessions();
    const prevActive = store.activeSessionId();
    const prevConn = store.connectionState();
    const prevRunStates = store.runStates();
    const prevSnapshots = store.snapshots();
    const prevQueues = store.inputQueues();

    // 50-session fleet: s-0 is active, s-1..s-49 are background sessions.
    const fleet = Array.from({ length: 50 }, (_, idx) =>
      makeSummary(`s-${idx}`, idx, {
        status: idx === 0 || idx <= 5 ? "running" : "idle",
        updatedAt: `2026-12-20T00:00:${String(idx).padStart(2, "0")}.000Z`,
      }),
    );

    // Build a deterministic 20-tool-call burst over 2000ms (each tool call = tool_started + tool_finished,
    // spaced every 100ms, plus 20 background tool events across background sessions).
    const burstSteps = [];
    for (let i = 0; i < 20; i += 1) {
      const startMs = i * 100;
      const finishMs = startMs + 50;
      const bgSessionId = `s-${(i % 5) + 1}`;
      burstSteps.push({
        atMs: startMs,
        events: [
          {
            runId: "run-active",
            event: {
              type: "tool_started",
              sessionId: "s-0",
              timestamp: `2026-12-20T00:01:${String(Math.floor(startMs / 1000)).padStart(2, "0")}.${String(startMs % 1000).padStart(3, "0")}Z`,
              call: { id: `c-${i}`, type: "function", function: { name: "read_file", arguments: `{"path":"f${i}.ts"}` } },
            },
          },
          {
            runId: `run-${bgSessionId}`,
            event: {
              type: "tool_started",
              sessionId: bgSessionId,
              timestamp: `2026-12-20T00:01:${String(Math.floor(startMs / 1000)).padStart(2, "0")}.${String(startMs % 1000).padStart(3, "0")}Z`,
            },
          },
        ],
      });
      burstSteps.push({
        atMs: finishMs,
        events: [
          {
            runId: "run-active",
            event: {
              type: "tool_finished",
              sessionId: "s-0",
              timestamp: `2026-12-20T00:01:${String(Math.floor(finishMs / 1000)).padStart(2, "0")}.${String(finishMs % 1000).padStart(3, "0")}Z`,
              result: { isError: false },
            },
          },
        ],
      });
    }

    // --- Baseline (before) model: tool_started & tool_finished both schedule 200ms refreshSession
    // without in-flight deferral, refreshSession always calls listInputs while working, and every
    // non-delta event + refreshSession clones sessions() and re-sorts all 50 sessions. ---
    let baselineFetchSessionPage = 0;
    let baselineListInputs = 0;
    let baselineSessionsWrites = 0;
    let baselineSortedRecomputes = 0;
    {
      let nextRefreshAt = -1;
      for (const step of burstSteps) {
        if (nextRefreshAt >= 0 && step.atMs >= nextRefreshAt) {
          baselineFetchSessionPage += 1;
          baselineListInputs += 1;
          baselineSessionsWrites += 1;
          baselineSortedRecomputes += 1;
          nextRefreshAt = -1;
        }
        for (const host of step.events) {
          // Non-delta event cloned sessions() and re-sorted all 50 sessions.
          baselineSessionsWrites += 1;
          baselineSortedRecomputes += 1;
          if (host.event.sessionId === "s-0" && (host.event.type === "tool_started" || host.event.type === "tool_finished")) {
            if (nextRefreshAt < 0) nextRefreshAt = step.atMs + 200;
          }
        }
      }
      if (nextRefreshAt >= 0) {
        baselineFetchSessionPage += 1;
        baselineListInputs += 1;
        baselineSessionsWrites += 1;
        baselineSortedRecomputes += 1;
      }
    }

    // --- After (actual src/store.ts implementation) ---
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let afterFetchSessionPage = 0;
    let afterListInputs = 0;
    let afterSessionsWrites = 0;
    let afterSortedRecomputes = 0;

    const origSessionsSet = store.sessions.set;
    store.sessions.set = (next) => {
      afterSessionsWrites += 1;
      return origSessionsSet(next);
    };
    const dispose = nsh.effect(() => {
      store.sortedSessions();
      afterSortedRecomputes += 1;
    });

    try {
      store.__storeRefreshInternals.resetTimers();
      store.connectionState.set("online");
      origSessionsSet(fleet);
      store.activeSessionId.set("s-0");
      store.runStates.set({ "s-0": { status: "running", streamingText: "", streamingReasoning: "" } });
      store.snapshots.set({});
      store.inputQueues.set({});

      // Reset counters after setup.
      afterSessionsWrites = 0;
      afterSortedRecomputes = 0;

      // Simulate realistic 150ms gateway RTT for getSessionPage so in-flight deferral is exercised.
      store.client.rpc = async (method, params) => {
        if (method === "getSessionPage") {
          afterFetchSessionPage += 1;
          return await new Promise((resolve) => {
            setTimeout(() => {
              resolve(
                makePage(params.sessionId, {
                  status: "running",
                  updatedAt: `2026-12-20T00:01:02.${String(afterFetchSessionPage).padStart(3, "0")}Z`,
                }),
              );
            }, 150);
          });
        }
        if (method === "listInputs") {
          afterListInputs += 1;
          return { sessionId: params.sessionId, items: [] };
        }
        return null;
      };

      let nowMs = 0;
      for (const step of burstSteps) {
        if (step.atMs > nowMs) {
          t.mock.timers.tick(step.atMs - nowMs);
          await flushMicrotasks();
          nowMs = step.atMs;
        }
        store.ingestHostEvents(step.events);
      }
      // Drain trailing coalesce + in-flight RTT + coarse timestamp coalesce window.
      t.mock.timers.tick(1600);
      await flushMicrotasks();

      const baselineTotalRpcs = baselineFetchSessionPage + baselineListInputs;
      const afterTotalRpcs = afterFetchSessionPage + afterListInputs;
      const rpcReductionPct = ((baselineTotalRpcs - afterTotalRpcs) / baselineTotalRpcs) * 100;

      t.diagnostic(
        `[benchmark 20-tool-burst / 50-session fleet] ` +
          `fetchSessionPage: ${baselineFetchSessionPage} -> ${afterFetchSessionPage}, ` +
          `listInputs: ${baselineListInputs} -> ${afterListInputs}, ` +
          `totalRPCs: ${baselineTotalRpcs} -> ${afterTotalRpcs} (-${rpcReductionPct.toFixed(1)}%), ` +
          `sessions() writes: ${baselineSessionsWrites} -> ${afterSessionsWrites}, ` +
          `sortedSessions recomputes: ${baselineSortedRecomputes} -> ${afterSortedRecomputes}`,
      );

      assert.equal(afterListInputs, 0, "empty queue must emit zero listInputs RPCs during tool burst");
      assert.ok(
        rpcReductionPct >= 60,
        `expected >= 60% RPC reduction, got ${rpcReductionPct.toFixed(1)}% (${baselineTotalRpcs} -> ${afterTotalRpcs})`,
      );
      assert.ok(
        afterFetchSessionPage < baselineFetchSessionPage,
        `expected fewer fetchSessionPage RPCs (${afterFetchSessionPage} < ${baselineFetchSessionPage})`,
      );
      assert.ok(
        afterSessionsWrites <= 3,
        `expected coalesced sessions() writes <= 3 over 2s burst, got ${afterSessionsWrites}`,
      );
      assert.ok(
        afterSortedRecomputes <= 3,
        `expected coalesced sortedSessions recomputes <= 3 over 2s burst, got ${afterSortedRecomputes}`,
      );
    } finally {
      dispose();
      store.sessions.set = origSessionsSet;
      store.__storeRefreshInternals.resetTimers();
      t.mock.timers.reset();
      store.client.rpc = prevRpc;
      store.sessions.set(prevSessions);
      store.activeSessionId.set(prevActive);
      store.connectionState.set(prevConn);
      store.runStates.set(prevRunStates);
      store.snapshots.set(prevSnapshots);
      store.inputQueues.set(prevQueues);
    }
  });
});

describe("Compact terminal input, stage mode, and dialog scroll", () => {
  it("resolves effective stage mode across compact toggles, desktop-to-compact resizes, and PTY threads", async () => {
    const mod = await import("../src/header-model.ts");

    // Regular desktop preserves chat, split, and terminal.
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "chat", isRegular: true }), "chat");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "split", isRegular: true }), "split");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "terminal", isRegular: true }), "terminal");

    // Compact viewports map split -> terminal (e.g. resizing from desktop split down to compact).
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "chat", isRegular: false }), "chat");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "split", isRegular: false }), "terminal");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "terminal", isRegular: false }), "terminal");

    // PTY threads always resolve to terminal regardless of viewport size or stored stageMode.
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "chat", isRegular: true, isPtyThread: true }), "terminal");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "split", isRegular: true, isPtyThread: true }), "terminal");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "chat", isRegular: false, isPtyThread: true }), "terminal");
    assert.equal(mod.resolveEffectiveStageMode({ stageMode: "split", isRegular: false, isPtyThread: true }), "terminal");
  });

  it("preserves mobile drafts when disconnected and clears them only after a confirmed send", async () => {
    const mod = await import("../src/header-model.ts");

    assert.deepEqual(mod.resolveMobileDraftSubmission("npm test", false), {
      nextDraft: "npm test",
      sent: false,
    });
    assert.deepEqual(mod.resolveMobileDraftSubmission("npm test", true), {
      nextDraft: "",
      sent: true,
    });
    assert.deepEqual(mod.resolveMobileDraftSubmission("", false), {
      nextDraft: "",
      sent: false,
    });
    assert.deepEqual(mod.resolveMobileDraftSubmission("", true), {
      nextDraft: "",
      sent: true,
    });
  });

  it("clamps dialog keyboard scroll-into-view offsets only when the active row leaves the viewport", async () => {
    const mod = await import("../src/header-model.ts");

    // Row already fully inside visible viewport -> no scroll needed.
    assert.equal(
      mod.computeScrollIntoViewOffset({
        itemTop: 40,
        itemHeight: 36,
        scrollOffsetY: 0,
        viewportHeight: 200,
        padding: 4,
      }),
      undefined,
    );

    // Row below visible viewport -> minimal downward scroll.
    assert.equal(
      mod.computeScrollIntoViewOffset({
        itemTop: 220,
        itemHeight: 36,
        scrollOffsetY: 0,
        viewportHeight: 200,
        padding: 4,
      }),
      60,
    );

    // Row above visible viewport -> minimal upward scroll.
    assert.equal(
      mod.computeScrollIntoViewOffset({
        itemTop: 40,
        itemHeight: 36,
        scrollOffsetY: 120,
        viewportHeight: 200,
        padding: 4,
      }),
      36,
    );

    // Top-most row clamps to 0; when already at 0, returns undefined to avoid redundant scrollTo.
    assert.equal(
      mod.computeScrollIntoViewOffset({
        itemTop: 0,
        itemHeight: 36,
        scrollOffsetY: 80,
        viewportHeight: 200,
        padding: 4,
      }),
      0,
    );
    assert.equal(
      mod.computeScrollIntoViewOffset({
        itemTop: 0,
        itemHeight: 36,
        scrollOffsetY: 0,
        viewportHeight: 200,
        padding: 4,
      }),
      undefined,
    );

    // Invalid/zero viewport height is a safe no-op.
    assert.equal(
      mod.computeScrollIntoViewOffset({
        itemTop: 120,
        itemHeight: 36,
        scrollOffsetY: 0,
        viewportHeight: 0,
        padding: 4,
      }),
      undefined,
    );
  });

  it("wires compact terminal guards, unified stage mode resolution, and keyboard-only dialog scroll", async () => {
    const [terminalPaneSrc, appSrc, sidebarSrc, composerSrc, commandPaletteSrc, quickOpenSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "App.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/QuickOpenDialog.tsx"), "utf8"),
    ]);

    // TerminalPane: sendRaw returns boolean, submitMobileDraft preserves draft on failure, send button disables when disconnected, compact reconnect banner renders.
    assert.match(terminalPaneSrc, /const sendRaw = \(data: string\): boolean =>/);
    assert.match(terminalPaneSrc, /resolveMobileDraftSubmission\(value,\s*sent\)/);
    assert.match(terminalPaneSrc, /disabled=\{!connected\(\)\}/);
    assert.match(terminalPaneSrc, /props\.compactHeader === true && !connected\(\) && pane\(\)\?\.exited !== true/);
    assert.match(terminalPaneSrc, /resolveEffectiveStageMode\(/);

    // Unified compact stage mode across App, Sidebar, Composer, and CommandPalette.
    assert.match(appSrc, /resolveEffectiveStageMode\(/);
    assert.match(appSrc, /const targetMode = isRegular\(\) \? "split" : "terminal";/);
    assert.match(sidebarSrc, /resolveEffectiveStageMode\(/);
    assert.match(composerSrc, /case "term":[\s\S]{0,160}isRegular\(\) \? "split" : "terminal"/);
    assert.match(commandPaletteSrc, /id === "action:toggle-terminal"[\s\S]{0,160}isRegular\(\) \? "split" : "terminal"/);

    // CommandPalette and QuickOpenDialog: ScrollRef + computeScrollIntoViewOffset in handleKeyDown, never in onMouseEnter.
    for (const [name, src] of [["CommandPalette.tsx", commandPaletteSrc], ["QuickOpenDialog.tsx", quickOpenSrc]]) {
      assert.match(src, /let scrollRef: ScrollRef \| undefined;/, `${name} must declare ScrollRef`);
      assert.match(src, /ref=\{\(ref\) => \{ scrollRef = ref; \}\}/, `${name} must attach ref to Scroll`);
      assert.match(src, /computeScrollIntoViewOffset\(/, `${name} must use computeScrollIntoViewOffset`);
      assert.match(src, /scrollRef\?\.scrollTo\(\{ y: nextY/, `${name} must scroll only when row leaves viewport`);
      const mouseEnterMatches = [...src.matchAll(/onMouseEnter=\{[\s\S]*?\}\}/g)];
      for (const m of mouseEnterMatches) {
        assert.doesNotMatch(m[0], /scrollTo|scrollItemIntoView|scrollRowIntoView/, `${name} must not auto-scroll on mouse hover`);
      }
    }
  });
});

describe("Dialog browser visibility, focus restoration, async race guards, and IME Escape", () => {
  it("scrolls ProjectDialog inline browser into view, restores focus on apply, guards async directory loads, disables rows while loading, and marks browseError as alert", async () => {
    const projectSrc = await readFile(join(REPO_ROOT, "src/components/ProjectDialog.tsx"), "utf8");

    // 1. ScrollRef import, declaration, Scroll attachment, and scroll-to-top inside openBrowser.
    assert.match(projectSrc, /import\s*\{[^}]*\btype ScrollRef\b[^}]*\}\s*from\s*"nsh"/);
    assert.match(projectSrc, /let scrollRef: ScrollRef \| undefined;/);
    assert.match(projectSrc, /<Scroll\s+ref=\{\(ref\) => \{ scrollRef = ref; \}\}/);
    assert.match(
      projectSrc,
      /const openBrowser = async[\s\S]{0,260}scrollRef\?\.scrollTo\(\{ y: 0, animated: false \}\);/,
      "openBrowser must reset outer Scroll to y: 0 so inline browser is visible from any scroll position",
    );

    // 2. applyBrowsedPath delegates to closeBrowser() so focus returns to the triggering button.
    assert.match(
      projectSrc,
      /const applyBrowsedPath = \(\) => \{[\s\S]*?closeBrowser\(\);\s*\};/,
      "applyBrowsedPath must call closeBrowser() to restore focus",
    );
    const applyBlock = projectSrc.match(/const applyBrowsedPath = \(\) => \{[\s\S]*?\n  \};/)?.[0] ?? "";
    assert.doesNotMatch(applyBlock, /browseTarget\.set\(undefined\)/, "applyBrowsedPath should delegate closing to closeBrowser()");

    // 3. Monotonic request sequence guard in reset effect, close, closeBrowser, openBrowser, and loadBrowsePath.
    assert.match(projectSrc, /let browseRequestSeq = 0;/);
    assert.match(
      projectSrc,
      /effect\(\(\) => \{\s*if \(!projectDialogOpen\(\)\) \{\s*browseRequestSeq \+= 1;\s*browseLoading\.set\(false\);\s*return;\s*\}\s*browseRequestSeq \+= 1;/,
      "dialog reset effect must invalidate pending browse requests on both close and open",
    );
    assert.match(
      projectSrc,
      /const close = \(\) => \{\s*browseRequestSeq \+= 1;\s*browseTarget\.set\(undefined\);\s*browseLoading\.set\(false\);/,
      "close() must invalidate pending browse requests and clear browseLoading",
    );
    assert.match(
      projectSrc,
      /const closeBrowser = \(\) => \{\s*browseRequestSeq \+= 1;/,
      "closeBrowser() must invalidate pending browse requests",
    );
    const seqIncrements = projectSrc.match(/const requestSeq = \+\+browseRequestSeq;/g) ?? [];
    assert.equal(seqIncrements.length, 2, "both openBrowser and loadBrowsePath must increment browseRequestSeq");
    const staleGuards = projectSrc.match(/if \(requestSeq !== browseRequestSeq \|\| !projectDialogOpen\(\) \|\| browseTarget\(\) === undefined\) return;/g) ?? [];
    assert.equal(staleGuards.length, 4, "both openBrowser and loadBrowsePath must guard success and catch paths against stale responses");
    const finallyGuards = projectSrc.match(/if \(requestSeq === browseRequestSeq && projectDialogOpen\(\) && browseTarget\(\) !== undefined\) \{\s*browseLoading\.set\(false\);\s*\}/g) ?? [];
    assert.equal(finallyGuards.length, 2, "both openBrowser and loadBrowsePath must guard browseLoading.set(false) in finally");

    // 4. Disabled directory row buttons while loading and role="alert" on browseError().
    assert.match(
      projectSrc,
      /<BaseButton\s+disabled=\{browseLoading\(\)\}\s+onPress=\{\(\) => void loadBrowsePath\(dir\(\)\.path\)\}/,
      "ProjectDialog directory row buttons must disable while browseLoading() is true",
    );
    assert.match(
      projectSrc,
      /<Text[^>]*role="alert"[^>]*>\{browseError\(\)\}<\/Text>/,
      "ProjectDialog browseError() must render with role='alert'",
    );
  });

  it("guards WorkspaceBrowserDialog.loadPath against out-of-order and post-close responses", async () => {
    const dialogsSrc = await readFile(join(REPO_ROOT, "src/components/Dialogs.tsx"), "utf8");

    assert.match(dialogsSrc, /let loadRequestSeq = 0;/);
    assert.match(dialogsSrc, /const loadPath = async \(targetPath\?: string\) => \{\s*const requestSeq = \+\+loadRequestSeq;/);
    const staleGuards = dialogsSrc.match(/if \(requestSeq !== loadRequestSeq \|\| !workspaceBrowserOpen\(\)\) return;/g) ?? [];
    assert.equal(staleGuards.length, 2, "WorkspaceBrowserDialog.loadPath must guard both try and catch paths");
    assert.match(
      dialogsSrc,
      /if \(requestSeq === loadRequestSeq && workspaceBrowserOpen\(\)\) \{\s*loading\.set\(false\);\s*\}/,
      "WorkspaceBrowserDialog.loadPath must only clear loading when sequence matches and dialog is open",
    );
    assert.match(
      dialogsSrc,
      /effect\(\(\) => \{\s*if \(!workspaceBrowserOpen\(\)\) \{\s*loadRequestSeq \+= 1;\s*loading\.set\(false\);\s*return;\s*\}/,
      "WorkspaceBrowserDialog effect must invalidate pending requests and clear loading on close",
    );
    assert.match(
      dialogsSrc,
      /const close = \(\) => \{\s*loadRequestSeq \+= 1;\s*loading\.set\(false\);\s*workspaceBrowserOpen\.set\(false\);\s*\};/,
      "WorkspaceBrowserDialog close must invalidate pending requests and clear loading",
    );
  });

  it("guards CommandPalette container Escape handling during IME composition", async () => {
    const paletteSrc = await readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8");

    assert.match(
      paletteSrc,
      /const handleKeyDown = \(event: KeyEvent\) => \{\s*if \(event\.key === "Escape" \|\| event\.key === "escape"\) \{\s*if \(!isImeComposingEvent\(event\)\) close\(\);\s*return;\s*\}/,
      "CommandPalette.handleKeyDown must return early on Escape without calling close() while IME is composing",
    );
  });
});

describe("Settings responsive overflow and compact layouts", () => {
  it("resolves SegmentedControl overflow modes while preserving w-fit default", async () => {
    const { resolveSegmentedControlLayout } = await import("../src/ui/segmented-control-layout.ts");

    const def = resolveSegmentedControlLayout();
    assert.equal(def.wrapInScroll, false);
    assert.equal(def.stretchItems, false);
    assert.match(def.groupClass, /\bw-fit\b/);
    assert.doesNotMatch(def.groupClass, /\bflex-wrap\b/);

    const wrapped = resolveSegmentedControlLayout({ overflow: "wrap" });
    assert.equal(wrapped.wrapInScroll, false);
    assert.match(wrapped.groupClass, /\bw-fit max-w-full\b/);
    assert.match(wrapped.groupClass, /\bflex-wrap\b/);

    const scrolled = resolveSegmentedControlLayout({ overflow: "scroll", fullWidth: true });
    assert.equal(scrolled.wrapInScroll, true);
    assert.equal(scrolled.stretchItems, false);
    assert.match(scrolled.groupClass, /\bw-fit\b/);
  });

  it("resolves SourceCard, ProviderEditor, and Herdr command row layouts for compact and regular states", async () => {
    const {
      resolveHerdrCommandRowLayout,
      resolveProviderEditorLayout,
      resolveSourceCardLayout,
    } = await import("../src/settings/layout.ts");

    const regularHoverCard = resolveSourceCardLayout({ isRegular: true, hoverCapable: true });
    assert.equal(regularHoverCard.inlineActions, true);
    assert.equal(regularHoverCard.revealOnHover, true);
    assert.match(regularHoverCard.rowClass, /\bflex-row\b/);

    const compactCard = resolveSourceCardLayout({ isRegular: false, hoverCapable: true });
    assert.equal(compactCard.inlineActions, false);
    assert.equal(compactCard.revealOnHover, false);
    assert.match(compactCard.rowClass, /\bflex-col\b/);
    assert.match(compactCard.summaryButtonClass, /\bw-full\b/);

    const touchCard = resolveSourceCardLayout({ isRegular: true, hoverCapable: false });
    assert.equal(touchCard.inlineActions, false);
    assert.equal(touchCard.revealOnHover, false);
    assert.match(touchCard.rowClass, /\bflex-col\b/);

    const regularEditor = resolveProviderEditorLayout(true);
    assert.equal(regularEditor.cardPaddingClass, "p-6");
    assert.deepEqual(regularEditor.regionFieldStyle, { width: 220, maxWidth: "100%" });
    assert.deepEqual(regularEditor.protocolFieldStyle, { width: 240, maxWidth: "100%" });

    const compactEditor = resolveProviderEditorLayout(false);
    assert.equal(compactEditor.cardPaddingClass, "p-4");
    assert.equal(compactEditor.regionFieldClass, "w-full");
    assert.equal(compactEditor.protocolFieldClass, "w-full");

    const regularHerdr = resolveHerdrCommandRowLayout(true);
    assert.match(regularHerdr.rowClass, /\bflex-row\b/);
    assert.match(regularHerdr.buttonClass, /\bshrink-0\b/);

    const compactHerdr = resolveHerdrCommandRowLayout(false);
    assert.match(compactHerdr.rowClass, /\bflex-col\b/);
    assert.match(compactHerdr.inputClass, /\bw-full\b/);
    assert.match(compactHerdr.buttonClass, /\bshrink-0\b/);
  });
});

describe("Overlay drawer mutual exclusion and compact blocked-banner toast offsets", () => {
  it("prevents compact drawer stacking via store helpers and preserves wide docked behavior", async () => {
    const nsh = await import("nsh");
    const store = await import("../src/store.ts");
    const prevWidth = store.viewportWidth();
    const prevSizeClass = nsh.horizontalSizeClass();
    try {
      nsh.horizontalSizeClass.set("regular");
      store.viewportWidth.set(800);
      store.sidebarOpen.set(true);
      store.inspectorOpen.set(false);

      store.openReview("changes");
      assert.equal(store.inspectorOpen(), true);
      assert.equal(store.sidebarOpen(), false);

      store.openSidebarDrawer();
      assert.equal(store.sidebarOpen(), true);
      assert.equal(store.inspectorOpen(), false);

      store.toggleInspectorDrawer();
      assert.equal(store.inspectorOpen(), true);
      assert.equal(store.sidebarOpen(), false);

      store.toggleSidebarDrawer();
      assert.equal(store.sidebarOpen(), true);
      assert.equal(store.inspectorOpen(), false);

      store.closeAllModals();
      assert.equal(store.sidebarOpen(), false);
      assert.equal(store.inspectorOpen(), false);

      // Wide viewport keeps docked inspector open across closeAllModals.
      store.viewportWidth.set(1440);
      store.inspectorOpen.set(true);
      store.closeAllModals("commandPalette");
      assert.equal(store.inspectorOpen(), true);
    } finally {
      store.sidebarOpen.set(false);
      store.sidebarCollapsed.set(false);
      store.inspectorOpen.set(false);
      store.viewportWidth.set(prevWidth);
      nsh.horizontalSizeClass.set(prevSizeClass);
    }
  });

  it("offsets ToastHost below compact blocked banner with and without ConnectionBanner", async () => {
    const shellLayout = await import("../src/shell-layout.ts");
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: true,
        bannerVisible: false,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: true,
        bannerVisible: true,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-36",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: false,
        bannerVisible: false,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: false,
        bannerVisible: true,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-36",
    );
  });
});

describe("Composer slash command statuses and queue busy locks", () => {
  it("returns offline, busy, error, and ok statuses from forkSession and compactSession and clears sessionOp busy", async () => {
    const store = await import("../src/store.ts");
    const prevRpc = store.client.rpc;
    const prevConn = store.connectionState();
    const prevSessions = store.sessions();
    const prevSnapshots = store.snapshots();
    const prevActive = store.activeSessionId();
    const prevLastError = store.lastError();

    const makeSnapshot = (id, title = "Session") => ({
      id,
      title,
      status: "idle",
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      workspace: "/tmp/ws",
      messages: [],
      events: [],
      transcript: {
        totalMessages: 0,
        loadedMessages: 0,
        hasMoreMessages: false,
        totalEvents: 0,
        loadedEvents: 0,
        hasMoreEvents: false,
      },
    });

    try {
      // 1. Offline returns "offline" without issuing any RPC.
      let rpcCalls = 0;
      store.client.rpc = async () => {
        rpcCalls += 1;
        return null;
      };
      store.connectionState.set("offline");
      assert.equal(await store.forkSession("s-1"), "offline");
      assert.equal(await store.compactSession("s-1"), "offline");
      assert.equal(rpcCalls, 0);
      assert.equal(store.isBusy("sessionOp"), false);

      // 2. Online concurrent calls return "busy" while in flight and resolve to "ok".
      store.connectionState.set("online");
      let resolveCompact;
      let compactCalls = 0;
      store.client.rpc = async (method, params) => {
        if (method === "compactSession") {
          compactCalls += 1;
          return await new Promise((resolve) => {
            resolveCompact = () => resolve(makeSnapshot(params.sessionId));
          });
        }
        if (method === "getSessionPage") {
          return makeSnapshot(params.sessionId, "Compacted");
        }
        return null;
      };

      const firstCompact = store.compactSession("s-1");
      assert.equal(store.isBusy("sessionOp"), true);
      assert.equal(await store.compactSession("s-1"), "busy");
      assert.equal(await store.forkSession("s-1"), "busy");
      assert.equal(compactCalls, 1);

      resolveCompact();
      assert.equal(await firstCompact, "ok");
      assert.equal(store.isBusy("sessionOp"), false);

      // 3. forkSession success and busy deduplication.
      let resolveFork;
      let forkCalls = 0;
      store.client.rpc = async (method, params) => {
        if (method === "forkSession") {
          forkCalls += 1;
          return await new Promise((resolve) => {
            resolveFork = () => resolve(makeSnapshot("s-forked", "Forked"));
          });
        }
        if (method === "getSessionPage") {
          return makeSnapshot(params.sessionId, "Forked");
        }
        if (method === "listInputs") {
          return { sessionId: params.sessionId, paused: false, items: [] };
        }
        return null;
      };

      const firstFork = store.forkSession("s-1");
      assert.equal(store.isBusy("sessionOp"), true);
      assert.equal(await store.forkSession("s-1"), "busy");
      assert.equal(forkCalls, 1);

      resolveFork();
      assert.equal(await firstFork, "ok");
      assert.equal(store.isBusy("sessionOp"), false);

      // 4. RPC rejection returns "error", populates lastError, and releases busy lock.
      store.client.rpc = async () => {
        throw new Error("rpc boom");
      };
      assert.equal(await store.compactSession("s-1"), "error");
      assert.match(store.lastError() ?? "", /rpc boom/);
      assert.equal(store.isBusy("sessionOp"), false);

      assert.equal(await store.forkSession("s-1"), "error");
      assert.match(store.lastError() ?? "", /rpc boom/);
      assert.equal(store.isBusy("sessionOp"), false);
    } finally {
      store.client.rpc = prevRpc;
      store.connectionState.set(prevConn);
      store.sessions.set(prevSessions);
      store.snapshots.set(prevSnapshots);
      store.activeSessionId.set(prevActive);
      store.lastError.set(prevLastError);
    }
  });

  it("guards cancelQueuedInput and toggleInputQueuePause against offline calls, duplicate clicks, and stuck busy state on RPC rejection", async () => {
    const store = await import("../src/store.ts");
    const toast = await import("../src/toast.ts");
    const prevRpc = store.client.rpc;
    const prevConn = store.connectionState();
    const prevQueues = store.inputQueues();
    const prevLastError = store.lastError();

    try {
      toast.clearAllToasts();
      store.inputQueues.set({
        "s-q": {
          sessionId: "s-q",
          paused: false,
          items: [{ inputId: "in-1", input: { prompt: "queued prompt" } }],
        },
      });

      // 1. Offline drops calls silently without RPC or busy flags.
      let rpcCalls = 0;
      store.client.rpc = async () => {
        rpcCalls += 1;
        return null;
      };
      store.connectionState.set("offline");
      await store.toggleInputQueuePause("s-q");
      await store.cancelQueuedInput("s-q", "in-1");
      assert.equal(rpcCalls, 0);
      assert.equal(store.isBusy("queue_pause"), false);
      assert.equal(store.isBusy("queue_cancel"), false);

      // 2. Online toggleInputQueuePause deduplicates concurrent calls while in flight.
      store.connectionState.set("online");
      let pauseCalls = 0;
      let resolvePause;
      store.client.rpc = async (method, params) => {
        if (method === "pauseInputs") {
          pauseCalls += 1;
          return await new Promise((resolve) => {
            resolvePause = () => resolve({ sessionId: params.sessionId, paused: true, items: [] });
          });
        }
        return null;
      };

      const p1 = store.toggleInputQueuePause("s-q");
      assert.equal(store.isBusy("queue_pause"), true);
      const p2 = store.toggleInputQueuePause("s-q");
      await p2;
      assert.equal(pauseCalls, 1, "duplicate toggleInputQueuePause while in flight must be ignored");
      resolvePause();
      await p1;
      assert.equal(store.isBusy("queue_pause"), false);
      assert.equal(store.inputQueues()["s-q"]?.paused, true);

      // 3. Online cancelQueuedInput deduplicates concurrent calls while in flight.
      let cancelCalls = 0;
      let resolveCancel;
      store.client.rpc = async (method, params) => {
        if (method === "cancelInput") {
          cancelCalls += 1;
          return await new Promise((resolve) => {
            resolveCancel = () => resolve(true);
          });
        }
        if (method === "listInputs") {
          return { sessionId: params.sessionId, paused: true, items: [] };
        }
        return null;
      };

      const c1 = store.cancelQueuedInput("s-q", "in-1");
      assert.equal(store.isBusy("queue_cancel"), true);
      const c2 = store.cancelQueuedInput("s-q", "in-1");
      await c2;
      assert.equal(cancelCalls, 1, "duplicate cancelQueuedInput while in flight must be ignored");
      resolveCancel();
      await c1;
      assert.equal(store.isBusy("queue_cancel"), false);

      // 4. Rejecting RPC clears busy flags in finally so controls recover immediately.
      store.client.rpc = async () => {
        throw new Error("queue rpc failed");
      };
      await store.toggleInputQueuePause("s-q");
      assert.equal(store.isBusy("queue_pause"), false);
      assert.match(store.lastError() ?? "", /queue rpc failed/);

      await store.cancelQueuedInput("s-q", "in-1");
      assert.equal(store.isBusy("queue_cancel"), false);
      assert.match(store.lastError() ?? "", /queue rpc failed/);
    } finally {
      toast.clearAllToasts();
      store.client.rpc = prevRpc;
      store.connectionState.set(prevConn);
      store.inputQueues.set(prevQueues);
      store.lastError.set(prevLastError);
    }
  });
});


