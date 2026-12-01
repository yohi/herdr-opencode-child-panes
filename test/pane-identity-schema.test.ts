import { describe, expect, it } from "vitest";
import { paneInfoResponseSchema } from "../src/schemas.js";

describe("Herdr pane identity response", () => {
  it("preserves terminal, workspace and tab identity when returned", () => {
    const pane = paneInfoResponseSchema.parse({
      result: {
        pane: {
          pane_id: "pane-1",
          terminal_id: "terminal-1",
          workspace_id: "workspace-1",
          tab_id: "tab-1",
        },
      },
    }).result.pane;
    expect(pane).toMatchObject({
      terminal_id: "terminal-1",
      workspace_id: "workspace-1",
      tab_id: "tab-1",
    });
  });
});
