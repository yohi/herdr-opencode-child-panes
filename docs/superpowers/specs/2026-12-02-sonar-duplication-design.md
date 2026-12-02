# Sonar Duplication Reduction Design

## Intent

Reduce PR #55's new-code duplication below SonarCloud's 3% quality-gate limit
without weakening the gate or changing runtime behavior.

## Approach

Extract the shared passive-target fixture structure used by
`test/passive-channel.test.ts` and `test/passive-target.test.ts` into a
parameterized builder in `test-support`. Preserve each suite's clock value and
workspace directory argument, as well as all assertions and coverage.
Changing the quality-gate threshold would hide rather than remove duplication;
broader refactoring is unnecessary for this finding.

## Scope and verification

This is test-only. No production source or Sonar configuration changes. Run the
two affected test files and the repository checks; confirm the updated
SonarCloud PR analysis passes the duplication condition.
