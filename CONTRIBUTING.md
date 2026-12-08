# Contributing

Use Node.js 24 or later and the local setup in the [README](README.md). Keep changes focused and use synthetic records in fixtures.

1. Run `node --test workflow.test.mjs server.test.mjs operations.test.mjs integrations.test.mjs`.
2. For UI changes, run `node judge.mjs` and verify the workflow as sensor, investigator, QA, and operator.
3. For database and scheduler changes, run `node benchmark.mjs` against the disposable test database.
4. For a release candidate, run `node verify-release.mjs` to repeat the suite across 42 deterministic sensor sequences and recheck the repository files.

Describe behavioral changes and verification in the pull request. Record any integration or deployment step that could not be exercised locally.

