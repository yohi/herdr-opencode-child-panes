# Getting Started

> **V2 is not generally production-ready.** The fixed OpenCode `2.5.1` / Herdr `0.9.4` or `0.9.5` / Protocol `22` policy is `VERIFIED` / `APPROVED` with `defaultEnabled: false`; explicit opt-in is still required. Runtime evidence is limited to the preserved MAX=1 evaluation. MAX=2, multiple Child behavior, and packaged-product host acceptance remain unverified. The policy is not in released package `2.2.0`.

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

- The fixed OpenCode `2.5.1` profile supports exactly Herdr `0.9.4` and `0.9.5` with Protocol `22`. Automatic selection still requires explicit opt-in through `HERDR_CHILD_PANES=true` or Boolean `options.childPanes.enabled: true`; the profile variable may be omitted, and the Native TUI entry selects a unique approved profile only when fresh trusted observations match. For evaluation, keep the existing opt-in and set `HERDR_CHILD_PANES_MAX=1` or `options.childPanes.maxPanes: 1`; the default maximum is `4`. Keep runtime evaluation within Linux, the same host and OS user, and the registered authenticated local service. The preserved runtime evidence is scoped to MAX=1; MAX=2, multiple Child behavior, and packaged-product host acceptance remain unverified. The default remains non-opted-in, and no other profile is approved by this policy.
- An explicit disable in either source wins: `HERDR_CHILD_PANES=false` or Boolean `options.childPanes.enabled: false` denies activation even if the other source says true. Leaving the profile unset is not a stop switch after opt-in. Profile selection remains separate from runtime authentication and permission to perform Herdr operations.
- Runtime authentication must still confirm OpenCode `2.5.1`, Herdr `0.9.4` or `0.9.5`, Protocol `22`, the registered local service, and a required credential. Root ownership, target validation, replay protection, Child executable attestation, and Guarded Rollback remain enforced. Same-OS-user visibility of the Child's exec-time environment through Linux `/proc/<pid>/environ` remains a credential risk; policy adoption does not reduce it.
- Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID`, and `HERDR_SOCKET_PATH` to a Root TUI. `HERDR_SESSION` is optional for the default session; absence maps internally to `default` without changing the environment. Child TUI context also requires Herdr workspace and tab identity. Do not synthesize these values outside a Herdr-managed pane.
- The intended Root owner manages only verified descendants. The packaged child launcher passes a non-secret handoff; a Child TUI is passive and navigates only to an existing session. It does not become another manager.
- The Child spawn target is verified before any credential is placed into the Child environment: the launcher acquires the credential together with the service discovery it needs for server identity, selects the kernel-attested executable image (`/proc/<pid>/exe`) of the already authenticated service process, re-checks it with a credential-free version probe against the verified service version, and re-binds the spawned image after spawn (mismatch kills the child). The credential-carrying Child environment is built only after that verification succeeds. PATH candidates, wrappers, and unverified fallbacks never receive the credential, and an unverifiable target denies the Child launch fail-closed. The verification-to-spawn window is documented residual risk, not an OS-level integrity guarantee.
- Multiple TUIs connected to one OpenCode service may receive events for multiple roots; ownership filtering is required. Shared-service isolation has not completed formal host acceptance.

## Supported evaluation boundary

The intended scope is Linux, same host, same OS user, and a registered local OpenCode service. Remote, standalone, unauthenticated, cross-user, and other-platform configurations are unsupported. The server-plugin package entry (`.` / `setupV2`) is retired: remove it from the OpenCode server `plugin` list. It only emits a migration warning and cannot manage panes; the Native TUI entry does not fall back to it.

## Disable and rollback

To disable the feature, set `HERDR_CHILD_PANES=false` or Boolean `options.childPanes.enabled: false`, unset `HERDR_CHILD_PANES_AUTH_PROFILE` (and the legacy `HERDR_CHILD_PANES_LIMITED_USE` variable if present), and restart the Root TUI. Either explicit disable dominates an enable in the other source. The retired server-plugin entry must remain absent; the active package entry, when installed, belongs in the TUI `plugins` list. Rollback does not close existing Child panes. Inspect ownership before any manual close; do not stop or replace the OpenCode service, terminate unrelated sessions, or clear an unresolved Recovery Marker.

Do not delete an unresolved Recovery Marker or take over an owner generation while a managed pane may remain. The manager intentionally fails closed in that condition. V1 maintenance remains separate on `support/v1.x`; do not load V1 and V2 management paths concurrently.

See [V2 migration notes](migration-v2.md), the [configuration reference](configuration.md), and the [acceptance record](superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md) for the current limitations and acceptance status.
