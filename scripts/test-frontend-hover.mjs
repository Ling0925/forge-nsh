import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "nsh") {
      return { url: "nsh-hover-test-runtime:nsh", shortCircuit: true };
    }
    if (specifier === "nsh/base") {
      return { url: "nsh-hover-test-runtime:nsh-base", shortCircuit: true };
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
    if (url === "nsh-hover-test-runtime:nsh") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
export function signal(initial) {
  let value = initial;
  function read() { return value; }
  read.set = (next) => { value = next; };
  read.update = (fn) => { value = fn(value); };
  return read;
}
export function computed(fn) { return () => fn(); }
export function effect(fn) {
  const cleanup = fn();
  return () => { if (typeof cleanup === "function") cleanup(); };
}
export function batch(fn) { return fn(); }
export function setTheme() {}
export function setColorScheme() {}
export function token(name) { return "var(--" + name + ")"; }
export const colorScheme = signal("dark");
export const horizontalSizeClass = signal("regular");
export const keymap = () => () => {};
export const UrlScheme = { onOpen: () => () => {} };
export const Clipboard = { writeText: async () => {} };
export const Notifications = { notify: async () => {} };
export const LocalStorage = { get: async () => null, set: async () => {}, remove: async () => {} };
export const Storage = { get: async () => null, set: async () => {}, remove: async () => {} };
export const App = { onActivate: () => () => {} };
`,
      };
    }
    if (url === "nsh-hover-test-runtime:nsh-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `export const AlertDialog = () => null;`,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  HOVER_CAPABILITY_QUERY,
  bindHoverCapability,
  readInitialHoverCapability,
  resolveHoverCapabilityFromPointerType,
} = await import("../src/hover-capability.ts");
const { intentRevealClass, intentRevealClassFor } = await import("../src/theme.ts");
const { canHover, setCanHover } = await import("../src/store.ts");

function createFakeHoverWindow({ initialMatches = false, legacyMediaQuery = false } = {}) {
  let matches = initialMatches;
  let queriedWith = null;
  const mediaListeners = new Set();
  const windowListeners = new Map();

  const mql = {
    get matches() {
      return matches;
    },
    ...(legacyMediaQuery
      ? {
          addListener(fn) {
            mediaListeners.add(fn);
          },
          removeListener(fn) {
            mediaListeners.delete(fn);
          },
        }
      : {
          addEventListener(type, fn) {
            if (type === "change") mediaListeners.add(fn);
          },
          removeEventListener(type, fn) {
            if (type === "change") mediaListeners.delete(fn);
          },
        }),
  };

  const win = {
    matchMedia(query) {
      queriedWith = query;
      return mql;
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
  };

  return {
    win,
    getQueriedWith: () => queriedWith,
    mediaListenerCount: () => mediaListeners.size,
    windowListenerCount: (type) => windowListeners.get(type)?.size ?? 0,
    emitMediaChange(nextMatches) {
      matches = nextMatches;
      for (const fn of [...mediaListeners]) fn({ matches: nextMatches });
    },
    emitPointer(type, pointerType) {
      for (const fn of [...(windowListeners.get(type) ?? [])]) {
        fn({ pointerType });
      }
    },
  };
}

describe("hover-capability.ts: reactive hover detection & fallback", () => {
  it("reads initial hover capability from (hover: hover) and (pointer: fine)", () => {
    const desktop = createFakeHoverWindow({ initialMatches: true });
    assert.equal(readInitialHoverCapability(desktop.win), true);
    assert.equal(desktop.getQueriedWith(), HOVER_CAPABILITY_QUERY);
    assert.equal(HOVER_CAPABILITY_QUERY, "(hover: hover) and (pointer: fine)");

    const tablet = createFakeHoverWindow({ initialMatches: false });
    assert.equal(readInitialHoverCapability(tablet.win), false);
    assert.equal(tablet.getQueriedWith(), HOVER_CAPABILITY_QUERY);
  });

  it("safely defaults to false in non-DOM environments or when matchMedia is missing/throws", () => {
    assert.equal(readInitialHoverCapability(undefined), false);
    assert.equal(readInitialHoverCapability({}), false);
    assert.equal(
      readInitialHoverCapability({
        matchMedia() {
          throw new Error("matchMedia unavailable");
        },
      }),
      false,
    );
  });

  it("maps pointerType values accurately for hybrid devices", () => {
    assert.equal(resolveHoverCapabilityFromPointerType("touch"), false);
    assert.equal(resolveHoverCapabilityFromPointerType("mouse"), true);
    assert.equal(resolveHoverCapabilityFromPointerType("pen"), undefined);
    assert.equal(resolveHoverCapabilityFromPointerType(""), undefined);
    assert.equal(resolveHoverCapabilityFromPointerType(undefined), undefined);
  });

  it("updates on media query changes (modern addEventListener) and pointer type switches, then cleans up", () => {
    const fake = createFakeHoverWindow({ initialMatches: true });
    const history = [];
    const dispose = bindHoverCapability(fake.win, (next) => history.push(next));

    assert.equal(fake.mediaListenerCount(), 1);
    assert.equal(fake.windowListenerCount("pointerdown"), 1);
    assert.equal(fake.windowListenerCount("pointermove"), 1);

    // Media query transitions
    fake.emitMediaChange(false);
    fake.emitMediaChange(true);

    // Hybrid touch -> mouse transitions within one interaction
    fake.emitPointer("pointerdown", "touch");
    fake.emitPointer("pointermove", "mouse");
    // Pen / unknown should not emit spurious transitions
    fake.emitPointer("pointerdown", "pen");
    fake.emitPointer("pointermove", undefined);

    assert.deepEqual(history, [false, true, false, true]);

    // Cleanup removes all listeners
    dispose();
    assert.equal(fake.mediaListenerCount(), 0);
    assert.equal(fake.windowListenerCount("pointerdown"), 0);
    assert.equal(fake.windowListenerCount("pointermove"), 0);

    fake.emitMediaChange(false);
    fake.emitPointer("pointerdown", "touch");
    assert.deepEqual(history, [false, true, false, true]);
  });

  it("supports legacy MediaQueryList.addListener / removeListener fallback", () => {
    const fake = createFakeHoverWindow({ initialMatches: false, legacyMediaQuery: true });
    const history = [];
    const dispose = bindHoverCapability(fake.win, (next) => history.push(next));

    assert.equal(fake.mediaListenerCount(), 1);
    fake.emitMediaChange(true);
    fake.emitMediaChange(false);
    assert.deepEqual(history, [true, false]);

    dispose();
    assert.equal(fake.mediaListenerCount(), 0);
  });

  it("is a safe no-op when binding without a window object", () => {
    const history = [];
    const dispose = bindHoverCapability(undefined, (next) => history.push(next));
    dispose();
    assert.deepEqual(history, []);
  });
});

describe("store.ts & theme.ts: canHover signal and intentRevealClassFor helper", () => {
  it("initializes canHover safely to false in non-DOM Node runtime and updates reactively", () => {
    assert.equal(canHover(), false);
    setCanHover(true);
    assert.equal(canHover(), true);
    setCanHover(false);
    assert.equal(canHover(), false);
  });

  it("gates intentRevealClass via intentRevealClassFor", () => {
    assert.equal(intentRevealClassFor(false), "");
    assert.equal(intentRevealClassFor(true), intentRevealClass);
    assert.match(intentRevealClass, /\bopacity-0\b/);
    assert.match(intentRevealClass, /\bgroup-hover:opacity-100\b/);
    assert.match(intentRevealClass, /\bgroup-focus-within:opacity-100\b/);
  });
});

describe("Component hover-capability gating & zero-shift overlay contracts", () => {
  it("keeps TerminalPane touch actions visible with pointer-events-auto and preserves CascadeMenu open visibility", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8");
    assert.match(src, /\bcanHover\b/);
    assert.match(src, /when=\{canHover\(\) && isRegular\(\) && !compactActions\(\)\}/);
    assert.match(src, /!canHover\(\) \|\| actionsMenuOpen\(\)[\s\S]{0,120}pointer-events-auto opacity-100/);
    assert.match(src, /onOpenChange=\{\(open\) => actionsMenuOpen\.set\(open\)\}/);
  });

  it("uses zero-shift absolute overlay in Sidebar thread rows, keeps menu trigger visible while open, and gates standalone terminal close on canHover()", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.match(src, /\bcanHover\b/);
    // Zero-shift guardrails: must not expand from w-0 or toggle display:none on hover
    assert.doesNotMatch(src, /group-hover:w-auto/);
    assert.doesNotMatch(src, /group-hover:hidden/);
    assert.doesNotMatch(src, /group-focus-within:hidden/);
    // Absolute trailing overlay with theme-matched backgrounds for hover-capable devices
    assert.match(src, /absolute inset-y-0 right-0/);
    assert.match(src, /selected\(\) \? "bg-sidebar-accent" : "bg-sidebar group-hover:bg-surface-hover"/);
    // Keeps trigger visible while CascadeMenu is open
    assert.match(src, /const menuOpen = signal\(false\)/);
    assert.match(src, /onOpenChange=\{\(open\) => menuOpen\.set\(open\)\}/);
    // Touch fallback renders fixed visible slot with pointer-events-auto
    assert.match(src, /shrink-0 pr-1 flex-row items-center gap-0\.5 opacity-100 pointer-events-auto/);
    // Standalone terminal close button gated on canHover()
    assert.match(src, /canHover\(\) \? `shrink-0 pr-1 \$\{intentRevealClass\}` : "shrink-0 pr-1 opacity-100 pointer-events-auto"/);
  });

  it("gates CenterHeader inline rename and all remaining intentRevealClass consumers on canHover()", async () => {
    const centerHeaderSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(centerHeaderSrc, /canHover\(\) \? intentRevealClass : "opacity-100 pointer-events-auto"/);

    for (const relPath of [
      "src/components/settings/ProviderSettings.tsx",
      "src/components/transcript/ToolActivity.tsx",
      "src/components/transcript/MessageRows.tsx",
      "src/components/QuickOpenDialog.tsx",
    ]) {
      const src = await readFile(join(REPO_ROOT, relPath), "utf8");
      assert.match(src, /\bcanHover\b/, `${relPath} should import and use canHover`);
      assert.match(src, /intentRevealClassFor\(/, `${relPath} should use intentRevealClassFor`);
      assert.doesNotMatch(src, /isRegular\(\)\s*\?\s*intentRevealClass/, `${relPath} must not gate intentRevealClass on isRegular()`);
      assert.doesNotMatch(src, /props\.isRegular\s*\?\s*intentRevealClass/, `${relPath} must not gate intentRevealClass on props.isRegular`);
    }
  });
});
