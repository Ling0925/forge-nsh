import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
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
});

const {
  applyDecorativeHidden,
  createDecorativeHostId,
  EMBLEM_MOTION_LIMIT_MS,
  observeReducedMotion,
  prefersReducedMotion,
  resolveStatusIndicatorLabel,
  STATUS_INDICATOR_SPECS,
} = await import("../src/ui/a11y-primitives.ts");

const { attentionLabelZh, statusLabelZh } = await import("../src/copy.ts");

function createMockElement(imgs = []) {
  const attrs = new Map();
  return {
    attrs,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    querySelectorAll(selector) {
      return selector === "img" ? imgs : [];
    },
  };
}

function createMockMediaQueryList(initialMatches) {
  let matches = initialMatches;
  const listeners = new Set();
  return {
    get matches() {
      return matches;
    },
    addEventListener(type, listener) {
      if (type === "change") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "change") listeners.delete(listener);
    },
    dispatch(nextMatches) {
      matches = nextMatches;
      for (const listener of listeners) {
        listener({ matches: nextMatches });
      }
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

describe("a11y-primitives.ts: decorative hiding, reduced-motion, and StatusIndicator specs", () => {
  it("generates unique decorative host IDs and applies/clears aria-hidden + empty alt on direct and parent documents", () => {
    const id1 = createDecorativeHostId("icon");
    const id2 = createDecorativeHostId("icon");
    assert.notEqual(id1, id2);
    assert.match(id1, /^nsh-decorative-icon-\d+$/);

    const img1 = createMockElement();
    const img2 = createMockElement();
    const host = createMockElement([img1, img2]);
    const parentHost = createMockElement([createMockElement()]);

    const globals = {
      window: {
        document: {
          querySelector(selector) {
            return selector === `[data-testid="${id1}"]` ? host : null;
          },
        },
        parent: {
          document: {
            querySelector(selector) {
              return selector === `[data-testid="${id2}"]` ? parentHost : null;
            },
          },
        },
      },
    };

    assert.equal(applyDecorativeHidden(id1, true, globals), true);
    assert.equal(host.attrs.get("aria-hidden"), "true");
    assert.equal(img1.attrs.get("alt"), "");
    assert.equal(img1.attrs.get("aria-hidden"), "true");
    assert.equal(img2.attrs.get("alt"), "");
    assert.equal(img2.attrs.get("aria-hidden"), "true");

    // Switching to informative removes aria-hidden from host
    assert.equal(applyDecorativeHidden(id1, false, globals), true);
    assert.equal(host.attrs.has("aria-hidden"), false);

    // Works across iframe parent document
    assert.equal(applyDecorativeHidden(id2, true, globals), true);
    assert.equal(parentHost.attrs.get("aria-hidden"), "true");

    // Safely no-ops when globals are missing (native runtime)
    assert.equal(applyDecorativeHidden(id1, true, undefined), false);
  });

  it("detects prefers-reduced-motion: reduce and observes dynamic changes cleanly", () => {
    const mql = createMockMediaQueryList(true);
    const globals = {
      window: {
        matchMedia(query) {
          assert.equal(query, "(prefers-reduced-motion: reduce)");
          return mql;
        },
      },
    };

    assert.equal(prefersReducedMotion(globals), true);

    const mqlOff = createMockMediaQueryList(false);
    const globalsOff = {
      window: {
        matchMedia: () => mqlOff,
      },
    };
    assert.equal(prefersReducedMotion(globalsOff), false);

    const observed = [];
    const unsubscribe = observeReducedMotion((reduced) => observed.push(reduced), globalsOff);
    assert.equal(mqlOff.listenerCount, 1);

    mqlOff.dispatch(true);
    mqlOff.dispatch(false);
    assert.deepEqual(observed, [true, false]);

    unsubscribe();
    assert.equal(mqlOff.listenerCount, 0);

    // Safe fallback when matchMedia is absent
    assert.equal(prefersReducedMotion({}), false);
    const noopUnsub = observeReducedMotion(() => {}, {});
    noopUnsub();
  });

  it("caps automatic ambient emblem motion strictly under 5 seconds (WCAG 2.2 SC 2.2.2)", () => {
    assert.ok(EMBLEM_MOTION_LIMIT_MS > 0);
    assert.ok(EMBLEM_MOTION_LIMIT_MS < 5000, `Expected EMBLEM_MOTION_LIMIT_MS < 5000, got ${EMBLEM_MOTION_LIMIT_MS}`);
  });

  it("maps every StatusIndicatorState to a unique non-color shape and localized Chinese label", () => {
    const states = /** @type {const} */ ([
      "blocked",
      "working",
      "done",
      "completed",
      "pending",
      "idle",
      "dirty",
    ]);

    const shapes = new Set();
    for (const state of states) {
      const spec = STATUS_INDICATOR_SPECS[state];
      assert.ok(spec, `Missing spec for state ${state}`);
      assert.ok(!shapes.has(spec.shape), `Duplicate non-color shape "${spec.shape}" for state "${state}"`);
      shapes.add(spec.shape);
      const label = resolveStatusIndicatorLabel(state);
      assert.ok(label.length > 0, `Empty default label for state "${state}"`);
    }

    assert.equal(resolveStatusIndicatorLabel("blocked"), attentionLabelZh("blocked"));
    assert.equal(resolveStatusIndicatorLabel("working"), attentionLabelZh("working"));
    assert.equal(resolveStatusIndicatorLabel("done"), attentionLabelZh("done"));
    assert.equal(resolveStatusIndicatorLabel("idle"), attentionLabelZh("idle"));
    assert.equal(resolveStatusIndicatorLabel("completed"), statusLabelZh("completed"));
    assert.equal(resolveStatusIndicatorLabel("blocked", "待审批"), "待审批");
  });
});

describe("WCAG 2.2 primitive & view integration contracts", () => {
  it("hides non-inline and inline Icon primitives from assistive technology by default with optional accessibilityLabel", async () => {
    const src = await readFile(join(REPO_ROOT, "src/ui/icon.tsx"), "utf8");

    assert.match(src, /accessibilityLabel\?:\s*string;/);
    assert.match(src, /const resolvedLabel = \(\) => own\.accessibilityLabel\?\.trim\(\) \?\? "";/);
    assert.match(src, /<Image\s+accessibilityLabel=\{resolvedLabel\(\)\}/);
    assert.match(src, /applyDecorativeHidden\(imageHostId,\s*decorative\)/);
    assert.match(src, /applyDecorativeHidden\(hostId,\s*decorative\)/);
  });

  it("hides all four hero emblems from assistive technology, checks prefers-reduced-motion, and stops ambient motion under 5s", async () => {
    const src = await readFile(join(REPO_ROOT, "src/ui/animated-emblems.tsx"), "utf8");

    assert.match(src, /prefersReducedMotion\(\)/);
    assert.match(src, /observeReducedMotion\(/);
    assert.match(src, /EMBLEM_MOTION_LIMIT_MS/);
    assert.match(src, /applyDecorativeHidden\(hostId,\s*true\)/);

    for (const emblem of ["ForgeHeroEmblem", "BotHeroEmblem", "ThreadHeroEmblem", "PairingHeroEmblem"]) {
      assert.match(src, new RegExp(`export function ${emblem}\\(`));
    }

    // Every <Image in animated-emblems.tsx must explicitly set accessibilityLabel=""
    const imageMatches = [...src.matchAll(/<Image\b[\s\S]*?\/>/g)];
    assert.equal(imageMatches.length, 8, "Expected 8 decorative <Image> layers across the 4 hero emblems");
    for (const match of imageMatches) {
      assert.match(match[0], /accessibilityLabel=""/, `Hero emblem <Image> must set accessibilityLabel="": ${match[0]}`);
    }
  });

  it("gates ThinkingDots motion in MessageRows.tsx on prefers-reduced-motion and stops pulsing under 5s", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/transcript/MessageRows.tsx"), "utf8");
    assert.match(
      src,
      /import\s*\{[^}]*\bEMBLEM_MOTION_LIMIT_MS\b[^}]*\bobserveReducedMotion\b[^}]*\bprefersReducedMotion\b[^}]*\}\s*from\s*"\.\.\/\.\.\/ui\/a11y-primitives"/,
    );

    const start = src.indexOf("function ThinkingDots(");
    assert.notEqual(start, -1, "Expected ThinkingDots in MessageRows.tsx");
    const end = src.indexOf("\nfunction ", start + 1);
    const thinkingDotsBlock = src.slice(start, end === -1 ? undefined : end);

    assert.match(thinkingDotsBlock, /prefersReducedMotion\(\)/);
    assert.match(thinkingDotsBlock, /observeReducedMotion\(/);
    assert.match(thinkingDotsBlock, /EMBLEM_MOTION_LIMIT_MS/);
    assert.match(thinkingDotsBlock, /clearTimeout\(/);
    assert.match(thinkingDotsBlock, /initialReduced\s*\?\s*undefined\s*:\s*createMotion\(/);
    assert.match(thinkingDotsBlock, /animate\(\)\s*\?\s*dot1\?\.style\s*:\s*undefined/);
    assert.match(thinkingDotsBlock, /animate\(\)\s*\?\s*dot2\?\.style\s*:\s*undefined/);
    assert.match(thinkingDotsBlock, /animate\(\)\s*\?\s*dot3\?\.style\s*:\s*undefined/);
  });

  it("expands the diff annotation + button in ChangesTab.tsx to at least 24x24px (size-6 min-h-6 min-w-6)", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    const annotationBlock = src.slice(src.indexOf("renderAddAnnotation="), src.indexOf("renderAddAnnotation=") + 900);

    assert.match(annotationBlock, /\bsize-6\b/);
    assert.match(annotationBlock, /\bmin-h-6\b/);
    assert.match(annotationBlock, /\bmin-w-6\b/);
    assert.match(annotationBlock, /\bfocusRingClass\b/);
    assert.match(annotationBlock, /\bsize-4\b/, "Compact visual + badge should remain size-4 inside the 24x24px hit target");
  });

  it("exports StatusIndicator from src/ui/index.ts and replaces raw 6px status dots in Transcript, TerminalDock, Sidebar, and CenterHeader", async () => {
    const uiIndex = await readFile(join(REPO_ROOT, "src/ui/index.ts"), "utf8");
    assert.match(uiIndex, /StatusIndicator/);
    assert.match(uiIndex, /from "\.\/status-indicator"/);

    const statusIndicatorSrc = await readFile(join(REPO_ROOT, "src/ui/status-indicator.tsx"), "utf8");
    assert.match(statusIndicatorSrc, /accessibilityLabel=\{resolvedLabel\(\)\}/);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(statusIndicatorSrc), false, "StatusIndicator must not use bare text-primary");

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /<StatusIndicator[\s\S]*?step\(\)\.status === "completed"/);
    assert.doesNotMatch(transcriptSrc, /mt-1\.5 size-1\.5 shrink-0 rounded-full/);

    const terminalDockSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalDock.tsx"), "utf8");
    assert.match(terminalDockSrc, /<StatusIndicator\s+state=\{pane\(\)\.state\}\s+size="sm"\s+surface="terminal"\s*\/>/);
    assert.doesNotMatch(terminalDockSrc, /attentionDotClass/);

    const terminalPaneSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8");
    assert.equal((terminalPaneSrc.match(/<StatusIndicator[\s\S]*?surface="terminal"/g) ?? []).length, 2);
    assert.doesNotMatch(terminalPaneSrc, /attentionDotClass/);

    const agentsTabSrc = await readFile(join(REPO_ROOT, "src/components/review/AgentsTab.tsx"), "utf8");
    assert.equal((agentsTabSrc.match(/<StatusIndicator\b/g) ?? []).length, 2);
    assert.doesNotMatch(agentsTabSrc, /attentionDotClass/);

    const botCardsSrc = await readFile(join(REPO_ROOT, "src/components/transcript/BotCards.tsx"), "utf8");
    assert.equal((botCardsSrc.match(/<StatusIndicator\b/g) ?? []).length, 2);
    assert.doesNotMatch(botCardsSrc, /attentionDotClass/);

    const pendingBoardSrc = await readFile(join(REPO_ROOT, "src/components/PendingBoardDialog.tsx"), "utf8");
    assert.equal((pendingBoardSrc.match(/<StatusIndicator\b/g) ?? []).length, 3);
    assert.doesNotMatch(pendingBoardSrc, /attentionDotClass/);

    const fleetSrc = await readFile(join(REPO_ROOT, "src/fleet.ts"), "utf8");
    assert.doesNotMatch(fleetSrc, /attentionDotClass/);

    const sidebarSrc = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.match(sidebarSrc, /iconStatus:\s*botCounts\(\)\.blocked > 0 \? "blocked" : botCounts\(\)\.working > 0 \? "working" : undefined/);
    assert.match(sidebarSrc, /<StatusIndicator\s+state="blocked"\s+size="sm"\s*\/>/);
    assert.match(sidebarSrc, /<StatusIndicator\s+state=\{currentCard\(\)!\.attention\}\s+size="sm"\s*\/>/);
    assert.doesNotMatch(sidebarSrc, /attentionDotClass/);
    assert.doesNotMatch(sidebarSrc, /size-1\.5 rounded-full bg-danger/);

    const centerHeaderSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(centerHeaderSrc, /<StatusIndicator\s+state=\{attention\(\)\?\.state \?\? "idle"\}\s+size="sm"\s*\/>/);
    assert.match(centerHeaderSrc, /<StatusIndicator\s+state="dirty"\s+size="badge"/);
    assert.match(centerHeaderSrc, /<StatusIndicator\s+state=\{ptyAttention\(\)\}\s+size="badge"/);
    assert.doesNotMatch(centerHeaderSrc, /headerDotClass/);
    assert.doesNotMatch(centerHeaderSrc, /size-1\.5 rounded-full bg-primary/);
  });

  it("renders all seven section titles in AgentsTab.tsx using Heading level 2 (variant='section')", async () => {
    const agentsSrc = await readFile(join(REPO_ROOT, "src/components/review/AgentsTab.tsx"), "utf8");

    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+tone="muted">父线程<\/Heading>/);
    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+tone="muted">工作树<\/Heading>/);
    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+class="tabular-nums">\s*待确认问题 \(\{advisors\(\)\.length\}\)\s*<\/Heading>/);
    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+class="tabular-nums">\s*终端与 CLI 窗格 \(\{panesForThread\(activeSessionId\(\)\)\.length\}\)\s*<\/Heading>/);
    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+class="tabular-nums">\s*子代理 \(\{children\(\)\.length\}\)\s*<\/Heading>/);
    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+class="tabular-nums">\s*Herdr \(hc\) 终端 \(\{herdrTerminals\(\)\.length\}\)\s*<\/Heading>/);
    assert.match(agentsSrc, /<Heading\s+level=\{2\}\s+variant="section"\s+class="tabular-nums">\s*超级代理任务 \(\{workItems\(\)\.length\}\)\s*<\/Heading>/);

    const headingMatches = [...agentsSrc.matchAll(/<Heading\s+level=\{2\}\s+variant="section"/g)];
    assert.equal(headingMatches.length, 7, "Expected exactly 7 level-2 section Headings in AgentsTab.tsx");
  });
});
