import { describe, expect, it } from "vitest";
import { planManagedColumn, sameResize } from "../src/managed-column.js";
import { managedLayoutFixture } from "../test-support/managed-layout-fixture.js";

const root = { paneId: "root", workspaceId: "w", tabId: "t" };

function layout(ratios: number[]) {
  return managedLayoutFixture(
    Array.from({ length: ratios.length + 1 }, (_, i) => `c${i + 1}`),
    ratios,
  );
}

describe("managed column layout", () => {
  it("corrects a four-child stack top-down using live ratios", () => {
    const ids = ["c1", "c2", "c3", "c4"];
    const first = planManagedColumn(layout([0.5, 0.5, 0.5]), root, ids);
    expect(first?.resize).toEqual({ paneId: "c2", direction: "up", amount: 0.25 });
    const next = planManagedColumn(layout([0.25, 0.5, 0.5]), root, ids);
    expect(next?.resize?.paneId).toBe("c3");
    expect(next?.resize?.amount).toBeCloseTo(1 / 6);
    expect(planManagedColumn(layout([0.25, 1 / 3, 0.5]), root, ids)?.resize).toBeUndefined();
  });

  it("handles both growth and shrink, including the layout after a close", () => {
    const ids = ["c1", "c2"];
    const result = planManagedColumn(layout([0.25]), root, ids);
    expect(result?.resize).toEqual({ paneId: "c1", direction: "down", amount: 0.25 });
    expect(sameResize(result?.resize, { paneId: "c1", direction: "down", amount: 0.25 })).toBe(
      true,
    );
    expect(sameResize(result?.resize, { paneId: "c1", direction: "down", amount: 0.2 })).toBe(
      false,
    );
    expect(planManagedColumn(layout([0.75]), root, ids)?.resize).toEqual({
      paneId: "c2",
      direction: "up",
      amount: 0.25,
    });
  });

  it("refuses unrelated, missing, duplicated, wrong-tab or zoomed panes", () => {
    const ids = ["c1", "c2", "c3"];
    const value = layout([0.5, 0.5]);
    expect(planManagedColumn(value, root, ["c1", "c2", "foreign"])).toBeUndefined();
    expect(planManagedColumn(value, root, ["c1", "c2"])).toBeUndefined();
    expect(planManagedColumn(value, root, ["c1", "c1", "c3"])).toBeUndefined();
    expect(planManagedColumn({ ...value, tab_id: "elsewhere" }, root, ids)).toBeUndefined();
    expect(planManagedColumn({ ...value, zoomed: true }, root, ids)).toBeUndefined();
    expect(planManagedColumn(undefined, root, ids)).toBeUndefined();
  });

  it("refuses ambiguous geometry or a different split tree", () => {
    const ids = ["c1", "c2", "c3"];
    const value = layout([0.5, 0.5]);
    value.splits[2].id = "split_2_10";
    expect(planManagedColumn(value, root, ids)).toBeUndefined();
    const overlap = layout([0.5, 0.5]);
    overlap.panes[2].rect = overlap.panes[1].rect;
    expect(planManagedColumn(overlap, root, ids)).toBeUndefined();
    const small = layout([0.5, 0.5]);
    small.area.height = 8;
    expect(planManagedColumn(small, root, ids)).toBeUndefined();
  });
});
