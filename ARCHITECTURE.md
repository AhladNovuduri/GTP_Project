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

A breach opens a case. Consecutive readings in the same direction update the excursion. An investigator records impact, containment, and the status of the suspected cause. QA approves the investigation and assigns corrective and preventive actions. The operator documents completion. Effectiveness checks match readings to the CAPA's cold room, failure direction, and observation window. An opposite-direction breach has its own case and pauses closure until it is triaged.

Sensor readings use UTC timestamps and Celsius. A reading ID can be retried with the same data. Supplied timestamps must advance for the sensor. Closure requires coverage within the configured cadence and an in-range reading at or after the end of the observation window. Cases with a coverage gap can be restarted by QA with a recorded reason.

SQLite uses WAL mode. Workflow updates, audit events, and inbox notices commit together. Run one server process per database for scheduler and Slack delivery. Stop the server before copying the database for backup, or use SQLite tooling that supports consistent online backups.

The versioned evidence export includes the current case, structured findings and CAPA scope, the audit trail, and a bounded preview of excursion readings. For large excursions, the export gives the full reading count and temperature range, identifies omitted samples, and retains the first and last 250 readings. Decision events keep the evidence IDs used for recurrence and closure.

