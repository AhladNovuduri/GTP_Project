# Codex evidence pack

## Project objective

Show how a small team can trace a synthetic temperature excursion from sensor alert through capture, investigation, QA decision, CAPA, and effectiveness review.

| Stage | How Codex was used | Reproducible evidence |
| --- | --- | --- |
| Understand and design | Translated the scenario into roles, a lifecycle, and acceptance conditions for closure. | [Architecture](ARCHITECTURE.md) and [working scenario](judge.mjs) |
| Build | Implemented the Node.js API, SQLite state and audit history, browser dashboard, and simulator. | [Initial project PR](https://github.com/AhladNovuduri/GTP_Project/pull/1) and [HTTP server](server.mjs) |
| Debug | Traced browser-clock skew in synthetic readings, missing end-of-window evidence, stale asynchronous drafts, and unbounded dashboard responses. | [Workflow tests](workflow.test.mjs), [API tests](server.test.mjs), and [changelog](CHANGELOG.md) |
| Evaluate | Made recurrence depend on the monitored asset and failure mode. Added restart, retry, out-of-order input, and provider-failure tests. | [Operations tests](operations.test.mjs), [integration tests](integrations.test.mjs), and [release checks](verify-release.mjs) |
| Ship | Prepared a runnable judge scenario, cross-platform CI, release packaging, and documentation. | [Run the app](README.md), [CI](.github/workflows/tests.yml), and [release workflow](.github/workflows/release.yml) |

## Model and reasoning record

Codex assisted with planning, implementation, debugging, review, and verification. Per-turn model names and reasoning-effort settings were not captured as a durable record, so this pack makes no attribution to a specific model version or setting. The optional in-app draft provider uses the model configured by the operator. Provider tests use a deterministic fixture and do not contact a live model.

The evaluation keeps decisions human-owned. Draft citations are checked against the submitted evidence IDs. Citation validation alone does not establish that each generated claim is supported. The investigator reviews the draft, and QA decides whether the investigation and effectiveness evidence justify closure.

## Reproduce the evidence

- `node judge.mjs --check` exercises QA return and resubmission, verified closure, matching recurrence, and an independent excursion.
- `node --test workflow.test.mjs server.test.mjs operations.test.mjs integrations.test.mjs` checks state transitions, integration contracts, mixed operations, and persistence after restart.
- `node verify-release.mjs` runs 42 seeded regression passes and checks each shipped file.
- `node benchmark.mjs` isolates a large synthetic database, measures local API read latency, and runs dashboard requests alongside 1,000 sensor writes and 40 case transitions.

Live Slack and AI provider requests are outside the default validation. All shipped data and cases are fictional.

