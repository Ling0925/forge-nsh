import { effect, keymap, Overlay, signal, split, Text, View } from "nsh";
import type { JSX, KeyEvent, ViewRef } from "nsh";
import {
  Button as BaseButton,
  ResizablePanel,
  ResizablePanelGroup,
  type ResizablePanelGroupProps,
} from "nsh/base";
import { elevatedShadow, subtleShadow } from "../theme";
import { createAriaId, syncAriaAttributes } from "./aria";
import {
  buildResizeHandleClass,
  buildResizeHandleThumbClass,
  buildSplitResizeActionButtonClass,
  buildSplitResizePopoverClass,
  buildSplitResizeTriggerClass,
  createOverlayController,
  hasOpenOverlay,
  restoreFocus,
  type SplitPanelAxis,
  type SplitPanelTone,
} from "./focus";
import { Icon } from "./icon";
import { StatusMessage } from "./live-region";
import {
  clampSplitSize,
  computeSplitActionState,
  computeSplitHandlePosition,
  computeSplitPopoverPlacement,
  DEFAULT_FLEX_INITIAL_PERCENT,
  formatSplitActionLabel,
  formatSplitHandleLabel,
  formatSplitResizeAnnouncement,
  formatSplitSizeValue,
  resolveActiveHandles,
  SPLIT_PANEL_COPY,
  type SplitHandleDescriptor,
  type SplitPanelDescriptor,
} from "./split-panel-model";

export type { SplitPanelAxis, SplitPanelTone };

export interface SplitPanelGroupProps extends ResizablePanelGroupProps {
  /** Visual track/thumb tone: `"default"` for workbench surfaces, `"terminal"` for dark terminal docks. */
  tone?: SplitPanelTone;
}

interface PanelElementProps {
  fixed?: boolean;
  visible?: boolean;
  size?: number;
  minSize?: number;
  maxSize?: number;
  onResize?: (event: { size: number }) => void;
  accessibilityLabel?: string;
  children?: JSX.Element;
  [key: string]: unknown;
}

interface PanelNodeLike {
  type?: unknown;
  props?: PanelElementProps;
}

interface ExtractedPanelEntry {
  readonly index: number;
  readonly node: JSX.Element;
  readonly props: PanelElementProps;
}

const TRIGGER_HALF_PX = 12;

function flattenChildren(input: unknown, out: unknown[] = []): unknown[] {
  if (input === null || input === undefined || typeof input === "boolean") {
    return out;
  }
  if (Array.isArray(input)) {
    for (const item of input) {
      flattenChildren(item, out);
    }
    return out;
  }
  out.push(input);
  return out;
}

function isPanelNodeLike(node: unknown): node is PanelNodeLike {
  if (!node || typeof node !== "object") return false;
  const candidate = node as PanelNodeLike;
  if (!candidate.props || typeof candidate.props !== "object") return false;
  if (candidate.type === ResizablePanel) return true;
  const p = candidate.props;
  return (
    typeof p.fixed === "boolean"
    || typeof p.minSize === "number"
    || typeof p.maxSize === "number"
    || typeof p.size === "number"
    || typeof p.onResize === "function"
  );
}

/**
 * Shared accessible split-pane container wrapping `nsh/base` `ResizablePanelGroup`.
 * Applies WCAG 2.2 focus-visible rings, reduced-motion transitions, tone-matched track colors,
 * an axis-aware drag thumb, and a single-pointer click-to-open resize popover per active splitter
 * handle (WCAG 2.2 SC 2.5.7 / Technique G219, SC 2.5.8 >= 24x24px targets, SC 4.1.3 live status).
 */
