# Working on DeviationDesk

DeviationDesk runs on Node.js 24+ with SQLite and uses fictional cold-room cases. Start with [Architecture](ARCHITECTURE.md) and [Security](SECURITY.md).

- Preserve the normal entry points in the browser, simulator, Windows launcher, and HTTP API.
- Keep state changes, audit events, and notifications transactional. Preserve existing databases and retain prior decisions when a case is revised.
- Keep recurrence scoped to the recorded asset, failure mode, and observation window. Treat separate excursions as separate deviations.
- Use fictitious data in fixtures, screenshots, benchmarks, and provider tests. Keep access tokens and webhooks out of the repository.
- Preserve investigator and QA decision authority when changing AI drafting. Drafts cite existing reading IDs and need human review.
- Run the tests for the files changed. Also run `node judge.mjs --check` for changes affecting the lifecycle. See [Contributing](CONTRIBUTING.md) for release checks.

The repository does not claim validation for regulated manufacturing. Investigate security issues privately using the procedure in [Security](SECURITY.md).

