import {
  createElement,
  createSvgIcon,
} from "./dom";
import {
  EditorStateController,
  getEditorPagePathValue,
  getCurrentEditorPage,
  type EditorDocumentSnapshot,
} from "./editor-model";
import {
  createEditorArchive,
  importEditorArchive,
  MAX_EDITOR_ARCHIVE_IMPORT_BYTES,
} from "./editor-archive";
import { getSourceLineAtTextOffset } from "./editor-preview-sync";

type EditorWindowOptions = {
  host: HTMLElement;
  textarea: HTMLTextAreaElement;
  controller: EditorStateController;
  externalWindow?: boolean;
  onRequestClose?: () => void;
  onRequestOpenExternal?: () => void;
  onRequestInstall?: () => void | Promise<void>;
  subscribeInstallAvailability?: (
    listener: (available: boolean) => void,
  ) => () => void;
  onCursorLineChange?: (line: number) => void;
  onFollowCursorChange?: (enabled: boolean) => void;
};

export type EditorWindowHandle = {
  root: HTMLElement;
  setOpen(open: boolean): void;
  focusEditor(): void;
  destroy(): void;
};

export type EditorHostAccessibilityState = {
  inert: boolean;
  ariaHidden: "true" | null;
};

export function getEditorHostAccessibilityState(
  open: boolean,
  externalWindow = false,
): EditorHostAccessibilityState {
  const accessible = open || externalWindow;
  return {
    inert: !accessible,
    ariaHidden: accessible ? null : "true",
  };
}

type WindowRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type EditorWorkspaceDockLayout = {
  placement: Exclude<EditorDockPlacement, "floating">;
  size: number;
};

type ViewportSize = {
  width: number;
  height: number;
};

type Point = {
  x: number;
  y: number;
};

export type EditorDockPlacement =
  | "floating"
  | "left"
  | "right"
  | "top"
  | "bottom";

type EditorWindowState = {
  dockPlacement: EditorDockPlacement;
  floatingRect: WindowRect;
  dockWidth: number;
  dockHeight: number;
};

type PersistedEditorWindowState = {
  dockPlacement: EditorDockPlacement;
  floatingRect: WindowRect;
  dockWidth: number;
  dockHeight: number;
};

const WINDOW_STORAGE_KEY = "smdp-editor-window-state";
const LEGACY_RECT_STORAGE_KEY = "smdp-editor-window-rect";
const FOLLOW_CURSOR_STORAGE_KEY = "smdp-editor-follow-cursor";
const MOBILE_QUERY = "(max-width: 959px)";
const MIN_WIDTH = 340;
const MIN_HEIGHT = 260;
const DEFAULT_WIDTH = 560;
const DEFAULT_HEIGHT = 520;
const DEFAULT_DOCK_HEIGHT = 360;
const WINDOW_MARGIN = 16;
const SNAP_THRESHOLD = 96;
const EDITOR_DOCK_CLASSES = [
  "editor-dock-left",
  "editor-dock-right",
  "editor-dock-top",
  "editor-dock-bottom",
] as const;
const EDITOR_DOCK_PROPERTIES = [
  "--editor-dock-left",
  "--editor-dock-right",
  "--editor-dock-top",
  "--editor-dock-bottom",
] as const;

const DRAG_ICON_PATH =
  "M7 5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm10-11a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z";
const CLOSE_ICON_PATH =
  "M17.53 6.47a.75.75 0 0 0-1.06 0L12 10.94 7.53 6.47a.75.75 0 0 0-1.06 1.06L10.94 12l-4.47 4.47a.75.75 0 0 0 1.06 1.06L12 13.06l4.47 4.47a.75.75 0 0 0 1.06-1.06L13.06 12l4.47-4.47a.75.75 0 0 0 0-1.06Z";
const EXTERNAL_ICON_PATH =
  "M14 4a1 1 0 1 0 0 2h2.586L11.293 11.293a1 1 0 1 0 1.414 1.414L18 7.414V10a1 1 0 1 0 2 0V4h-6ZM6 6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4a1 1 0 1 0-2 0v4H6V8h4a1 1 0 1 0 0-2H6Z";
const INSTALL_ICON_PATH =
  "M12 3a1 1 0 0 1 1 1v8.586l2.293-2.293a1 1 0 1 1 1.414 1.414l-4 4a1 1 0 0 1-1.414 0l-4-4a1 1 0 1 1 1.414-1.414L11 12.586V4a1 1 0 0 1 1-1ZM5 19a1 1 0 1 0 0 2h14a1 1 0 1 0 0-2H5Z";
const ADD_ICON_PATH =
  "M12 5a1 1 0 0 1 1 1v5h5a1 1 0 1 1 0 2h-5v5a1 1 0 1 1-2 0v-5H6a1 1 0 1 1 0-2h5V6a1 1 0 0 1 1-1Z";
const DELETE_ICON_PATH =
  "M9 3a1 1 0 0 0-1 1v1H5a1 1 0 1 0 0 2h.583l.81 10.53A2 2 0 0 0 8.386 20h7.228a2 2 0 0 0 1.993-1.47L18.417 7H19a1 1 0 1 0 0-2h-3V4a1 1 0 0 0-1-1H9Zm5 2h-4V5h4V5Zm-5.61 2h7.22l-.77 10H9.16l-.77-10Z";
const PAGES_ICON_PATH =
  "M5 5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5Zm9 0a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2V5Z";
const MORE_ICON_PATH =
  "M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z";
