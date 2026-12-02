import type { Plugin } from "@opencode/plugin/tui";
import { setupTui } from "./tui-plugin.js";

/**
 * Native OpenCode 2.3.2 TUI plugin entry (`./tui` package subpath).
 *
 * A Root TUI acquires the exclusive owner and answers non-secret launch evidence;
 * a passive child TUI only attaches to its existing session. Neither starts pane
 * management here: the orchestrator is a separate, later integration step.
 */
const definition = {
  id: "herdr-opencode-child-panes",
  setup: (context) => setupTui(context),
} satisfies Plugin.Definition;

export default definition;
