# Configuration

> **V2 is not generally production-ready.** OpenCode `2.3.2` remains an approved profile. The fixed OpenCode `2.5.1` / Herdr `0.9.4` and `0.9.5` / Protocol `22` profile is `VERIFIED` / `APPROVED` and remains `defaultEnabled: false`; automatic selection still requires explicit opt-in. Runtime evidence is limited to the preserved MAX=1 evaluation. MAX=2, multiple Child behavior, and packaged-product host acceptance remain unverified. Released package `2.2.0` does not contain this policy. When explicitly selected, the ordinary product `./tui` entry performs automatic Idle Close after `HERDR_CHILD_PANES_IDLE_MS`.

The Native TUI lifecycle settings can be set in the plugin's `cli.json` options or through environment variables. For `enabled`, an explicit disable in either source wins over an enable in the other; `maxPanes` keeps its normal precedence: valid plugin option, then valid environment variable, then documented default. Invalid values fall back instead of throwing. Automatic profile selection requires explicit opt-in through a strict true-like environment value (`true`, `1`, `yes`, without surrounding whitespace) or the actual Boolean option `enabled: true`. An explicit disable still denies activation. The server-plugin entry is retired and does not use these settings. For loader scope, disable/rollback, and runtime prerequisites, see [getting-started.md](getting-started.md).

The supported plugin-specific options are nested under `childPanes`:

```json
{
  "plugins": [
    {
      "package": "@yohi/herdr-opencode-child-panes",
      "options": {
        "childPanes": {
          "enabled": true,
          "maxPanes": 1
        }
      }
    }
  ]
}
```

## Required environment variables

| Variable | Description |
| --- | --- |
| `HERDR_ENV` | Identifies the Herdr environment. Herdr sets this inside the managed pane. |
| `HERDR_PANE_ID` | ID of the Herdr pane hosting this TUI. Herdr sets this inside the managed pane. |
| `HERDR_SESSION` | Optional named Herdr session identity. Herdr 0.9.4 omits this for the default session; only absence maps internally to `default`. Explicit empty or whitespace-padded values are invalid. |
| `HERDR_SOCKET_PATH` | Herdr socket path required for Root ownership. Set by Herdr. |

If a required value is missing, the Root does not initialize. Passive Child setup additionally requires Herdr workspace and tab identity; do not synthesize Herdr values outside a Herdr-managed pane.

## Optional environment variables

| Variable | Default | Valid values | Description |
| --- | --- | --- | --- |
| `HERDR_CHILD_PANES` | `true` | `true`, `false`, `0`, `1`, `yes`, `no` | Activation switch. Any value parsed as false disables the Root even if `options.childPanes.enabled` is true. This existing Boolean parser trims surrounding whitespace and ignores case; invalid and empty values use the default. |
| `HERDR_CHILD_PANES_MAX` | `4` | Positive integer | Maximum number of concurrently managed child panes; a valid `options.childPanes.maxPanes` wins, then this variable, then the default. |
| `HERDR_CHILD_PANES_IDLE_MS` | `10000` | Positive integer (milliseconds) | Grace period before an idle child pane is closed under an approved profile, including the explicitly selected 2.5.1 candidate on this branch. |
| `HERDR_CHILD_PANES_DIRECTION` | `auto` | `auto`, `right`, `down` | Parsed for backward compatibility. The fixed child-pane layout always splits right for the first child and down within the right column for additional children, so this value does not affect layout. |
| `HERDR_CHILD_PANES_AUTH_PROFILE` | _(unset)_ | A catalogued authentication profile id | Native TUI only. A valid explicit profile selects the fixed catalog path; an invalid, empty, unapproved, or mismatched explicit value is denied without automatic fallback. When unset, automatic selection is eligible only after explicit opt-in by `HERDR_CHILD_PANES=true` or Boolean `options.childPanes.enabled: true`. The existing OpenCode 2.3.2 explicit-profile path remains compatible. Profile selection does not replace runtime authentication or authorize Herdr operations. Configuration cannot approve a profile. |
| `HERDR_CHILD_PANES_LIMITED_USE` | _(unset)_ | Exactly `1` | Legacy selector for the prior fixed 2.5.1 limited-use path. It is not required by the approved 2.5.1 candidate policy on this branch; it cannot alter catalog policy, authentication, ownership, or executable-attestation requirements. |
| `HERDR_CHILD_PANES_LAB_IDLE_CLOSE` | _(unset)_ | Exactly `1` | Isolated Runtime Lab entry only (`npm run build:lab`, not packaged). It is not used by the ordinary product `./tui` entry. Product Idle Close is governed by the selected approved profile and `HERDR_CHILD_PANES_IDLE_MS`; every close still passes the full guard. Not for production. |
| `HERDR_CHILD_PANES_DEBUG` | `false` | `true`, `false`, `0`, `1`, `yes`, `no` | Enables fixed-category runtime diagnostics only when the value is exactly `true`, `1`, or `yes` (case-insensitive, without surrounding whitespace). |

