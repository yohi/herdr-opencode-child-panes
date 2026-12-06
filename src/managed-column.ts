import type { ManagedLayout } from "./schemas.js";
import type { ResizePaneInput } from "./types.js";

type Rect = ManagedLayout["area"];
type RootPane = {
  readonly paneId: string;
  readonly workspaceId: string;
  readonly tabId: string;
};

const MIN_CELLS = 4;
const EPSILON = 0.0001;

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function fits(inner: Rect, outer: Rect): boolean {
  return (
    inner.width > 0 &&
    inner.height > 0 &&
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

// Herdr 0.9.4 uses f32 multiplication followed by round() for split geometry.
function firstSize(size: number, ratio: number): number {
  return Math.round(Math.fround(Math.fround(size) * Math.fround(ratio)));
}

function validRatio(ratio: number): boolean {
  return Number.isFinite(ratio) && ratio >= 0.1 - EPSILON && ratio <= 0.9 + EPSILON;
}

export interface ManagedColumn {
  readonly affected: readonly string[];
  readonly resize?: ResizePaneInput;
}

/**
 * Only the dedicated tab shape we create: Root on the left and a right-deep
 * vertical stack on the right. All leaves must be accounted for. Split paths
 * and rectangles are the public Herdr 0.9.4 snapshot contract; pane rectangles
 * may be inset by chrome, but must fit in exactly one expected leaf.
 * No claim is made for arbitrary trees, zoomed layouts or mixed ownership.
 */
export function planManagedColumn(
  layout: ManagedLayout | undefined,
  root: RootPane,
  childIds: readonly string[],
): ManagedColumn | undefined {
  const count = childIds.length;
  if (
    !layout ||
    layout.zoomed ||
    layout.workspace_id !== root.workspaceId ||
    layout.tab_id !== root.tabId ||
    count < 2 ||
    count > 10 ||
    layout.panes.length !== count + 1 ||
    layout.splits.length !== count ||
    layout.area.height < MIN_CELLS * count ||
    layout.area.width < MIN_CELLS * 2 ||
    new Set([root.paneId, ...childIds]).size !== count + 1
  )
    return;

  const expected = new Set([root.paneId, ...childIds]);
  const ids = layout.panes.map((pane) => pane.pane_id);
  if (new Set(ids).size !== ids.length || ids.some((id) => !expected.has(id))) return;
  const main = layout.splits[0];
  if (
    main.id !== "split_0_root" ||
    main.direction !== "right" ||
    !validRatio(main.ratio) ||
    !sameRect(main.rect, layout.area)
  )
    return;

  const leftWidth = firstSize(layout.area.width, main.ratio);
  const left = { ...layout.area, width: leftWidth };
  let remaining = {
    ...layout.area,
    x: layout.area.x + leftWidth,
    width: layout.area.width - leftWidth,
  };
  const rootPane = layout.panes.find((pane) => pane.pane_id === root.paneId);
  if (
    !rootPane ||
    leftWidth < MIN_CELLS ||
    remaining.width < MIN_CELLS ||
    !fits(rootPane.rect, left)
  )
    return;

  const children = layout.panes
    .filter((pane) => pane.pane_id !== root.paneId)
    .sort((a, b) => a.rect.y - b.rect.y);
  let resize: ResizePaneInput | undefined;
  for (let i = 0; i < count - 1; i++) {
    const split = layout.splits[i + 1];
    if (
      split.id !== `split_${i + 1}_${"1".repeat(i + 1)}` ||
      split.direction !== "down" ||
      !validRatio(split.ratio) ||
      !sameRect(split.rect, remaining)
    )
      return;
    const height = firstSize(remaining.height, split.ratio);
    if (height < 2 || remaining.height - height < 2) return;
    if (!fits(children[i].rect, { ...remaining, height })) return;
    const delta = 1 / (count - i) - split.ratio;
    if (!resize && Math.abs(delta) > EPSILON) {
      resize = {
        paneId: children[delta < 0 ? i + 1 : i].pane_id,
        direction: delta < 0 ? "up" : "down",
        amount: Math.abs(delta),
      };
    }
    remaining = { ...remaining, y: remaining.y + height, height: remaining.height - height };
  }
  if (!fits(children[count - 1].rect, remaining)) return;
  return { affected: ids, ...(resize ? { resize } : {}) };
}

export function sameResize(
  planned: ResizePaneInput | undefined,
  request: { readonly paneId: string; readonly direction?: string; readonly amount?: number },
): boolean {
  return (
    planned !== undefined &&
    planned.paneId === request.paneId &&
    planned.direction === request.direction &&
    request.amount !== undefined &&
    Number.isFinite(request.amount) &&
    Math.abs(planned.amount - request.amount) < EPSILON
  );
}
