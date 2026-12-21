import { split } from "nsh";
import { ResizablePanelGroup, type ResizablePanelGroupProps } from "nsh/base";
import {
  buildResizeHandleClass,
  buildResizeHandleThumbClass,
  type SplitPanelAxis,
  type SplitPanelTone,
} from "./focus";

export type { SplitPanelAxis, SplitPanelTone };

export interface SplitPanelGroupProps extends ResizablePanelGroupProps {
  /** Visual track/thumb tone: `"default"` for workbench surfaces, `"terminal"` for dark terminal docks. */
  tone?: SplitPanelTone;
}

/**
 * Shared accessible split-pane container wrapping `nsh/base` `ResizablePanelGroup`.
 * Applies WCAG 2.2 focus-visible rings, reduced-motion transitions, tone-matched track colors,
 * and an axis-aware drag thumb (`h-6 w-[3px]` for horizontal, `w-6 h-[3px]` for vertical).
 */
export function SplitPanelGroup(props: SplitPanelGroupProps) {
  const [own, rest] = split(props, ["axis", "tone", "handleClass", "handleThumbClass"]);
  const resolvedAxis = (): SplitPanelAxis => (own.axis === "vertical" ? "vertical" : "horizontal");

  return (
    <ResizablePanelGroup
      {...rest}
      axis={own.axis}
      handleClass={buildResizeHandleClass({ tone: own.tone, extraClass: own.handleClass })}
      handleThumbClass={buildResizeHandleThumbClass({
        axis: resolvedAxis(),
        tone: own.tone,
        extraClass: own.handleThumbClass,
      })}
    />
  );
}
