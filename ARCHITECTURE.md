# Architecture

DeviationDesk is a single Node.js process bound to loopback. The browser uses a JSON API, and SQLite stores sensor readings, workflow state, audit events, and notifications.

| Component | Responsibility |
| --- | --- |
| [HTTP server](server.mjs) | Role authentication, input limits, pagination, and dashboard responses |
| [Workflow](workflow.mjs) | Transactional ingestion, state transitions, effectiveness checks, and audit events |
| [Dashboard](app.js) | Role-specific case actions, investigation evidence, and work queues |
| [Simulator](simulate.mjs) | Submit a validated sequence of synthetic temperatures |
| [Runtime](start.mjs) | Configure the local server and optional external integrations |

## Case lifecycle

A breach opens a case. Consecutive readings in the same direction update the excursion. An investigator submits findings for QA, and QA assigns CAPA after approving the investigation. The operator documents completion. The system checks monitoring coverage and recurrence, and QA closes a case only when the observation criteria are met.

Sensor readings use UTC timestamps and Celsius. A reading ID can be retried with the same data. Supplied timestamps must advance for the sensor. Closure requires coverage within the configured cadence and an in-range reading at or after the end of the observation window. Cases with a coverage gap can be restarted by QA with a recorded reason.

SQLite uses WAL mode. Workflow updates, audit events, and inbox notices commit together. Run one server process per database for scheduler and Slack delivery. Stop the server before copying the database for backup, or use SQLite tooling that supports consistent online backups.

