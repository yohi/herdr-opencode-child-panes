# Getting Started

> **V2 is not production ready.** This branch packages version `2.0.0` for evaluation against OpenCode `2.3.2` and Herdr `0.9.4` on Linux, on the same host and OS user, using a registered local OpenCode service. Candidate A is Owner-approved for adoption and its Child flow verification is recorded as `VERIFIED` (evidence `2026-12-06-child-flow-observed`) with `defaultEnabled: false`, so pane management still requires explicit opt-in. The runtime checks profile verification/approval and matching authentication evidence; it does not check the separate host-acceptance record. Host acceptance remains an operational prerequisite for production use, and is currently blocked. Do not install or activate this integration in production.

For existing V1 installations, use the maintained [`support/v1.x` branch](https://github.com/yohi/herdr-opencode-child-panes/tree/support/v1.x) and its version-specific instructions. Do not treat this V2 branch as a V1 upgrade guide.

## V2 TUI loader contract (scoped evidence)

OpenCode `2.3.2` loads the package's `./tui` export from the TUI plugin configuration. The configuration file is `cli.json` under the OpenCode global config directory (for example, `$XDG_CONFIG_HOME/opencode/cli.json`). A `plugins` entry may identify a package or local path:

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/herdr-opencode-child-panes",
      "options": {}
    }
  ]
}
```

The package must expose `./tui`, whose default export is an object with a non-empty `id` and a `setup` function. The loader evidence used a local-directory plugin and verified setup, reload cleanup, and process-exit cleanup on OpenCode `2.3.2`. The npm registry / `opencode plugin add` installation path was **not tested**. This loader fact is not product acceptance and does not enable pane management.

## Current activation state

- Keep `HERDR_CHILD_PANES_AUTH_PROFILE` unset unless you explicitly opt in to the local-service profile. Candidate A (`candidate-a-local-service`) is `APPROVED` and catalog-`VERIFIED` (per the 2026-12-06 observed Child flow) but ships with `defaultEnabled: false`; the manager additionally requires matching runtime authentication evidence. Formal host acceptance is a separate operational prerequisite, not a runtime-checked flag.
- `HERDR_CHILD_PANES=false` is an additional fail-closed disable switch that overrides an explicit opt-in; it does not replace the catalog and evidence gating, and leaving the profile unset remains the default stop state.
- Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID`, and `HERDR_SOCKET_PATH` to a Root TUI. `HERDR_SESSION` is optional for the default session; absence maps internally to `default` without changing the environment. Child TUI context also requires Herdr workspace and tab identity. Do not synthesize these values outside a Herdr-managed pane.
- The intended Root owner manages only verified descendants. The packaged child launcher passes a non-secret handoff; a Child TUI is passive and navigates only to an existing session. It does not become another manager.
- The Child spawn target is verified before any credential is placed into the Child environment: the launcher acquires the credential together with the service discovery it needs for server identity, selects the kernel-attested executable image (`/proc/<pid>/exe`) of the already authenticated service process, re-checks it with a credential-free version probe against the verified service version, and re-binds the spawned image after spawn (mismatch kills the child). The credential-carrying Child environment is built only after that verification succeeds. PATH candidates, wrappers, and unverified fallbacks never receive the credential, and an unverifiable target denies the Child launch fail-closed. The verification-to-spawn window is documented residual risk, not an OS-level integrity guarantee.
- Multiple TUIs connected to one OpenCode service may receive events for multiple roots; ownership filtering is required. Shared-service isolation has not completed formal host acceptance.

## Supported evaluation boundary

The intended scope is Linux, same host, same OS user, and a registered local OpenCode service. Remote, standalone, unauthenticated, cross-user, and other-platform configurations are unsupported. The server-plugin package entry (`.` / `setupV2`) is retired: remove it from the OpenCode server `plugin` list. It only emits a migration warning and cannot manage panes; the Native TUI entry does not fall back to it.

## Disable and rollback

The current safe state is to leave the authentication profile unset and not activate pane management. If a local evaluation has loaded the TUI entry, remove that entry from `cli.json`; remove the retired package from the server `plugin` list as well. Follow the host's normal plugin reload lifecycle—do not stop or replace the OpenCode service, terminate unrelated sessions, or close panes as a rollback shortcut.

Do not delete an unresolved Recovery Marker or take over an owner generation while a managed pane may remain. The manager intentionally fails closed in that condition. V1 maintenance remains separate on `support/v1.x`; do not load V1 and V2 management paths concurrently.

See [V2 migration notes](migration-v2.md), the [configuration reference](configuration.md), and the [acceptance record](superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md) for the current limitations and acceptance status.
