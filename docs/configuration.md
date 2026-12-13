# Configuration

> **V2 is not production ready.** This package's Native TUI entry is evaluated only against OpenCode `2.3.2` and Herdr `0.9.4` on Linux, on the same host and OS user with a registered local service. Candidate A is `APPROVED` and catalog-`VERIFIED` (2026-12-06 Child-flow evidence) but ships `defaultEnabled: false`; it starts only under explicit opt-in via `HERDR_CHILD_PANES_AUTH_PROFILE` plus matching runtime authentication evidence. Loading the TUI entry does not enable management. Formal host acceptance remains incomplete, so this is not a production configuration.

The Native TUI lifecycle settings are read from environment variables. Invalid values fall back to documented defaults instead of throwing. The server-plugin entry is retired and does not use these settings. For loader scope, disable/rollback, and runtime prerequisites, see [getting-started.md](getting-started.md).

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
| `HERDR_CHILD_PANES` | `true` | `true`, `false`, `0`, `1`, `yes`, `no` | Additional master switch. Any value parsed as false disables the Root. Keep `false` for a fail-closed disable; it does not replace leaving the authentication profile unset. |
| `HERDR_CHILD_PANES_MAX` | `4` | Positive integer | Maximum number of concurrently managed child panes. |
| `HERDR_CHILD_PANES_IDLE_MS` | `10000` | Positive integer (milliseconds) | Grace period before an idle child pane is closed. |
| `HERDR_CHILD_PANES_DIRECTION` | `auto` | `auto`, `right`, `down` | Parsed for backward compatibility. The fixed child-pane layout always splits right for the first child and down within the right column for additional children, so this value does not affect layout. |
| `HERDR_CHILD_PANES_AUTH_PROFILE` | _(unset)_ | A catalogued authentication profile id | Native TUI only. **Explicit opt-in** for pane management: the catalog must mark a profile both `VERIFIED` and `APPROVED`, and the runtime must observe matching authentication evidence. Otherwise the Root may hold ownership and answer launch-evidence requests but starts no panes. Candidate A (`candidate-a-local-service`) is `APPROVED` and catalog-`VERIFIED` (2026-12-06) but ships `defaultEnabled: false`, so setting this variable is the only supported way to start it. The credential-carrying Child additionally requires a verified executable spawn target; an unverifiable target denies the launch fail-closed. Formal host acceptance is an additional operational prerequisite, not a runtime-checked flag. There is no fallback to another attach path. |
| `HERDR_CHILD_PANES_DEBUG` | `false` | `true`, `false`, `0`, `1`, `yes`, `no` | Enables debug logging when parsed as `true`, `1`, or `yes`. |

## Fallback behavior

- Non-integer values for numeric variables are ignored and the default is used.
- Values below `1` for integer settings are ignored and the default is used.
- Unrecognized boolean strings fall back to the default.
- Empty values are treated as unset and fall back to the default.

## Security implications

- `HERDR_ENV` and `HERDR_PANE_ID` must be provided by Herdr, not by untrusted sources.
- `HERDR_CHILD_PANES_DEBUG` may emit detailed logs. Do not enable in environments where session IDs or pane contents are sensitive.
- Candidate A obtains the registered local service credential through the public service API and places it in the passive child TUI's startup environment; it is not sent through Herdr argv, a URL, or a shell command. The catalog records Candidate A as `VERIFIED` (2026-12-06) with `defaultEnabled: false`, so it starts only under the explicit `HERDR_CHILD_PANES_AUTH_PROFILE` opt-in described in the table above. Same-UID exposure of the Child's exec-time environment through Linux `/proc/<pid>/environ` remains an accepted residual risk (R-01): environment-variable deletion suppresses future child-process inheritance only. The historical OpenCode log canary match is accepted with limitations (R-04). An unverifiable executable target denies the Child launch fail-closed. With formal host acceptance still blocked, this is not a production-safe credential boundary.

## Example configuration

```sh
export HERDR_CHILD_PANES=false
unset HERDR_CHILD_PANES_AUTH_PROFILE
```

This is the safe disabled configuration. Candidate A is catalog-`VERIFIED` but formal host acceptance remains blocked, so do not set `HERDR_CHILD_PANES_AUTH_PROFILE` until host acceptance has been obtained; host acceptance is an operational prerequisite, not a runtime-checked flag. V2 loader installation through npm / `opencode plugin add` has not been verified.

## OpenCode 2.5.1 candidate (not yet enabled)

The separately catalogued `candidate-a-local-service-2.5.1` is
`UNVERIFIED/NOT_APPROVED` and remains disabled by default. Its SDK compatibility
check compiles and builds against the published 2.5.1 client, plugin and theme
packages; this is not runtime acceptance. Do not opt in or transfer approval
from another OpenCode version. Child Attach, Heartbeat and idle-close runtime
acceptance remains pending.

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
