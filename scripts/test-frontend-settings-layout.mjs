import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const { resolveSegmentedControlLayout } = await import("../src/ui/segmented-control-layout.ts");
const {
  resolveHerdrCommandRowLayout,
  resolveProviderEditorLayout,
  resolveSourceCardLayout,
} = await import("../src/settings/layout.ts");

describe("SegmentedControl responsive overflow layout helper", () => {
  it("preserves default w-fit non-wrapping behavior when overflow is omitted or 'none'", () => {
    const defaults = resolveSegmentedControlLayout();
    assert.equal(defaults.wrapInScroll, false);
    assert.equal(defaults.stretchItems, false);
    assert.match(defaults.groupClass, /\bw-fit\b/);
    assert.match(defaults.groupClass, /\bflex-row\b/);
    assert.match(defaults.groupClass, /\bborder-border\b/);
    assert.doesNotMatch(defaults.groupClass, /\bflex-wrap\b/);
    assert.doesNotMatch(defaults.groupClass, /\bmax-w-full\b/);

    const explicitNone = resolveSegmentedControlLayout({ overflow: "none", fullWidth: true, className: "my-extra" });
    assert.equal(explicitNone.wrapInScroll, false);
    assert.equal(explicitNone.stretchItems, true);
    assert.match(explicitNone.groupClass, /\bw-full\b/);
    assert.match(explicitNone.groupClass, /\bmy-extra\b/);
    assert.doesNotMatch(explicitNone.groupClass, /\bflex-wrap\b/);
  });

  it("supports opt-in wrap overflow without altering single-row w-fit desktop sizing", () => {
    const wrapped = resolveSegmentedControlLayout({ overflow: "wrap" });
    assert.equal(wrapped.wrapInScroll, false);
    assert.equal(wrapped.stretchItems, false);
    assert.match(wrapped.groupClass, /\bw-fit\b/);
    assert.match(wrapped.groupClass, /\bmax-w-full\b/);
    assert.match(wrapped.groupClass, /\bflex-wrap\b/);
    assert.match(wrapped.groupClass, /\bflex-row\b/);

    const wrappedFull = resolveSegmentedControlLayout({ overflow: "wrap", fullWidth: true });
    assert.equal(wrappedFull.wrapInScroll, false);
    assert.equal(wrappedFull.stretchItems, true);
    assert.match(wrappedFull.groupClass, /\bw-full\b/);
    assert.match(wrappedFull.groupClass, /\bflex-wrap\b/);
  });

  it("supports opt-in horizontal scroll overflow and disables item stretching so options remain scrollable", () => {
    const scrolled = resolveSegmentedControlLayout({ overflow: "scroll", fullWidth: true, className: "custom" });
    assert.equal(scrolled.wrapInScroll, true);
    assert.equal(scrolled.stretchItems, false);
    assert.match(scrolled.groupClass, /\bw-fit\b/);
    assert.match(scrolled.groupClass, /\bflex-row\b/);
    assert.match(scrolled.groupClass, /\bcustom\b/);
    assert.doesNotMatch(scrolled.groupClass, /\bflex-wrap\b/);
  });
});

