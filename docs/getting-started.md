# Getting Started

> **V2 is not generally production-ready.** The formally catalog-approved profile remains OpenCode `2.3.2`. A separately gated OpenCode `2.5.1` limited-use path is implemented for Herdr `0.9.4`, Protocol `22`, Linux, same host and OS user, and a registered local authenticated service. The 2.5.1 catalog remains `UNVERIFIED` / `NOT_APPROVED`, `defaultEnabled: false`; Runtime acceptance remains `PARTIAL`. Automatic idle close is disabled. Released package `2.2.0` does not include this change; wait for a later Owner-approved release.

For existing V1 installations, use the maintained [`support/v1.x` branch](https://github.com/yohi/herdr-opencode-child-panes/tree/support/v1.x) and its version-specific instructions. Do not treat this V2 branch as a V1 upgrade guide.

## V2 TUI loader contract (scoped evidence)

OpenCode `2.3.2` loader evidence shows the package's `./tui` export is loaded from the TUI plugin configuration in `cli.json` under the OpenCode global config directory (for example, `$XDG_CONFIG_HOME/opencode/cli.json`). A `plugins` entry may identify a package or local path:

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

The package must expose `./tui`, whose default export is an object with a non-empty `id` and a `setup` function. The loader evidence verified setup, reload cleanup, and process-exit cleanup on OpenCode `2.3.2`; a 2.5.1 package-loader trial was not performed. The npm registry / `opencode plugin add` path was not tested. This is not product acceptance and does not itself enable pane management.

## Current activation state

- For the 2.5.1 limited path only, set all three values explicitly: `HERDR_CHILD_PANES=true`, `HERDR_CHILD_PANES_AUTH_PROFILE=candidate-a-local-service-2.5.1`, and `HERDR_CHILD_PANES_LIMITED_USE=1`. This exact profile remains `UNVERIFIED` / `NOT_APPROVED`; the policy accepts only that fixed candidate through the limited path and never generalizes the opt-in to another Profile.
- `HERDR_CHILD_PANES=false` is an additional fail-closed disable switch that overrides an explicit opt-in; it does not replace the catalog and evidence gating, and leaving the profile unset remains the default stop state.
- Runtime authentication must still confirm OpenCode `2.5.1`, Herdr `0.9.4`, Protocol `22`, the registered local service, and an accepted credential. Root ownership, target validation, replay protection, Child executable attestation, and Guarded Rollback remain enforced.
- Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID`, and `HERDR_SOCKET_PATH` to a Root TUI. `HERDR_SESSION` is optional for the default session; absence maps internally to `default` without changing the environment. Child TUI context also requires Herdr workspace and tab identity. Do not synthesize these values outside a Herdr-managed pane.
- The intended Root owner manages only verified descendants. The packaged child launcher passes a non-secret handoff; a Child TUI is passive and navigates only to an existing session. It does not become another manager.
- The Child spawn target is verified before any credential is placed into the Child environment: the launcher acquires the credential together with the service discovery it needs for server identity, selects the kernel-attested executable image (`/proc/<pid>/exe`) of the already authenticated service process, re-checks it with a credential-free version probe against the verified service version, and re-binds the spawned image after spawn (mismatch kills the child). The credential-carrying Child environment is built only after that verification succeeds. PATH candidates, wrappers, and unverified fallbacks never receive the credential, and an unverifiable target denies the Child launch fail-closed. The verification-to-spawn window is documented residual risk, not an OS-level integrity guarantee.
- Multiple TUIs connected to one OpenCode service may receive events for multiple roots; ownership filtering is required. Shared-service isolation has not completed formal host acceptance.

## Supported evaluation boundary

The intended scope is Linux, same host, same OS user, and a registered local OpenCode service. Remote, standalone, unauthenticated, cross-user, and other-platform configurations are unsupported. The server-plugin package entry (`.` / `setupV2`) is retired: remove it from the OpenCode server `plugin` list. It only emits a migration warning and cannot manage panes; the Native TUI entry does not fall back to it.

## Disable and rollback

To disable limited use, set `HERDR_CHILD_PANES=false`, unset `HERDR_CHILD_PANES_LIMITED_USE` and `HERDR_CHILD_PANES_AUTH_PROFILE`, and restart the Root TUI. The retired server-plugin entry must remain absent; the active package entry, when installed, belongs in the TUI `plugins` list. Rollback does not close existing Child panes. Inspect ownership before any manual close; do not stop or replace the OpenCode service, terminate unrelated sessions, or clear an unresolved Recovery Marker.

Do not delete an unresolved Recovery Marker or take over an owner generation while a managed pane may remain. The manager intentionally fails closed in that condition. V1 maintenance remains separate on `support/v1.x`; do not load V1 and V2 management paths concurrently.

See [V2 migration notes](migration-v2.md), the [configuration reference](configuration.md), and the [acceptance record](superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md) for the current limitations and acceptance status.
