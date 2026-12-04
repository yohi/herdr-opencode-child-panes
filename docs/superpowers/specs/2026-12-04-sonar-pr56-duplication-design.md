# Sonar PR #56 Duplication Reduction Design

## Intent

Resolve PR #56's SonarCloud Quality Gate failure: new-code duplication is
4.00665% (241 of 6,015 lines), above the 3% limit.

## Approaches

1. **Extract repeated test setup and fixtures (selected):** keep all test cases
   and assertions while moving common setup into test-support helpers or
   file-local builders. This addresses the reported duplication without
   changing product behavior.
2. Delete or merge similar tests: less refactoring, but loses regression
   coverage; not selected.
3. Raise the Sonar threshold or exclude files: hides the measured duplication;
   not selected.

## Scope and constraints

- Refactor test code only, guided by Sonar's duplication blocks.
- Preserve test cases, assertions, and fixture semantics.
- Do not change production behavior or Sonar configuration.
- Leave unrelated working-tree files untouched.

## Verification

Run focused tests for the refactored suites, then `npm run lint`,
`npm run typecheck`, `npm run test`, and `npm run build`. Confirm the updated
SonarCloud analysis reports new-code duplication at or below 3%.