const BOOK_ICON_PATH =
  "M4 5.5A2.5 2.5 0 0 1 6.5 3H11a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 19.5v-14Zm16 0A2.5 2.5 0 0 0 17.5 3H15v14h2.5a2.5 2.5 0 0 1 2.5 2.5v-14Z";
const UPLOAD_ICON_PATH =
  "M12 21a1 1 0 0 1-1-1v-8.586l-2.293 2.293a1 1 0 1 1-1.414-1.414l4-4a1 1 0 0 1 1.414 0l4 4a1 1 0 1 1-1.414 1.414L13 11.414V20a1 1 0 0 1-1 1ZM5 5a1 1 0 1 0 0 2h14a1 1 0 1 0 0-2H5Z";

function readFollowCursorPreference(): boolean {
  try {
    return window.localStorage.getItem(FOLLOW_CURSOR_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

function persistFollowCursorPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(
      FOLLOW_CURSOR_STORAGE_KEY,
      enabled ? "on" : "off",
    );
  } catch {
    // Ignore persistence failures.
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function getViewportSize(): ViewportSize {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

function isEditorDockPlacement(value: unknown): value is EditorDockPlacement {
  return value === "floating" || value === "left" || value === "right" ||
    value === "top" || value === "bottom";
}

export function getEditorWorkspaceDockLayout(
  open: boolean,
  compact: boolean,
  externalWindow: boolean,
  placement: EditorDockPlacement,
  rect: WindowRect,
): EditorWorkspaceDockLayout | null {
  if (!open || compact || externalWindow || placement === "floating") {
    return null;
  }
  return {
    placement,
    size: placement === "left" || placement === "right"
      ? rect.width
      : rect.height,
  };
}

function applyEditorWorkspaceDockLayout(
  target: HTMLElement,
  layout: EditorWorkspaceDockLayout | null,
): void {
  target.classList.remove(...EDITOR_DOCK_CLASSES);
  for (const property of EDITOR_DOCK_PROPERTIES) {
    target.style.removeProperty(property);
  }
  target.classList.toggle("has-docked-editor", layout !== null);
  if (!layout) return;

  target.classList.add(`editor-dock-${layout.placement}`);
  target.style.setProperty(`--editor-dock-${layout.placement}`, `${layout.size}px`);
}

function clampDockWidth(width: number, viewport: ViewportSize): number {
  const maxWidth = Math.max(MIN_WIDTH, viewport.width - MIN_WIDTH);
  return clamp(width, MIN_WIDTH, maxWidth);
}

function clampDockHeight(height: number, viewport: ViewportSize): number {
  const maxHeight = Math.max(MIN_HEIGHT, viewport.height - MIN_HEIGHT);
  return clamp(height, MIN_HEIGHT, maxHeight);
}

function constrainFloatingRect(
  rect: WindowRect,
  viewport: ViewportSize,
): WindowRect {
  const maxWidth = Math.max(MIN_WIDTH, viewport.width - WINDOW_MARGIN * 2);
  const maxHeight = Math.max(MIN_HEIGHT, viewport.height - WINDOW_MARGIN * 2);
  const width = clamp(rect.width, MIN_WIDTH, maxWidth);
  const height = clamp(rect.height, MIN_HEIGHT, maxHeight);
  const left = clamp(
    rect.left,
    WINDOW_MARGIN,
    viewport.width - width - WINDOW_MARGIN,
  );
  const top = clamp(
    rect.top,
    WINDOW_MARGIN,
    viewport.height - height - WINDOW_MARGIN,
  );
  return { left, top, width, height };
}

function buildDefaultFloatingRect(viewport: ViewportSize): WindowRect {
  return constrainFloatingRect(
    {
      left: viewport.width - DEFAULT_WIDTH - 72,
      top: 72,
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
    },
    viewport,
  );
}

function normalizeWindowState(
  state: EditorWindowState,
  viewport: ViewportSize,
): EditorWindowState {
  return {
    dockPlacement: state.dockPlacement,
    floatingRect: constrainFloatingRect(state.floatingRect, viewport),
    dockWidth: clampDockWidth(state.dockWidth, viewport),
    dockHeight: clampDockHeight(state.dockHeight, viewport),
  };
}

function buildDefaultWindowState(viewport: ViewportSize): EditorWindowState {
  return normalizeWindowState(
    {
      dockPlacement: "right",
      floatingRect: buildDefaultFloatingRect(viewport),
      dockWidth: DEFAULT_WIDTH,
      dockHeight: DEFAULT_DOCK_HEIGHT,
    },
    viewport,
  );
}

function readPersistedLegacyRect(): WindowRect | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_RECT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as WindowRect;
    if (
      typeof parsed.left !== "number" ||
      typeof parsed.top !== "number" ||
      typeof parsed.width !== "number" ||
      typeof parsed.height !== "number"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function readPersistedState(): EditorWindowState | null {
  const viewport = getViewportSize();

  try {
    const raw = window.localStorage.getItem(WINDOW_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PersistedEditorWindowState;
      if (
        parsed &&
        isEditorDockPlacement(parsed.dockPlacement) &&
        parsed.floatingRect &&
        typeof parsed.floatingRect.left === "number" &&
        typeof parsed.floatingRect.top === "number" &&
        typeof parsed.floatingRect.width === "number" &&
        typeof parsed.floatingRect.height === "number" &&
        typeof parsed.dockWidth === "number" &&
        typeof parsed.dockHeight === "number"
      ) {
        const normalized = normalizeWindowState(parsed, viewport);
        if (normalized.dockPlacement === "floating") {
          normalized.dockPlacement = "right";
          normalized.dockWidth = normalized.floatingRect.width;
        }
        return normalized;
      }
    }
  } catch {
    // Ignore malformed persisted state.
  }

  const legacyRect = readPersistedLegacyRect();
  if (!legacyRect) {
    return null;
  }

  const normalizedRect = constrainFloatingRect(legacyRect, viewport);
  return normalizeWindowState(
    {
      dockPlacement: "right",
      floatingRect: normalizedRect,
      dockWidth: normalizedRect.width,
      dockHeight: normalizedRect.height,
    },
    viewport,
  );
}

function persistState(state: EditorWindowState): void {
  try {
    const normalized = normalizeWindowState(state, getViewportSize());
    window.localStorage.setItem(
      WINDOW_STORAGE_KEY,
      JSON.stringify(normalized),
    );
  } catch {
    // Ignore persistence failures.
  }
}

function applyRectStyles(target: HTMLElement, rect: WindowRect): void {
  target.style.left = `${rect.left}px`;
  target.style.top = `${rect.top}px`;
  target.style.width = `${rect.width}px`;
  target.style.height = `${rect.height}px`;
}

export function buildDockedEditorRect(
  placement: Exclude<EditorDockPlacement, "floating">,
  viewport: ViewportSize,
  size: { width: number; height: number },
): WindowRect {
  switch (placement) {
    case "left": {
      const width = clampDockWidth(size.width, viewport);
      return {
        left: 0,
        top: 0,
        width,
        height: viewport.height,
      };
    }
    case "right": {
      const width = clampDockWidth(size.width, viewport);
      return {
        left: viewport.width - width,
        top: 0,
        width,
        height: viewport.height,
      };
    }
    case "top": {
      const height = clampDockHeight(size.height, viewport);
      return {
        left: 0,
        top: 0,
        width: viewport.width,
        height,
      };
    }
    case "bottom": {
      const height = clampDockHeight(size.height, viewport);
      return {
        left: 0,
        top: viewport.height - height,
        width: viewport.width,
        height,
      };
    }
  }
}

function getActiveRect(state: EditorWindowState): WindowRect {
  const viewport = getViewportSize();
  if (state.dockPlacement === "floating") {
    return constrainFloatingRect(state.floatingRect, viewport);
  }
  return buildDockedEditorRect(state.dockPlacement, viewport, {
    width: state.dockWidth,
    height: state.dockHeight,
  });
}

export function detectEditorDockPlacement(
  point: Point,
  viewport: ViewportSize,
  threshold: number = SNAP_THRESHOLD,
): EditorDockPlacement {
  const edgeDistances: Array<{
    placement: Exclude<EditorDockPlacement, "floating">;
    distance: number;
  }> = [
    { placement: "left", distance: point.x },
    { placement: "right", distance: viewport.width - point.x },
    { placement: "top", distance: point.y },
    { placement: "bottom", distance: viewport.height - point.y },
  ];

  edgeDistances.sort((left, right) => left.distance - right.distance);
  const nearest = edgeDistances[0];
  return nearest.distance <= threshold ? nearest.placement : "floating";
}

export function resolveEditorDropPlacement(
  point: Point,
  viewport: ViewportSize,
  currentPlacement: EditorDockPlacement,
  threshold: number = SNAP_THRESHOLD,
): Exclude<EditorDockPlacement, "floating"> {
  const detected = detectEditorDockPlacement(point, viewport, threshold);
  if (detected !== "floating") return detected;
  if (currentPlacement !== "floating") return currentPlacement;
  return point.x < viewport.width / 2 ? "left" : "right";
}

export function getEditorDragSize(
  placement: EditorDockPlacement,
  activeRect: WindowRect,
  floatingRect: WindowRect,
): { width: number; height: number } {
  return {
    width: placement === "left" || placement === "right"
      ? activeRect.width
      : floatingRect.width,
    height: placement === "top" || placement === "bottom"
      ? activeRect.height
      : floatingRect.height,
  };
}

function updateTextareaPreservingSelection(
  textarea: HTMLTextAreaElement,
  nextValue: string,
): void {
  if (textarea.value === nextValue) {
    return;
  }
  const { selectionStart, selectionEnd } = textarea;
  textarea.value = nextValue;
  const nextStart = Math.min(selectionStart, nextValue.length);
  const nextEnd = Math.min(selectionEnd, nextValue.length);
  textarea.setSelectionRange(nextStart, nextEnd);
}

function formatCurrentStats(markdown: string): string {
  const lines = markdown.length === 0 ? 1 : markdown.split(/\r?\n/).length;
  const words = markdown.trim() ? markdown.trim().split(/\s+/).length : 0;
  return `${lines} lines | ${words} words | ${markdown.length} chars`;
}

function createHeaderAction(
  label: string,
  pathData: string,
  options: { tooltip?: string; compact?: boolean } = {},
): HTMLButtonElement {
  const button = createElement("button");
  button.className = `editor-window__action${options.compact ? " is-compact" : ""}`;
  button.type = "button";
  button.title = options.tooltip ?? label;
  button.setAttribute("aria-label", label);
  button.appendChild(createSvgIcon(pathData, { className: "icon" }));
  return button;
}

function createMenuAction(
  label: string,
  pathData: string,
): HTMLButtonElement {
  const button = createElement("button");
  button.className = "editor-window__menu-action";
  button.type = "button";
  button.append(
    createSvgIcon(pathData, { className: "icon" }),
    document.createTextNode(label),
  );
  return button;
}

function createMenuLink(label: string, pathData: string): HTMLAnchorElement {
  const link = createElement("a");
  link.className = "editor-window__menu-action";
  link.href = "#";
  link.append(
    createSvgIcon(pathData, { className: "icon" }),
    document.createTextNode(label),
  );
  return link;
}

function getDockResizeEdge(
  placement: Exclude<EditorDockPlacement, "floating">,
): "left" | "right" | "top" | "bottom" {
  switch (placement) {
    case "left":
      return "right";
    case "right":
      return "left";
    case "top":
      return "bottom";
    case "bottom":
      return "top";
  }
}

function getDockResizeLabel(
  placement: Exclude<EditorDockPlacement, "floating">,
): string {
  switch (placement) {
    case "left":
      return "Resize docked editor from the right edge";
    case "right":
      return "Resize docked editor from the left edge";
    case "top":
      return "Resize docked editor from the bottom edge";
    case "bottom":
      return "Resize docked editor from the top edge";
  }
}

export function createEditorWindow(
  options: EditorWindowOptions,
): EditorWindowHandle {
  const compactQuery = window.matchMedia(MOBILE_QUERY);
  let isCompact = compactQuery.matches;
  let isOpen = !!options.externalWindow;
  let pagesOpen = false;
  let menuOpen = false;
  let followCursor = readFollowCursorPreference();
  let suppressInput = false;
  let cursorSyncFrame: number | null = null;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  let state = readPersistedState() ?? buildDefaultWindowState(getViewportSize());
  let previewPlacement: Exclude<EditorDockPlacement, "floating"> | null = null;
  let previewRect: WindowRect | null = null;

  options.host.replaceChildren();
  options.host.classList.add("editor-pane-host");

  const snapPreview = createElement("div");
  snapPreview.className = "editor-window__snap-preview";
  snapPreview.setAttribute("aria-hidden", "true");

  const root = createElement("div");
  root.className = "editor-window";
  if (options.externalWindow) {
    root.classList.add("is-external");
  }

  const header = createElement("header");
  header.className = "editor-window__header";

  const dragHandle = createElement("div");
  dragHandle.className = "editor-window__drag";
  dragHandle.setAttribute("role", "toolbar");
  dragHandle.appendChild(createSvgIcon(DRAG_ICON_PATH, { className: "icon" }));

  const heading = createElement("div");
  heading.className = "editor-window__heading";

  const title = createElement("strong");
  title.className = "editor-window__title";
  title.textContent = options.externalWindow ? "External Editor" : "Editor";

  const subtitle = createElement("span");
  subtitle.className = "editor-window__subtitle";

  heading.append(title, subtitle);
  dragHandle.appendChild(heading);

  const actionGroup = createElement("div");
  actionGroup.className = "editor-window__actions";

  const pagesButton = createHeaderAction("Toggle pages", PAGES_ICON_PATH, {
    tooltip: "Toggle page list",
  });

  const quickAddPageButton = createHeaderAction("Add page", ADD_ICON_PATH, {
    tooltip: "Add page",
  });

  const menuButton = createHeaderAction("Document actions", MORE_ICON_PATH, {
    tooltip: "Document actions",
  });
  menuButton.setAttribute("aria-haspopup", "menu");
  menuButton.setAttribute("aria-expanded", "false");

  const installButton = createHeaderAction("Install app", INSTALL_ICON_PATH, {
    tooltip: "Install app",
  });
  installButton.hidden = true;

  const externalButton = createHeaderAction(
    "Open in external window",
    EXTERNAL_ICON_PATH,
    { tooltip: "Open in external window" },
  );
  if (options.externalWindow) {
    externalButton.hidden = true;
  }

  const closeButton = createHeaderAction("Close editor", CLOSE_ICON_PATH, {
    tooltip: options.externalWindow ? "Close window" : "Close editor",
  });

  actionGroup.append(
    pagesButton,
    quickAddPageButton,
    menuButton,
    installButton,
    externalButton,
    closeButton,
  );
  header.append(dragHandle, actionGroup);

  const documentMenu = createElement("div");
  documentMenu.className = "editor-window__menu";
  documentMenu.setAttribute("role", "menu");
  documentMenu.hidden = true;

  const newBookButton = createMenuAction("New book", BOOK_ICON_PATH);
  newBookButton.setAttribute("role", "menuitem");
  const importArchiveButton = createMenuAction("Import ZIP", UPLOAD_ICON_PATH);
  importArchiveButton.setAttribute("role", "menuitem");
  const downloadArchiveButton = createMenuLink(
    "Download ZIP",
    INSTALL_ICON_PATH,
  );
  downloadArchiveButton.setAttribute("role", "menuitem");
  documentMenu.append(newBookButton, importArchiveButton, downloadArchiveButton);

  const archiveInput = createElement("input");
  archiveInput.className = "editor-window__archive-input";
  archiveInput.type = "file";
  archiveInput.accept = ".zip,application/zip";
  archiveInput.tabIndex = -1;
  archiveInput.setAttribute("aria-hidden", "true");

  const body = createElement("div");
  body.className = "editor-window__body";

  const sidebar = createElement("aside");
  sidebar.className = "editor-window__sidebar";

  const sidebarHeader = createElement("div");
  sidebarHeader.className = "editor-window__sidebar-header";

  const sidebarTitle = createElement("strong");
  sidebarTitle.textContent = "Pages";

  const addPageButton = createHeaderAction("Add page", ADD_ICON_PATH, {
    tooltip: "Add page",
  });
  addPageButton.classList.add("is-primary");

  sidebarHeader.append(sidebarTitle, addPageButton);

  const pageList = createElement("div");
  pageList.className = "editor-window__page-list";

  sidebar.append(sidebarHeader, pageList);

  const main = createElement("section");
  main.className = "editor-window__main";

  const metaRow = createElement("div");
  metaRow.className = "editor-window__meta";

  const metadataDetails = createElement("details");
  metadataDetails.className = "editor-window__metadata";
  metadataDetails.open = !isCompact;

  const metadataSummary = createElement("summary");
  metadataSummary.className = "editor-window__metadata-summary";
  metadataSummary.textContent = "Page details";

  const titleField = createElement("label");
  titleField.className = "editor-window__field";
  const titleLabel = createElement("span");
  titleLabel.className = "editor-window__label";
  titleLabel.textContent = "Page title";
  const titleInput = createElement("input");
  titleInput.className = "editor-window__input";
  titleInput.type = "text";
  titleInput.placeholder = "Page title";
  titleField.append(titleLabel, titleInput);

  const pathField = createElement("label");
  pathField.className = "editor-window__field";
  const pathLabel = createElement("span");
  pathLabel.className = "editor-window__label";
  pathLabel.textContent = "Page path";
  const pathInput = createElement("input");
  pathInput.className = "editor-window__input";
  pathInput.type = "text";
  pathInput.placeholder = "Page path";
  pathField.append(pathLabel, pathInput);

  const pageActions = createElement("div");
  pageActions.className = "editor-window__page-actions";

  const deletePageButton = createHeaderAction("Delete page", DELETE_ICON_PATH, {
    tooltip: "Delete current page",
  });
  pageActions.appendChild(deletePageButton);

  metaRow.append(titleField, pathField, pageActions);

  const editorFrame = createElement("div");
  editorFrame.className = "editor-window__editor-frame";
  options.textarea.className = "editor editor-window__textarea";
  options.textarea.spellcheck = false;
  editorFrame.appendChild(options.textarea);

  const footer = createElement("footer");
  footer.className = "editor-window__footer";

  const status = createElement("span");
  status.className = "editor-window__status";

  const modeBadge = createElement("span");
  modeBadge.className = "editor-window__badge";

  const footerControls = createElement("div");
  footerControls.className = "editor-window__footer-controls";

  const followCursorLabel = createElement("label");
  followCursorLabel.className = "editor-window__toggle";
  followCursorLabel.title = "Keep the rendered preview aligned with the editor cursor";
  const followCursorInput = createElement("input");
  followCursorInput.type = "checkbox";
  followCursorInput.checked = followCursor;
  const followCursorTrack = createElement("span");
  followCursorTrack.className = "editor-window__toggle-track";
  followCursorTrack.setAttribute("aria-hidden", "true");
  const followCursorText = createElement("span");
  followCursorText.textContent = "Follow cursor";
  followCursorLabel.append(
    followCursorInput,
    followCursorTrack,
    followCursorText,
  );
  followCursorLabel.hidden = !options.onCursorLineChange;

  footerControls.append(modeBadge, followCursorLabel);
  footer.append(footerControls, status);
  metadataDetails.append(metadataSummary, metaRow);
  main.append(metadataDetails, editorFrame, footer);

  body.append(sidebar, main);

  const dockResizeHandle = createElement("button");
  dockResizeHandle.className = "editor-window__dock-resize";
  dockResizeHandle.type = "button";

  const resizeHandle = createElement("button");
  resizeHandle.className = "editor-window__resize";
  resizeHandle.type = "button";
  resizeHandle.setAttribute("aria-label", "Resize floating editor window");

  root.append(
    header,
    documentMenu,
    body,
    archiveInput,
    dockResizeHandle,
    resizeHandle,
  );
  options.host.append(snapPreview, root);

  const setTransientStatus = (message: string): void => {
    if (statusTimer) clearTimeout(statusTimer);
    status.dataset.message = message;
    status.textContent = message;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      delete status.dataset.message;
      refresh(options.controller.getSnapshot());
    }, 2800);
  };

  const scheduleCursorSync = (): void => {
    if (!followCursor || !options.onCursorLineChange || cursorSyncFrame !== null) {
      return;
    }
    cursorSyncFrame = window.requestAnimationFrame(() => {
      cursorSyncFrame = null;
      const line = getSourceLineAtTextOffset(
        options.textarea.value,
        options.textarea.selectionStart,
      );
      options.onCursorLineChange?.(line);
    });
  };

  const setMenuOpen = (open: boolean): void => {
    menuOpen = open;
    documentMenu.hidden = !open;
    menuButton.setAttribute("aria-expanded", String(open));
    root.classList.toggle("show-menu", open);
    if (open) newBookButton.focus();
  };

  const prepareCurrentArchiveDownload = (
    link: HTMLAnchorElement,
  ): boolean => {
    try {
      const archive = createEditorArchive(options.controller.getSnapshot());
      const owned = Uint8Array.from(archive.bytes);
      const blob = new Blob([owned.buffer], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = archive.filename;
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setTransientStatus(`Downloaded ${archive.filename}`);
      return true;
    } catch (error) {
      console.error("Unable to export editor ZIP", error);
      setTransientStatus(
        error instanceof Error ? error.message : "ZIP export failed",
      );
      return false;
    }
  };

  const clearPreview = (): void => {
    previewPlacement = null;
    previewRect = null;
    snapPreview.classList.remove("is-visible");
    snapPreview.removeAttribute("data-placement");
    snapPreview.style.removeProperty("left");
    snapPreview.style.removeProperty("top");
    snapPreview.style.removeProperty("width");
    snapPreview.style.removeProperty("height");
  };

  const applyPreview = (): void => {
    if (!previewPlacement || !previewRect || isCompact || options.externalWindow) {
      clearPreview();
      return;
    }

    snapPreview.classList.add("is-visible");
    snapPreview.dataset.placement = previewPlacement;
    applyRectStyles(snapPreview, previewRect);
  };

  const applyLayout = (): void => {
    const viewport = getViewportSize();
    state = normalizeWindowState(state, viewport);
    const isDocked =
      state.dockPlacement !== "floating" && !isCompact && !options.externalWindow;
    const activeRect = getActiveRect(state);

    root.classList.toggle("is-open", isOpen || !!options.externalWindow);
    root.classList.toggle("is-mobile", isCompact);
    root.classList.toggle("show-pages", pagesOpen);
    pagesButton.setAttribute("aria-pressed", String(pagesOpen));
    root.classList.toggle("is-docked", isDocked);
    if (isDocked) {
      const dockPlacement = state.dockPlacement as Exclude<
        EditorDockPlacement,
        "floating"
      >;
      root.dataset.dockPlacement = dockPlacement;
      dockResizeHandle.hidden = false;
      dockResizeHandle.dataset.edge = getDockResizeEdge(dockPlacement);
      dockResizeHandle.setAttribute(
        "aria-label",
        getDockResizeLabel(dockPlacement),
      );
    } else {
      delete root.dataset.dockPlacement;
      dockResizeHandle.hidden = true;
      dockResizeHandle.removeAttribute("data-edge");
    }

    resizeHandle.hidden = isDocked || isCompact || !!options.externalWindow;

    applyEditorWorkspaceDockLayout(
      document.body,
      getEditorWorkspaceDockLayout(
        isOpen,
        isCompact,
        !!options.externalWindow,
        state.dockPlacement,
        activeRect,
      ),
    );

    if (isCompact || options.externalWindow) {
      root.style.removeProperty("left");
      root.style.removeProperty("top");
      root.style.removeProperty("width");
      root.style.removeProperty("height");
      clearPreview();
      return;
    }

    applyRectStyles(root, activeRect);
    applyPreview();
  };

  const syncOpenAccessibility = (): void => {
    const accessibility = getEditorHostAccessibilityState(
      isOpen,
      !!options.externalWindow,
    );
    options.host.inert = accessibility.inert;
    if (accessibility.ariaHidden === null) {
      options.host.removeAttribute("aria-hidden");
    } else {
      options.host.setAttribute("aria-hidden", accessibility.ariaHidden);
    }
  };

  const refresh = (snapshot: EditorDocumentSnapshot): void => {
    const currentPage = getCurrentEditorPage(snapshot);
    const isBook = snapshot.mode === "book";
    const canDelete = isBook && snapshot.pages.length > 1;

    pagesButton.hidden = !isBook;
    quickAddPageButton.hidden = !isBook;
    deletePageButton.disabled = !canDelete;
    sidebar.classList.toggle("is-book", isBook);
    modeBadge.textContent = isBook
      ? `${snapshot.pages.length} ${snapshot.pages.length === 1 ? "page" : "pages"}`
      : "Single page";
    subtitle.textContent = options.externalWindow
      ? "Synced workspace"
      : state.dockPlacement === "floating"
        ? "Floating"
        : `Docked ${state.dockPlacement}`;

    if (currentPage) {
      titleInput.value = currentPage.title;
      pathInput.value = getEditorPagePathValue(snapshot, currentPage);
      pathInput.disabled = !currentPage.synthetic;
      pathLabel.textContent = currentPage.synthetic ? "Page path" : "Source URL";
      if (!status.dataset.message) {
        status.textContent = formatCurrentStats(currentPage.markdown);
      }
      if (!suppressInput) {
        updateTextareaPreservingSelection(options.textarea, currentPage.markdown);
      }
    } else {
      titleInput.value = "";
      pathInput.value = "";
      pathInput.disabled = true;
      if (!status.dataset.message) {
        status.textContent = "No page selected";
      }
      if (!suppressInput) {
        updateTextareaPreservingSelection(options.textarea, "");
      }
    }

    pageList.replaceChildren();
    for (const page of snapshot.pages) {
      const item = createElement("button");
      item.type = "button";
      item.className = "editor-window__page";
      if (page.id === snapshot.currentPageId) {
        item.classList.add("is-current");
        item.setAttribute("aria-current", "true");
      }

      const itemTitle = createElement("strong");
      itemTitle.className = "editor-window__page-title";
      itemTitle.textContent = page.title;

      const itemMeta = createElement("span");
      itemMeta.className = "editor-window__page-meta";
      itemMeta.textContent = page.url.split("/").pop() ?? page.url;

      item.append(itemTitle, itemMeta);
      item.addEventListener("click", () => {
        options.controller.setCurrentPage(page.id);
        scheduleCursorSync();
        if (isCompact) {
          pagesOpen = false;
          applyLayout();
        }
      });
      pageList.appendChild(item);
    }
  };

  const stopSnapshotSubscription = options.controller.subscribe((snapshot) => {
    refresh(snapshot);
  });

  const applyCompactState = (): void => {
    const wasCompact = isCompact;
    isCompact = compactQuery.matches;
    if (wasCompact !== isCompact) {
      metadataDetails.open = !isCompact;
    }
    if (isCompact) {
      clearPreview();
    }
    applyLayout();
  };

  const onCompactChange = (): void => {
    applyCompactState();
  };
  compactQuery.addEventListener("change", onCompactChange);

  const onResizeViewport = (): void => {
    applyLayout();
  };
  window.addEventListener("resize", onResizeViewport);

  titleInput.addEventListener("input", () => {
    options.controller.updateCurrentPageTitle(titleInput.value);
  });

  pathInput.addEventListener("change", () => {
    options.controller.updateCurrentSyntheticPagePath(pathInput.value);
  });

  options.textarea.addEventListener("input", () => {
    suppressInput = true;
    options.controller.updateCurrentMarkdown(options.textarea.value);
    suppressInput = false;
    scheduleCursorSync();
  });

  options.textarea.addEventListener("click", scheduleCursorSync);
  options.textarea.addEventListener("keyup", scheduleCursorSync);
  options.textarea.addEventListener("select", scheduleCursorSync);
  options.textarea.addEventListener("focus", scheduleCursorSync);

  addPageButton.addEventListener("click", () => {
    const created = options.controller.addBookPage();
    if (created) {
      options.textarea.focus();
      scheduleCursorSync();
    }
  });

  quickAddPageButton.addEventListener("click", () => {
    const created = options.controller.addBookPage();
    if (created) {
      options.textarea.focus();
      scheduleCursorSync();
    }
  });

  deletePageButton.addEventListener("click", () => {
    options.controller.removeCurrentBookPage();
  });

  pagesButton.addEventListener("click", () => {
    pagesOpen = !pagesOpen;
    applyLayout();
  });

  menuButton.addEventListener("click", () => {
    setMenuOpen(!menuOpen);
  });

  newBookButton.addEventListener("click", () => {
    setMenuOpen(false);
    const confirmed =
      typeof window.confirm !== "function" ||
      window.confirm("Create a new book and replace the current editor pages?");
    if (!confirmed) return;
    options.controller.createNewBook({ fallbackOrigin: window.location.href });
    pagesOpen = true;
    applyLayout();
    options.textarea.focus();
    scheduleCursorSync();
    setTransientStatus("New book created");
  });

  importArchiveButton.addEventListener("click", () => {
    setMenuOpen(false);
    archiveInput.click();
  });

  downloadArchiveButton.addEventListener("click", (event) => {
    if (!prepareCurrentArchiveDownload(downloadArchiveButton)) {
      event.preventDefault();
    }
    setMenuOpen(false);
  });

  archiveInput.addEventListener("change", () => {
    const file = archiveInput.files?.[0];
    if (!file) return;
    void (async () => {
      try {
        if (file.size > MAX_EDITOR_ARCHIVE_IMPORT_BYTES) {
          throw new Error("ZIP file is too large to import");
        }
        const snapshot = await importEditorArchive(await file.arrayBuffer(), file.name);
        options.controller.replaceDocument(snapshot);
        pagesOpen = snapshot.mode === "book";
        applyLayout();
        options.textarea.focus();
        scheduleCursorSync();
        setTransientStatus(
          `Imported ${snapshot.pages.length} ${snapshot.pages.length === 1 ? "page" : "pages"}`,
        );
      } catch (error) {
        console.error("Unable to import editor ZIP", error);
        setTransientStatus(
          error instanceof Error ? error.message : "ZIP import failed",
        );
      } finally {
        archiveInput.value = "";
      }
    })();
  });

  followCursorInput.addEventListener("change", () => {
    followCursor = followCursorInput.checked;
    persistFollowCursorPreference(followCursor);
    options.onFollowCursorChange?.(followCursor);
    if (followCursor) scheduleCursorSync();
  });

  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (
      menuOpen &&
      event.target instanceof Node &&
      !documentMenu.contains(event.target) &&
      !menuButton.contains(event.target)
    ) {
      setMenuOpen(false);
    }
  };
  document.addEventListener("pointerdown", onDocumentPointerDown);

  const onRootKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && menuOpen) {
      event.preventDefault();
      setMenuOpen(false);
      menuButton.focus();
    }
  };
  root.addEventListener("keydown", onRootKeyDown);

  externalButton.addEventListener("click", () => {
    options.onRequestOpenExternal?.();
  });

  closeButton.addEventListener("click", () => {
    options.onRequestClose?.();
  });

  installButton.addEventListener("click", () => {
    void options.onRequestInstall?.();
  });

  let stopInstallSubscription: (() => void) | null = null;
  if (options.subscribeInstallAvailability) {
    stopInstallSubscription = options.subscribeInstallAvailability((available) => {
      installButton.hidden = !available;
    });
  }

  if (!options.externalWindow) {
    dragHandle.addEventListener("pointerdown", (event) => {
      if (isCompact) return;

      const startViewport = getViewportSize();
      const activeRect = getActiveRect(state);
      const templateRect = constrainFloatingRect(state.floatingRect, startViewport);
      const xRatio = clamp(
        (event.clientX - activeRect.left) / Math.max(activeRect.width, 1),
        0.08,
        0.92,
      );
      const yRatio = clamp(
        (event.clientY - activeRect.top) / Math.max(activeRect.height, 1),
        0.04,
        0.28,
      );
      const originalPlacement = state.dockPlacement;
      const dragSize = getEditorDragSize(
        originalPlacement,
        activeRect,
        templateRect,
      );
      let finalPlacement: Exclude<EditorDockPlacement, "floating"> =
        originalPlacement === "floating" ? "right" : originalPlacement;
      let finalFloatingRect = templateRect;
      let moved = false;

      const onMove = (moveEvent: PointerEvent): void => {
        moved = true;
        const viewport = getViewportSize();
        const nextPlacement = resolveEditorDropPlacement(
          { x: moveEvent.clientX, y: moveEvent.clientY },
          viewport,
          originalPlacement,
        );
        const nextFloatingRect = constrainFloatingRect(
          {
            left: moveEvent.clientX - dragSize.width * xRatio,
            top: moveEvent.clientY - dragSize.height * yRatio,
            width: dragSize.width,
            height: dragSize.height,
          },
          viewport,
        );

        finalFloatingRect = nextFloatingRect;
        state.floatingRect = nextFloatingRect;
        state.dockPlacement = "floating";
        finalPlacement = nextPlacement;
        previewPlacement = nextPlacement;
        previewRect = buildDockedEditorRect(nextPlacement, viewport, {
          width: nextFloatingRect.width,
          height: nextFloatingRect.height,
        });

        applyLayout();
      };

      const stop = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", stop);

        if (!moved) {
          clearPreview();
          applyLayout();
          return;
        }

        state.floatingRect = finalFloatingRect;
        state.dockPlacement = finalPlacement;
        if (finalPlacement === "left" || finalPlacement === "right") {
          state.dockWidth = finalFloatingRect.width;
        } else {
          state.dockHeight = finalFloatingRect.height;
        }
        clearPreview();
        applyLayout();
        persistState(state);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", stop, { once: true });
    });

    resizeHandle.addEventListener("pointerdown", (event) => {
      if (isCompact || state.dockPlacement !== "floating") return;
      event.preventDefault();
      const startRect = constrainFloatingRect(state.floatingRect, getViewportSize());
      const startX = event.clientX;
      const startY = event.clientY;

      const onMove = (moveEvent: PointerEvent): void => {
        state.floatingRect = constrainFloatingRect(
          {
            ...state.floatingRect,
            left: startRect.left,
            top: startRect.top,
            width: startRect.width + (moveEvent.clientX - startX),
            height: startRect.height + (moveEvent.clientY - startY),
          },
          getViewportSize(),
        );
        applyLayout();
      };

      const stop = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", stop);
        persistState(state);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", stop, { once: true });
    });

    dockResizeHandle.addEventListener("pointerdown", (event) => {
      if (isCompact || state.dockPlacement === "floating") {
        return;
      }

      const placement = state.dockPlacement;
      const startX = event.clientX;
      const startY = event.clientY;
      const startWidth = state.dockWidth;
      const startHeight = state.dockHeight;

      const onMove = (moveEvent: PointerEvent): void => {
        switch (placement) {
          case "left":
            state.dockWidth = clampDockWidth(
              startWidth + (moveEvent.clientX - startX),
              getViewportSize(),
            );
            break;
          case "right":
            state.dockWidth = clampDockWidth(
              startWidth + (startX - moveEvent.clientX),
              getViewportSize(),
            );
            break;
          case "top":
            state.dockHeight = clampDockHeight(
              startHeight + (moveEvent.clientY - startY),
              getViewportSize(),
            );
            break;
          case "bottom":
            state.dockHeight = clampDockHeight(
              startHeight + (startY - moveEvent.clientY),
              getViewportSize(),
            );
            break;
        }
        applyLayout();
      };

      const stop = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", stop);
        persistState(state);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", stop, { once: true });
    });
  } else {
    resizeHandle.hidden = true;
    dockResizeHandle.hidden = true;
    root.classList.add("is-open");
  }

  options.onFollowCursorChange?.(followCursor);
  applyCompactState();
  syncOpenAccessibility();

  return {
    root,
    setOpen(open: boolean): void {
      isOpen = open;
      if (!open) {
        setMenuOpen(false);
      }
      applyLayout();
      syncOpenAccessibility();
    },
    focusEditor(): void {
      options.textarea.focus();
      scheduleCursorSync();
    },
    destroy(): void {
      stopSnapshotSubscription();
      stopInstallSubscription?.();
      clearPreview();
      document.removeEventListener("pointerdown", onDocumentPointerDown);
      root.removeEventListener("keydown", onRootKeyDown);
      options.textarea.removeEventListener("click", scheduleCursorSync);
      options.textarea.removeEventListener("keyup", scheduleCursorSync);
      options.textarea.removeEventListener("select", scheduleCursorSync);
      options.textarea.removeEventListener("focus", scheduleCursorSync);
      window.removeEventListener("resize", onResizeViewport);
      compactQuery.removeEventListener("change", onCompactChange);
      if (cursorSyncFrame !== null) {
        window.cancelAnimationFrame(cursorSyncFrame);
        cursorSyncFrame = null;
      }
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      options.host.inert = false;
      options.host.removeAttribute("aria-hidden");
      applyEditorWorkspaceDockLayout(document.body, null);
      options.host.replaceChildren();
    },
  };
}
