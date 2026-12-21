export const INLINE_ICON_NAMES = [
  "paperclip",
  "arrow-up",
  "chevron-left",
  "panel-left",
  "kanban",
  "sliders",
  "diff",
] as const;

export type InlineIconName = (typeof INLINE_ICON_NAMES)[number];

const INLINE_ICON_MARKUP: Record<InlineIconName, string> = {
  paperclip: '<path d="M20.4384 11.0501L12.1484 19.3401C11.1328 20.3557 9.75531 20.9263 8.31906 20.9263C6.8828 20.9263 5.50537 20.3557 4.48978 19.3401C3.47419 18.3245 2.90363 16.9471 2.90363 15.5108C2.90363 14.0746 3.47419 12.6971 4.48978 11.6815L12.7798 3.39154C13.4569 2.71447 14.3752 2.33411 15.3327 2.33411C16.2902 2.33411 17.2084 2.71447 17.8855 3.39154C18.5626 4.0686 18.943 4.98692 18.943 5.94442C18.943 6.90192 18.5626 7.82024 17.8855 8.4973L9.58653 16.7873C9.24799 17.1258 8.78884 17.316 8.31008 17.316C7.83133 17.316 7.37218 17.1258 7.03364 16.7873C6.69511 16.4488 6.50493 15.9896 6.50493 15.5108C6.50493 15.0321 6.69511 14.5729 7.03364 14.2344L14.6928 6.58425" />',
  "arrow-up": '<path d="M12 21V3M5 10L12 3L19 10" />',
  "chevron-left": '<polyline points="15.3334 3.6667 7 12 15.3334 20.3333" />',
  "panel-left": '<rect x="3" y="3" width="18" height="18" rx="2.5" /><line x1="9" y1="3" x2="9" y2="21" />',
  kanban: '<rect x="3" y="4" width="18" height="16" rx="2.5" /><line x1="8.25" y1="8" x2="8.25" y2="15.5" /><line x1="12" y1="8" x2="12" y2="12.5" /><line x1="15.75" y1="8" x2="15.75" y2="14" />',
  sliders: '<line x1="3.5" y1="6.5" x2="9" y2="6.5" /><line x1="13" y1="6.5" x2="20.5" y2="6.5" /><circle cx="11" cy="6.5" r="2" /><line x1="3.5" y1="12" x2="14" y2="12" /><line x1="18" y1="12" x2="20.5" y2="12" /><circle cx="16" cy="12" r="2" /><line x1="3.5" y1="17.5" x2="6" y2="17.5" /><line x1="10" y1="17.5" x2="20.5" y2="17.5" /><circle cx="8" cy="17.5" r="2" />',
  diff: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><line x1="12" y1="7.25" x2="12" y2="12.25" /><line x1="9.5" y1="9.75" x2="14.5" y2="9.75" /><line x1="9.5" y1="15.75" x2="14.5" y2="15.75" />',
};

interface InlineIconSvg {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
  style: {
    display: string;
    width: string;
    height: string;
    flex: string;
    pointerEvents: string;
  };
  innerHTML: string;
}

interface InlineIconHost {
  querySelector(selector: string): InlineIconSvg | null;
  appendChild(node: InlineIconSvg): void;
}

interface InlineIconDocument {
  querySelector(selector: string): InlineIconHost | null;
  createElementNS(namespace: string, name: string): InlineIconSvg;
}

interface InlineIconWindow {
  document: InlineIconDocument;
  parent?: InlineIconWindow;
}
let nextHostId = 0;

export function createInlineIconHostId(name: InlineIconName): string {
  nextHostId += 1;
  return `nsh-inline-icon-${name}-${nextHostId}`;
}

/** Mounts a real SVG inside its laid-out NSH host on the web. */
export function mountInlineIcon(hostId: string, name: InlineIconName, glyphSize = 24): void {
  const globals = globalThis as unknown as { window?: InlineIconWindow; document?: InlineIconDocument };
  const webWindow = globals.window;
  const renderedDocument = webWindow?.parent?.document ?? webWindow?.document ?? globals.document;
  if (!renderedDocument) return;
  const host = renderedDocument.querySelector(`[data-testid="${hostId}"]`);
  if (!host) return;
  const sizeAttr = String(glyphSize);
  const sizePx = `${glyphSize}px`;
  const existing = host.querySelector(`svg[data-nsh-icon]`);
  if (existing) {
    if (existing.getAttribute("data-nsh-icon") === name) {
      if (existing.getAttribute("width") !== sizeAttr) {
        existing.setAttribute("width", sizeAttr);
      }
      if (existing.getAttribute("height") !== sizeAttr) {
        existing.setAttribute("height", sizeAttr);
      }
      if (existing.style.width !== sizePx) {
        existing.style.width = sizePx;
      }
      if (existing.style.height !== sizePx) {
        existing.style.height = sizePx;
      }
      return;
    }
    existing.remove();
  }

  const svg = renderedDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", sizeAttr);
  svg.setAttribute("height", sizeAttr);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-nsh-icon", name);
  svg.style.display = "block";
  svg.style.width = sizePx;
  svg.style.height = sizePx;
  svg.style.flex = "none";
  svg.style.pointerEvents = "none";
  svg.innerHTML = INLINE_ICON_MARKUP[name];
  host.appendChild(svg);
}
