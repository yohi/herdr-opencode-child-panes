import type { Plugin } from "@opencode/plugin/tui";

type SetupResult = ReturnType<Plugin.Definition["setup"]>;

/**
 * Native OpenCode 2.3.2 TUI plugin entry (`./tui` package subpath).
 *
 * This is an inert, fail-closed placeholder: it does not touch the host
 * context, call Herdr, or operate on sessions. Child-pane behavior is not
 * implemented here and must not be treated as complete.
 */
const definition = {
  id: "herdr-opencode-child-panes",
  setup(): SetupResult {
    return undefined;
  },
} satisfies Plugin.Definition;

export default definition;