## Fallback behavior

- Non-integer values for numeric variables are ignored and the default is used.
- Values below `1` for integer settings are ignored and the default is used.
- Unrecognized boolean strings fall back to the default.
- Empty values are treated as unset and fall back to the default.

## Security implications

- `HERDR_ENV` and `HERDR_PANE_ID` must be provided by Herdr, not by untrusted sources.
- Runtime diagnostics are written only when `HERDR_CHILD_PANES_DEBUG` is explicitly enabled. They contain fixed event/outcome categories, numeric temporary correlation values, elapsed times, counts, and boolean flags; they do not contain credentials, session/pane IDs, conversation or tool content, arbitrary payloads, or exception messages. TUI stdout/stderr is not used for these diagnostics.
- The JSONL file is `$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl`. The directory is created with mode `0700`, the file with mode `0600`; writes are skipped if ownership, permissions, file type, or symlink checks fail. Appends stop at 1 MiB. To resume logging, remove the file and restart the TUI. These local files are accessible to the same OS user and consume local disk space.
- To remove only the diagnostic log, run `rm -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl"`. Do not remove the parent ownership/recovery state directory as a diagnostic cleanup step.
- The 2.5.1 candidate still requires a fresh registered-service authentication observation, exact OpenCode/Herdr/Protocol match, a required credential, Root ownership locks and revalidation, target identity checks, one-use replay protection, verified Child executable attestation, and guarded rollback. Unknown or failed checks deny mutations. Same-UID visibility of the Child's exec-time environment through Linux `/proc/<pid>/environ` remains a residual credential risk; explicit selection does not accept or reduce it.

## Example configuration

```sh
export HERDR_CHILD_PANES=false
unset HERDR_CHILD_PANES_AUTH_PROFILE
```

To disable the feature, set `HERDR_CHILD_PANES=false` or set `options.childPanes.enabled` to Boolean `false`, then restart the Root TUI. Either explicit disable wins even if the other source says `true`; also unset `HERDR_CHILD_PANES_AUTH_PROFILE` (and the legacy `HERDR_CHILD_PANES_LIMITED_USE` selector if present) as part of the documented rollback procedure. Leaving the profile unset alone is not a stop switch when an explicit opt-in remains. Existing Child panes are not closed by rollback; inspect and close only panes whose ownership is independently known. Do not clear an unresolved Recovery Marker or terminate unrelated sessions.

## OpenCode 2.5.1 activation

The fixed policy is `VERIFIED` / `APPROVED` for OpenCode `2.5.1`, Herdr
`0.9.4` or `0.9.5`, and Protocol `22`, but remains disabled by default.
Automatic selection requires explicit opt-in. Runtime evidence is limited to
the preserved isolated MAX=1 evaluation; MAX=2, multiple Child behavior, and
packaged-product host acceptance remain unverified. Released package `2.2.0`
does not contain this policy. Supported evaluation scope remains Linux, the
same host and OS user, and the registered authenticated local service.

```sh
export HERDR_CHILD_PANES=true
export HERDR_CHILD_PANES_MAX=1
```

Alternatively, set `options.childPanes.enabled` to `true` and
`options.childPanes.maxPanes` to `1` in the Native TUI plugin entry. A Boolean
`enabled: true` is sufficient opt-in for automatic profile selection when the
profile environment variable is unset, unless either the environment switch or
plugin option explicitly disables activation. A profile left unset is not a
stop switch after opt-in. Configuration options do not approve profiles or
replace runtime authentication checks.

Load the package's Native TUI export (`./tui`) from the TUI plugin list in
`cli.json`; do not register the retired server-plugin entry. Herdr must provide
`HERDR_ENV`, `HERDR_PANE_ID`, and `HERDR_SOCKET_PATH`; an unset `HERDR_SESSION`
is valid for the default Herdr session. Runtime requirements are OpenCode
`2.5.1`, Herdr `0.9.4` or `0.9.5`, Protocol `22`, Linux, same host and OS user, and a
registered local authenticated service with a required credential. The profile
variable may be omitted: the plugin selects the unique approved catalog entry
matching fresh observations. A missing, incomplete, ambiguous, or mismatched
observation fails closed. No other profile or version is accepted by this
path.

