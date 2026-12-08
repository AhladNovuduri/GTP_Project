# DeviationDesk

DeviationDesk is a local application for managing synthetic cold-room deviations from sensor ingestion to QA closure. It uses a Node.js HTTP API, SQLite, and a browser dashboard. No package installation is required with Node.js 24 or later.

See the [architecture](ARCHITECTURE.md), [security guide](SECURITY.md), [contribution guide](CONTRIBUTING.md), and [changelog](CHANGELOG.md).

## Run on Windows

Open PowerShell in this folder and run:

```powershell
.\Launch-DeviationDesk.ps1
```

The launcher checks for Node.js and can use the Node runtime bundled with Codex. Select an executable explicitly with `-NodePath` if needed. Keep the console open and visit [the local dashboard](http://127.0.0.1:4387). The console prints a random access token for each role without an existing configured token. Store these like passwords and use the appropriate token to sign in. Use **Sign out** to switch roles. On restart, randomly generated tokens may change, but the database persists in `.local`.

Run tests with `.\Launch-DeviationDesk.ps1 -Test`. GitHub Actions is configured for when this folder is used as the repository root.

The dashboard shows totals across all cases and lists 100 cases per page. The notifications panel shows the most recent 100 notices for the signed-in role.

Run `node benchmark.mjs` for the isolated scale test. It uses a disposable database with 50,000 synthetic cases and 500,000 readings, checks SQLite integrity, and reports API latency for 400 requests per route at a concurrency of 24. The running app and its database are outside the test.

Run `node verify-release.mjs` to validate every shipped file and run the full regression suite 42 times with distinct deterministic sensor sequences.

## Run a complete case

1. Sign in as **sensor** and send **9.1**, then **9.3**, then **5.2** °C. The first two readings belong to one deviation and the last reading ends the excursion. The synthetic sensor limits are **2–8 °C**. You can also use `node simulate.mjs 9.1 9.3 5.2` with `DD_SENSOR_TOKEN` set.
2. Sign in as **investigator**. Select the case, inspect readings, and submit an investigation. The draft workspace displays source readings and similar closed cases. It also displays a generated draft when a provider is configured.
3. Sign in as **QA**. Return the investigation with a reason, or edit it and approve a CAPA plan with an operator due date and an observation window.
4. Sign in as **operator**. Record completion with evidence. This starts the observation window.
5. Send in-range readings on a schedule tighter than 60 seconds from CAPA completion through a reading at or just after the window ends. For a two-minute window, use readings near 30, 60, 90, and 121 seconds. A gap blocks closure. To restart a failed observation window, send a fresh in-range reading, then record the restart reason as QA. The original CAPA completion and previous observation window stay in the audit history.
6. After the window ends, refresh as **QA** and close the case if it passes. A new breach in the observation window opens a deviation and sends the monitored CAPA back for revision. The case records the triggering reading ID.

## Integrations

- **In-app inbox.** Available immediately. Assignments, QA decisions, recurrence, and overdue notices are persisted.
- **Slack.** Set `DD_SLACK_WEBHOOK` before launching to relay queued notices to an authorized channel. This includes any historical inbox entries in the database that were never delivered. External delivery is at least once, so interruptions can cause duplicate notices. Use one running instance per database for the scheduler.
- **AI drafting.** Set `DD_DRAFT_URL` to the HTTPS endpoint of an authorized provider that accepts a Chat Completions-style request. Set `DD_DRAFT_KEY` and `DD_DRAFT_MODEL` as well. Selecting **Prepare draft** sends sensor evidence and relevant prior case text to that endpoint. Leave credentials unset for local evidence review. Generated text stays editable and requires human submission and QA approval. Use synthetic records when connecting an external provider.

## Operating boundaries

This build binds to loopback and uses one token per role. The monitored sensor and operator assignment are fixed for this workflow. It has a persistent application audit history, but it is not a validated regulated system, a substitute for site procedures, or a multi-user production deployment. It handles readings in timestamp order and rejects late arrivals. Protect the database and role tokens. Use synthetic records only.

