import type { ManagedLayout } from "../src/schemas.js";

/** Models Herdr 0.9.4 right-deep BSP snapshots, not the real binary. */
export function managedLayoutFixture(
  childIds: readonly string[],
  ratios: readonly number[],
): ManagedLayout {
  const area = { x: 3, y: 5, width: 120, height: 96 };
  const panes = [{ pane_id: "root", focused: true, rect: { ...area, width: 80 } }];
  const splits: ManagedLayout["splits"] = [
    { id: "split_0_root", direction: "right", ratio: 2 / 3, rect: area },
  ];
  let rest = { ...area, x: 83, width: 40 };
  for (const [i, ratio] of ratios.entries()) {
    splits.push({
      id: `split_${i + 1}_${"1".repeat(i + 1)}`,
      direction: "down",
      ratio,
      rect: rest,
    });
    const height = Math.round(Math.fround(rest.height * Math.fround(ratio)));
    panes.push({ pane_id: childIds[i], focused: false, rect: { ...rest, height } });
    rest = { ...rest, y: rest.y + height, height: rest.height - height };
  }
  panes.push({ pane_id: childIds[ratios.length], focused: false, rect: rest });
  return { area, panes, splits, workspace_id: "w", tab_id: "t", zoomed: false };
}