describe("Settings responsive layout helpers (SourceCard, ProviderEditor, Herdr command row)", () => {
  it("keeps SourceCard inline hover-reveal only on regular hover-capable viewports and stacks on compact or touch", () => {
    const desktopHover = resolveSourceCardLayout({ isRegular: true, hoverCapable: true });
    assert.equal(desktopHover.inlineActions, true);
    assert.equal(desktopHover.revealOnHover, true);
    assert.match(desktopHover.rowClass, /\bflex-row\b/);
    assert.match(desktopHover.summaryButtonClass, /\bflex-1\b/);
    assert.match(desktopHover.actionsClass, /\bshrink-0\b/);

    for (const state of [
      { isRegular: false, hoverCapable: true },
      { isRegular: true, hoverCapable: false },
      { isRegular: false, hoverCapable: false },
    ]) {
      const stacked = resolveSourceCardLayout(state);
      assert.equal(stacked.inlineActions, false, JSON.stringify(state));
      assert.equal(stacked.revealOnHover, false, JSON.stringify(state));
      assert.match(stacked.rowClass, /\bflex-col\b/, JSON.stringify(state));
      assert.match(stacked.summaryButtonClass, /\bw-full\b/, JSON.stringify(state));
      assert.match(stacked.actionsClass, /\bflex-wrap\b/, JSON.stringify(state));
    }
  });

  it("switches ProviderEditor padding and region/protocol selectors between regular fixed widths and compact full width", () => {
    const regular = resolveProviderEditorLayout(true);
    assert.equal(regular.cardPaddingClass, "p-6");
    assert.match(regular.fieldRowClass, /\bflex-row\b/);
    assert.match(regular.primaryFieldClass, /\bflex-1\b/);
    assert.equal(regular.regionFieldClass, undefined);
    assert.deepEqual(regular.regionFieldStyle, { width: 220, maxWidth: "100%" });
    assert.equal(regular.protocolFieldClass, undefined);
    assert.deepEqual(regular.protocolFieldStyle, { width: 240, maxWidth: "100%" });

    const compact = resolveProviderEditorLayout(false);
    assert.equal(compact.cardPaddingClass, "p-4");
    assert.match(compact.fieldRowClass, /\bflex-col\b/);
    assert.match(compact.primaryFieldClass, /\bw-full\b/);
    assert.equal(compact.regionFieldClass, "w-full");
    assert.equal(compact.regionFieldStyle, undefined);
    assert.equal(compact.protocolFieldClass, "w-full");
    assert.equal(compact.protocolFieldStyle, undefined);
  });

  it("stacks Herdr command input and launch button on compact viewports while keeping shrink-0 in both modes", () => {
    const regular = resolveHerdrCommandRowLayout(true);
    assert.match(regular.rowClass, /\bflex-row\b/);
    assert.match(regular.inputClass, /\bmin-w-0\b/);
    assert.match(regular.inputClass, /\bflex-1\b/);
    assert.match(regular.buttonClass, /\bshrink-0\b/);

    const compact = resolveHerdrCommandRowLayout(false);
    assert.match(compact.rowClass, /\bflex-col\b/);
    assert.match(compact.inputClass, /\bw-full\b/);
    assert.match(compact.buttonClass, /\bw-full\b/);
    assert.match(compact.buttonClass, /\bshrink-0\b/);
  });
});

describe("Settings responsive component wiring & guardrails", () => {
  it("wires SegmentedControl overflow, GeneralSettings timeoutPresets wrap, ProviderSettings, and IntegrationsSettings while preserving guardrails", async () => {
    const [segmentedSrc, generalSrc, providerSrc, integrationsSrc, settingsSrc, buttonSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/ui/segmented-control.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/GeneralSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/ProviderSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/IntegrationsSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Settings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/ui/button.tsx"), "utf8"),
    ]);

    // SegmentedControl: opt-in overflow prop, Scroll support, 36px compact touch target preserved
    assert.match(segmentedSrc, /overflow\?: SegmentedControlOverflow/);
    assert.match(segmentedSrc, /resolveSegmentedControlLayout\(/);
    assert.match(segmentedSrc, /<Scroll horizontal/);
    assert.match(segmentedSrc, /minHeight:\s*isRegular\(\)\s*\?\s*32\s*:\s*36/);

    // GeneralSettings: timeoutPresets uses overflow="wrap"
    assert.match(
      generalSrc,
      /<SegmentedControl[\s\S]{0,160}accessibilityLabel="空闲请求超时 预设"[\s\S]{0,120}overflow="wrap"[\s\S]{0,160}options=\{timeoutPresets\}/,
    );

    // ProviderSettings: SourceCard and ProviderEditor wire responsive layout helpers and preserve hover gating
    assert.match(providerSrc, /resolveSourceCardLayout\(/);
    assert.match(providerSrc, /resolveProviderEditorLayout\(/);
    assert.match(providerSrc, /intentRevealClassFor\(layout\(\)\.revealOnHover\)/);

    // IntegrationsSettings: Herdr command row wires responsive layout helper
    assert.match(integrationsSrc, /resolveHerdrCommandRowLayout\(isRegular\(\)\)/);
    assert.match(integrationsSrc, /class=\{herdrRowLayout\(\)\.rowClass\}/);
    assert.match(integrationsSrc, /class=\{herdrRowLayout\(\)\.inputClass\}/);
    assert.match(integrationsSrc, /class=\{herdrRowLayout\(\)\.buttonClass\}/);

    // Guardrails: Settings outer shell keeps overflow-hidden and Button preserves compact min-h-9 targets
    assert.match(settingsSrc, /h-full w-full overflow-hidden bg-background/);
    assert.match(buttonSrc, /xs:\s*"min-h-9 px-3 py-1\.5"/);
  });
});
