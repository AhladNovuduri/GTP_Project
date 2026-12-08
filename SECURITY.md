# Security

The supported deployment is a single-user workstation running the application on loopback with synthetic records.

## Controls and boundaries

- Four distinct role tokens are required. Keep them out of repository files, screenshots, and support logs.
- The server checks role permissions, restricts host and write origins, bounds request bodies, and serves the dashboard with a restrictive content security policy.
- Application audit events record workflow actions. Anyone with direct write access to the SQLite file can change its contents. Protect the database with operating system permissions.
- The optional AI provider receives evidence only when an investigator requests a draft. Slack receives notice text when its webhook is configured. Confirm the destination and data handling before enabling either integration.
- Keep Node.js and the host operating system updated. The project has no npm runtime dependencies.

Report suspected vulnerabilities privately to the repository owner with the affected file or version, impact, and a minimal description. Use synthetic records and omit tokens, webhooks, and operational data.

