# Native management route pulse test synchronization

## Intent

Make the regression test for an unattributable deleted child deterministic under CI load.

## Design

Keep the production deletion guard unchanged. In `test/native-management.test.ts`, expose the observed child route status from the test fixture and wait until the child has published a pulse for `child-b` before deleting `child`. This removes the fixed-delay assumption while preserving the scenario and its capacity assertions.

## Alternatives

- Change production deletion behavior: not justified by the available failure evidence; the guard already requires a post-deletion route pulse.
- Keep the fixed delay or only rerun CI: does not remove the race.

## Verification

Run the affected test, then the full unit-test suite.