Child pane creation, attach, status, guarded rollback, guarded cleanup after
confirmed session deletion, and automatic Idle Close are enabled by the normal
product entry after explicit feature opt-in, profile selection, and successful
authentication. The configured grace period is `HERDR_CHILD_PANES_IDLE_MS`.
Runtime evidence remains PARTIAL and scoped to the preserved isolated MAX=1
evaluation: it confirmed Child A normal Idle Close and capacity release, but
not Child B attach or Root/other-Pane preservation. MAX=2, multiple Child
behavior, and packaged-product host acceptance are unverified. See
[operations](operations.md) and [migration status](migration-v2.md).
The TUI shows non-secret diagnostics for profile selection, missing Herdr
environment, version/authentication failure, ownership failure, and limited
management start. A missing toast can also mean the TUI plugin was not loaded;
the plugin cannot report its own absence.

`defaultEnabled: false` remains unchanged: automatic profile selection requires
explicit opt-in through `HERDR_CHILD_PANES=true` or Boolean
`options.childPanes.enabled: true`, and either explicit disable takes
precedence. The
`VERIFIED` / `APPROVED` catalog state applies only to this candidate branch. It
is not the Human Owner's final adoption decision or production deployment
approval. A previously loaded release does not acquire this behavior until an
updated plugin artifact is loaded. Child B attach and Root/other-Pane
preservation remain unknown.

## OpenCode 2.4.2 candidate (not yet enabled)

The separately catalogued `candidate-a-local-service-2.4.2` is
`UNVERIFIED/NOT_APPROVED`. Do not opt in to it yet. The 2.3.2 approval,
credential requirements, ownership and executable attestation are unchanged.
The candidate SDK CI job checks compilation against 2.4.2 separately; it
does not certify a live host or replace the committed dependency lock.

To collect a read-only host authentication observation with the existing
SDK, run from this repository with dependencies installed, inside the
affected Herdr Root pane's shell (with the Root TUI exited). For the
dotfiles-ai V2 launcher, match its private XDG namespace:

```sh
XDG_CONFIG_HOME="$HOME/.config/opencode-v2" \
XDG_DATA_HOME="$HOME/.local/share/opencode-v2" \
XDG_CACHE_HOME="$HOME/.cache/opencode-v2" \
XDG_STATE_HOME="$HOME/.local/state/opencode-v2" \
node scripts/probe-local-service.mjs 2.4.2
```

The probe prints only categorical outcomes and version/Herdr protocol
metadata. It does not print credentials, URLs, response bodies or errors,
create a session, mutate configuration, or operate on panes. It requires
loopback discovery, matching server version, a credential, anonymous refusal
and authenticated `server.info`; the Herdr environment must be genuine.
A successful observation is a prerequisite for a bounded real Child-flow
trial, not evidence that the full flow works. A failed/unknown observation
does not authorize weaker authentication. Do not replace the current
working profile or publish a compatibility claim until the trial is observed.

### Observed on 2026-12-08 (Owner-reported host probe)

Probe source: commit `73db736bf90ac8909fe5903e89ed430c7f8fc9e7`.
The Owner ran the documented probe in the real default Herdr session:

```json
{
  "expectedVersion": "2.4.2",
  "herdrEnvironment": true,
  "herdrSessionKind": "default",
  "herdrVersion": "0.9.4",
  "herdrProtocol": 22,
  "registeredService": "loopback",
  "credential": "present",
  "anonymous": "unauthorized",
  "authenticated": "ok",
  "serverVersion": "2.4.2",
  "result": "READ_ONLY_AUTH_OBSERVATION_PASS"
}
```

The SDK compatibility CI job on the same commit passed
([run 48047593533](https://github.com/yohi/herdr-opencode-child-panes/actions/runs/48047593533)).
Lint, typecheck and build passed. Unit tests had 639 passes, one skip and
one failure in the Root-evidence subprocess fixture, which lacked the new
session/socket prerequisites. The fixture is corrected without relaxing the
launcher checks. The corrected commit requires its own CI result.

These observations establish registered-service authentication, not the
Root TUI's own connection, event normalization, guarded split/run, child
executable binding, routing or completion. Those live operations remain
NOT_RUN for 2.4.2. The candidate stays UNVERIFIED/NOT_APPROVED in the
publishable source; an isolated, disposable trial may exercise the exact
candidate policy with a test-only catalog override and disposable service
credentials. No production credential use or automatic opt-in is authorized
by this observation.
