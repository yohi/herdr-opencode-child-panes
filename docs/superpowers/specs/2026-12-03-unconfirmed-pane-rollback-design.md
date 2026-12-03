# Unconfirmed Pane Rollback Design

## Intent

Ensure a pane created by a Root-guarded split is closed when child attach fails
or the child is deleted before launch confirmation, without treating an
unconfirmed launch as an established child.

## Design

- Record a rollback grant from the exact Root-verified split result, including
  the new pane's terminal, workspace, and tab identity.
- Use a rollback-specific guarded close path only from the orchestrator's
  unconfirmed-spawn cleanup branches. Keep ordinary `closePane` dependent on
  confirmed Root launch evidence.
- Before rollback, re-read the current Herdr pane and require its pane ID and
  terminal/workspace/tab identity to match the grant, as well as the active
  owner generation.
- On attach failure, revoke launch pulses and startup authority immediately,
  but preserve the rollback grant until close is verified. Consume it after a
  verified close; clear it when a pane is promoted to a confirmed launch or
  when the Root runtime stops.
- Do not grant rollback from an unknown/rejected split result or for any pane
  other than the exact split result.

## Constraints and non-goals

- Do not change `guarded.shutdown()`, Recovery Marker behavior, authentication
  policy, or profile activation.
- Do not weaken ordinary close authorization or permit child-session mutation.
- Keep all Herdr mutations behind the existing Guard and result verification.
- The separately deferred output-byte-limit finding remains out of scope.

## Verification

Add regressions proving that:

1. Failed attach and deletion before launch confirmation can close the exact
   split-created pane through rollback authorization.
2. Ordinary close remains denied for an unconfirmed pane.
3. A pane identity change prevents rollback close.
4. Startup authority is revoked on failure, while rollback remains available
   until close is verified.
5. Confirmed attach and Root stop revoke stale rollback grants.