export function SplitPanelGroup(props: SplitPanelGroupProps) {
  const [own, rest] = split(props, [
    "axis",
    "tone",
    "handleClass",
    "handleThumbClass",
    "class",
    "style",
    "children",
  ]);
  const resolvedAxis = (): SplitPanelAxis => (own.axis === "vertical" ? "vertical" : "horizontal");
  const resolvedTone = (): SplitPanelTone => (own.tone === "terminal" ? "terminal" : "default");

  const localSizes = signal<Record<number, number>>({});
  const containerWidth = signal(0);
  const containerHeight = signal(0);
  const activeHandleId = signal<string | null>(null);
  const announcement = signal("");

  const initialSizes: Record<number, number> = {};
  const triggerRefs = new Map<string, ViewRef>();
  const triggerTestIds = new Map<string, string>();
  const popoverId = createAriaId("split-resize-popover");
  let lastOpenedHandleId: string | null = null;
  let firstActionRef: ViewRef | undefined;

  const getTriggerTestId = (handleId: string): string => {
    let tid = triggerTestIds.get(handleId);
    if (!tid) {
      tid = createAriaId(`split-trigger-${handleId}`);
      triggerTestIds.set(handleId, tid);
    }
    return tid;
  };

  const containerAxisSize = (): number | undefined => {
    const dim = resolvedAxis() === "vertical" ? containerHeight() : containerWidth();
    return dim > 0 ? dim : undefined;
  };

  const extractedEntries = (): ExtractedPanelEntry[] => {
    const flat = flattenChildren(own.children);
    const entries: ExtractedPanelEntry[] = [];
    let panelIndex = 0;
    for (const child of flat) {
      if (!isPanelNodeLike(child)) continue;
      const p = child.props ?? {};
      if (initialSizes[panelIndex] === undefined) {
        if (typeof p.size === "number" && Number.isFinite(p.size)) {
          initialSizes[panelIndex] = Math.round(p.size);
        } else if (p.fixed !== true) {
          initialSizes[panelIndex] = DEFAULT_FLEX_INITIAL_PERCENT;
        }
      }
      entries.push({
        index: panelIndex,
        node: child as unknown as JSX.Element,
        props: p,
      });
      panelIndex += 1;
    }
    return entries;
  };

  const panelDescriptors = (): SplitPanelDescriptor[] =>
    extractedEntries().map((entry) => ({
      index: entry.index,
      fixed: entry.props.fixed === true,
      visible: entry.props.visible !== false,
      size: typeof entry.props.size === "number" ? entry.props.size : undefined,
      defaultSize: initialSizes[entry.index],
      minSize: typeof entry.props.minSize === "number" ? entry.props.minSize : undefined,
      maxSize: typeof entry.props.maxSize === "number" ? entry.props.maxSize : undefined,
      controlled: typeof entry.props.onResize === "function",
      label: typeof entry.props.accessibilityLabel === "string"
        ? entry.props.accessibilityLabel
        : undefined,
    }));

  const activeHandles = (): SplitHandleDescriptor[] =>
    resolveActiveHandles(panelDescriptors(), {
      localSizes: localSizes(),
      defaultSizes: initialSizes,
      containerSize: containerAxisSize(),
    });

  const activeHandle = (): SplitHandleDescriptor | undefined => {
    const id = activeHandleId();
    if (!id) return undefined;
    return activeHandles().find((handle) => handle.id === id);
  };

  const closePopover = () => {
    const closingId = activeHandleId();
    if (closingId === null) return;
    lastOpenedHandleId = closingId;
    activeHandleId.set(null);
    const triggerRef = triggerRefs.get(closingId);
    if (triggerRef && hasOpenOverlay()) {
      // When nested inside a parent drawer/modal, ensure focus still returns to the trigger.
      restoreFocus(triggerRef);
    }
  };

  const togglePopover = (handleId: string) => {
    if (activeHandleId() === handleId) {
      closePopover();
      return;
    }
    lastOpenedHandleId = handleId;
    firstActionRef = undefined;
    activeHandleId.set(handleId);
  };

  const controller = createOverlayController({
    prefix: "split-resize-popover",
    isOpen: () => activeHandleId() !== null,
    onClose: closePopover,
    getInitialFocus: () => firstActionRef,
    getReturnFocus: () => (lastOpenedHandleId ? triggerRefs.get(lastOpenedHandleId) : undefined),
    bindEscape: (handler) => keymap.bind("escape", handler, { when: "always", overFocused: true }),
  });

  effect(() => controller.sync(activeHandleId() !== null));

  // Close popover if its handle disappears (e.g. sidebar collapsed or inspector closed).
  effect(() => {
    const id = activeHandleId();
    if (id !== null && !activeHandles().some((handle) => handle.id === id)) {
      activeHandleId.set(null);
    }
  });

  // Synchronize aria-expanded / aria-controls onto each trigger button on web DOM.
  effect(() => {
    const openId = activeHandleId();
    const handles = activeHandles();
    const timer = setTimeout(() => {
      for (const handle of handles) {
        syncAriaAttributes(getTriggerTestId(handle.id), {
          "aria-expanded": openId === handle.id,
          "aria-controls": popoverId,
        });
      }
    }, 0);
    return () => clearTimeout(timer);
  });

  const updateLocalSize = (panelIndex: number, size: number) => {
    localSizes.update((prev) => ({
      ...prev,
      [panelIndex]: Math.round(size),
    }));
  };

  const applyHandleResize = (
    handle: SplitHandleDescriptor,
    nextSize: number,
    options?: { readonly isReset?: boolean },
  ) => {
    const clamped = clampSplitSize(nextSize, handle.minSize, handle.maxSize);
    const entries = extractedEntries();
    const handles = activeHandles();

    if (handle.controlled) {
      const targetEntry = entries.find((entry) => entry.index === handle.targetPanelIndex);
      targetEntry?.props.onResize?.({ size: clamped });
    } else if (handle.unit === "percent") {
      if (options?.isReset) {
        localSizes.update((prev) => {
          const next = { ...prev };
          delete next[handle.leadingPanelIndex];
          delete next[handle.trailingPanelIndex];
          return next;
        });
      } else {
        localSizes.update((prev) => ({
          ...prev,
          [handle.leadingPanelIndex]: clamped,
          [handle.trailingPanelIndex]: 100 - clamped,
        }));
      }
    } else {
      updateLocalSize(handle.targetPanelIndex, clamped);
    }

    announcement.set(
      formatSplitResizeAnnouncement(handle, clamped, resolvedAxis(), handles.length),
    );
  };

  const renderCoordinatedChildren = (): JSX.Element => {
    const flat = flattenChildren(own.children);
    const overrides = localSizes();
    let panelIndex = 0;

    return flat.map((child) => {
      if (!isPanelNodeLike(child)) {
        return child as JSX.Element;
      }
      const idx = panelIndex;
      panelIndex += 1;
      const p = child.props ?? {};

      // Controlled panels (e.g. App.tsx) keep their exact props & drag callbacks intact.
      if (typeof p.onResize === "function") {
        return child as unknown as JSX.Element;
      }

      // Uncontrolled fixed panels (e.g. FilesTab.tsx) coordinate local size state.
      if (p.fixed === true) {
        const nextSize = overrides[idx] ?? p.size;
        return (
          <ResizablePanel
            {...(p as Record<string, unknown>)}
            fixed
            size={nextSize}
            onResize={(event: { size: number }) => {
              updateLocalSize(idx, Math.round(event.size));
            }}
          >
            {p.children}
          </ResizablePanel>
        );
      }

      // Uncontrolled flexible panels (e.g. TerminalDock.tsx) apply local ratio overrides when resized.
      const flexOverride = overrides[idx];
      if (flexOverride !== undefined) {
        return (
          <ResizablePanel
            {...(p as Record<string, unknown>)}
            size={flexOverride}
            onResize={(event: { size: number }) => {
              const axisDim = containerAxisSize();
              if (axisDim && axisDim > 0) {
                const pct = Math.round((event.size / axisDim) * 100);
                updateLocalSize(idx, clampSplitSize(pct, 20, 80));
              }
            }}
          >
            {p.children}
          </ResizablePanel>
        );
      }

      return child as unknown as JSX.Element;
    }) as unknown as JSX.Element;
  };

  const buildTriggerAnchorStyle = (handle: SplitHandleDescriptor): Record<string, unknown> => {
    const pos = computeSplitHandlePosition(handle, resolvedAxis());
    const axisDim = containerAxisSize();

    if (pos.unit === "percent") {
      if (axisDim && axisDim > 0) {
        const pxOffset = Math.max(0, Math.round((pos.offset / 100) * axisDim) - TRIGGER_HALF_PX);
        return { [pos.edge]: pxOffset };
      }
      const marginKey = pos.edge === "left"
        ? "marginLeft"
        : pos.edge === "right"
          ? "marginRight"
          : pos.edge === "top"
            ? "marginTop"
            : "marginBottom";
      return {
        [pos.edge]: `${pos.offset}%`,
        [marginKey]: -TRIGGER_HALF_PX,
      };
    }

    return {
      [pos.edge]: Math.max(0, Math.round(pos.offset) - TRIGGER_HALF_PX),
    };
  };

  const handlePopoverKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape") {
      controller.handleEscape();
    }
  };

  const activeAnchorRef = (): ViewRef | undefined => {
    const id = activeHandleId();
    return id ? triggerRefs.get(id) : undefined;
  };

  const currentActionState = () => {
    const handle = activeHandle();
    return handle ? computeSplitActionState(handle) : undefined;
  };

  return (
    <View
      class={`relative ${own.class ?? ""}`}
      style={own.style}
      onLayout={(event) => {
        containerWidth.set(Math.round(event.bounds.size.width));
        containerHeight.set(Math.round(event.bounds.size.height));
      }}
    >
      <ResizablePanelGroup
        {...rest}
        axis={own.axis}
        class="h-full w-full"
        handleClass={buildResizeHandleClass({ tone: own.tone, extraClass: own.handleClass })}
        handleThumbClass={buildResizeHandleThumbClass({
          axis: resolvedAxis(),
          tone: own.tone,
          extraClass: own.handleThumbClass,
        })}
      >
        {renderCoordinatedChildren()}
      </ResizablePanelGroup>

      <If when={activeHandles().length > 0}>
        <View class="pointer-events-none absolute inset-0 z-20">
          <Each of={activeHandles()} key={(handle) => handle.id}>
            {(handle) => {
              const isOpen = () => activeHandleId() === handle().id;
              const label = () => formatSplitHandleLabel(handle(), resolvedAxis(), activeHandles().length);
              const stripClass = () =>
                resolvedAxis() === "vertical"
                  ? "pointer-events-none absolute left-0 right-0 items-center justify-center"
                  : "pointer-events-none absolute bottom-0 top-0 items-center justify-center";
              return (
                <View class={stripClass()} style={buildTriggerAnchorStyle(handle())}>
                  <BaseButton
                    ref={(ref) => { triggerRefs.set(handle().id, ref); }}
                    testID={getTriggerTestId(handle().id)}
                    selected={isOpen()}
                    accessibilityLabel={label()}
                    tooltip={label()}
                    onPress={() => togglePopover(handle().id)}
                    class={buildSplitResizeTriggerClass({
                      axis: resolvedAxis(),
                      tone: resolvedTone(),
                      open: isOpen(),
                    })}
                    style={{ boxShadow: subtleShadow() }}
                  >
                    <Icon
                      name="sliders"
                      size="xs"
                      tone={resolvedTone() === "terminal" ? "inherit" : isOpen() ? "default" : "muted"}
                    />
                  </BaseButton>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      <If when={activeHandle() !== undefined && activeAnchorRef() !== undefined}>
        <Overlay
          anchor={activeAnchorRef()}
          placement={computeSplitPopoverPlacement(activeHandle()!, resolvedAxis())}
          align="center"
          offset={8}
          margin={12}
          onPressOutside={closePopover}
          onCancel={controller.handleEscape}
        >
          <View
            role="dialog"
            testID={popoverId}
            focusable
            captureKeys={["escape"]}
            onKeyDown={handlePopoverKeyDown}
            accessibilityLabel={formatSplitHandleLabel(activeHandle()!, resolvedAxis(), activeHandles().length)}
            class={buildSplitResizePopoverClass({ tone: resolvedTone() })}
            style={{ boxShadow: elevatedShadow() }}
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text
                class={`text-[12px] font-semibold leading-4 ${
                  resolvedTone() === "terminal" ? "text-terminal-fg" : "text-foreground"
                }`}
              >
                {formatSplitHandleLabel(activeHandle()!, resolvedAxis(), activeHandles().length)}
              </Text>
              <Text
                class={`font-mono text-[11px] leading-4 tabular-nums ${
                  resolvedTone() === "terminal" ? "text-terminal-muted" : "text-muted-foreground"
                }`}
              >
                {formatSplitSizeValue(currentActionState()!.currentSize, currentActionState()!.unit)}
              </Text>
            </View>

            <View class="flex-row items-center gap-1.5">
              <BaseButton
                ref={(ref) => { firstActionRef = ref; }}
                disabled={!currentActionState()!.canShrink}
                accessibilityLabel={formatSplitActionLabel("shrink", resolvedAxis(), currentActionState()!.unit)}
                onPress={() => applyHandleResize(activeHandle()!, currentActionState()!.shrinkSize)}
                class={`flex-1 ${buildSplitResizeActionButtonClass({ tone: resolvedTone() })}`}
              >
                <Icon
                  name={resolvedAxis() === "vertical" ? "arrow-up" : "chevron-left"}
                  size="xs"
                  tone={currentActionState()!.canShrink ? "inherit" : "disabled"}
                />
                <Text class="text-[12px] font-medium leading-4">
                  {SPLIT_PANEL_COPY.shrink}
                </Text>
              </BaseButton>

              <BaseButton
                disabled={!currentActionState()!.canExpand}
                accessibilityLabel={formatSplitActionLabel("expand", resolvedAxis(), currentActionState()!.unit)}
                onPress={() => applyHandleResize(activeHandle()!, currentActionState()!.expandSize)}
                class={`flex-1 ${buildSplitResizeActionButtonClass({ tone: resolvedTone() })}`}
              >
                <Text class="text-[12px] font-medium leading-4">
                  {SPLIT_PANEL_COPY.expand}
                </Text>
                <Icon
                  name={resolvedAxis() === "vertical" ? "arrow-down" : "chevron-right"}
                  size="xs"
                  tone={currentActionState()!.canExpand ? "inherit" : "disabled"}
                />
              </BaseButton>
            </View>

            <View class="flex-row items-center gap-1.5">
              <Each of={currentActionState()!.presets} key={(preset) => preset.key}>
                {(preset) => {
                  const isActive = () => currentActionState()!.activePreset === preset().key;
                  return (
                    <BaseButton
                      selected={isActive()}
                      accessibilityLabel={`${preset().label}（${formatSplitSizeValue(preset().size, currentActionState()!.unit)}）`}
                      onPress={() => applyHandleResize(activeHandle()!, preset().size)}
                      class={`flex-1 ${buildSplitResizeActionButtonClass({
                        tone: resolvedTone(),
                        active: isActive(),
                      })}`}
                    >
                      <Text
                        class={`text-[12px] font-medium leading-4 ${
                          isActive() ? "text-primary-foreground" : ""
                        }`}
                      >
                        {preset().label}
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>

            <BaseButton
              disabled={!currentActionState()!.canReset}
              accessibilityLabel={formatSplitActionLabel("reset", resolvedAxis(), currentActionState()!.unit)}
              onPress={() => applyHandleResize(activeHandle()!, currentActionState()!.resetSize, { isReset: true })}
              class={`w-full ${buildSplitResizeActionButtonClass({ tone: resolvedTone() })}`}
            >
              <Icon
                name="refresh"
                size="xs"
                tone={currentActionState()!.canReset ? "inherit" : "disabled"}
              />
              <Text class="text-[12px] font-medium leading-4">
                {SPLIT_PANEL_COPY.reset}
              </Text>
            </BaseButton>
          </View>
        </Overlay>
      </If>

      <StatusMessage
        politeness="polite"
        message={announcement()}
        class="sr-only"
      />
    </View>
  );
}
