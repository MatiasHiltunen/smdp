import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDockedEditorRect,
  detectEditorDockPlacement,
  getEditorDragSize,
  getEditorWorkspaceDockLayout,
  getEditorHostAccessibilityState,
  resolveEditorDropPlacement,
} from "../src/client/editor-window";

const VIEWPORT = { width: 1600, height: 900 };

test("detectEditorDockPlacement prefers the nearest window edge", () => {
  assert.equal(
    detectEditorDockPlacement({ x: 8, y: 220 }, VIEWPORT),
    "left",
  );
  assert.equal(
    detectEditorDockPlacement({ x: 80, y: 260 }, VIEWPORT),
    "left",
  );
  assert.equal(
    detectEditorDockPlacement({ x: 1591, y: 180 }, VIEWPORT),
    "right",
  );
  assert.equal(
    detectEditorDockPlacement({ x: 810, y: 12 }, VIEWPORT),
    "top",
  );
  assert.equal(
    detectEditorDockPlacement({ x: 780, y: 892 }, VIEWPORT),
    "bottom",
  );
  assert.equal(
    detectEditorDockPlacement({ x: 800, y: 450 }, VIEWPORT),
    "floating",
  );
});

test("buildDockedEditorRect stretches editor along the snapped edge", () => {
  assert.deepEqual(
    buildDockedEditorRect("right", VIEWPORT, { width: 520, height: 340 }),
    {
      left: 1080,
      top: 0,
      width: 520,
      height: 900,
    },
  );

  assert.deepEqual(
    buildDockedEditorRect("top", VIEWPORT, { width: 520, height: 300 }),
    {
      left: 0,
      top: 0,
      width: 1600,
      height: 300,
    },
  );
});

test("editor host is hidden and inert only while the editor is closed", () => {
  assert.deepEqual(getEditorHostAccessibilityState(false), {
    inert: true,
    ariaHidden: "true",
  });
  assert.deepEqual(getEditorHostAccessibilityState(true), {
    inert: false,
    ariaHidden: null,
  });
  assert.deepEqual(getEditorHostAccessibilityState(false, true), {
    inert: false,
    ariaHidden: null,
  });
});

test("open desktop docks reserve their exact workspace edge", () => {
  const rightRect = buildDockedEditorRect("right", VIEWPORT, {
    width: 520,
    height: 340,
  });
  assert.deepEqual(
    getEditorWorkspaceDockLayout(true, false, false, "right", rightRect),
    { placement: "right", size: 520 },
  );

  const topRect = buildDockedEditorRect("top", VIEWPORT, {
    width: 520,
    height: 300,
  });
  assert.deepEqual(
    getEditorWorkspaceDockLayout(true, false, false, "top", topRect),
    { placement: "top", size: 300 },
  );

  assert.equal(
    getEditorWorkspaceDockLayout(false, false, false, "right", rightRect),
    null,
  );
  assert.equal(
    getEditorWorkspaceDockLayout(true, true, false, "right", rightRect),
    null,
  );
  assert.equal(
    getEditorWorkspaceDockLayout(true, false, false, "floating", rightRect),
    null,
  );
});

test("a moved editor always resolves back to a non-overlapping dock", () => {
  assert.equal(
    resolveEditorDropPlacement({ x: 800, y: 450 }, VIEWPORT, "right"),
    "right",
  );
  assert.equal(
    resolveEditorDropPlacement({ x: 800, y: 450 }, VIEWPORT, "left"),
    "left",
  );
  assert.equal(
    resolveEditorDropPlacement({ x: 10, y: 450 }, VIEWPORT, "right"),
    "left",
  );
  assert.equal(
    resolveEditorDropPlacement({ x: 1200, y: 450 }, VIEWPORT, "floating"),
    "right",
  );
});

test("moving a resized dock preserves the user-adjusted dimension", () => {
  const activeSideDock = { left: 0, top: 0, width: 472, height: 900 };
  const activeTopDock = { left: 0, top: 0, width: 1600, height: 318 };
  const oldFloatingRect = { left: 600, top: 120, width: 560, height: 520 };

  assert.deepEqual(
    getEditorDragSize("left", activeSideDock, oldFloatingRect),
    { width: 472, height: 520 },
  );
  assert.deepEqual(
    getEditorDragSize("top", activeTopDock, oldFloatingRect),
    { width: 560, height: 318 },
  );
});
