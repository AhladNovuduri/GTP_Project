# DeviationDesk v1.1.0

## Run the judging scenario

Extract the release archive, open a terminal in the DeviationDesk folder, and run `node judge.mjs` with Node.js 24 or later. The script prints a localhost URL, access tokens, and the case IDs to inspect. It uses an in-memory database and no external services.

## What changed

- CAPA effectiveness now follows the recorded cold room and failure mode, with linked recurrence evidence and separate triage for other excursions.
- The dashboard captures structured findings, corrective actions, preventive actions, and a versioned case-evidence export.
- Draft providers must cite current reading IDs. Tests cover provider failures, Slack retry behavior, mixed API writes, and recovery after restart.
- The repository includes the Codex evidence pack and reproducible release checks.

Use synthetic records. Live Slack and model providers require separately configured credentials and are outside the default workflow.

