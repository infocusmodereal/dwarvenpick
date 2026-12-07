<p align="center">
  <img src="frontend/public/brand/mark-light.png" width="140" alt="dwarvenpick logo" />
</p>

# dwarvenpick

[![CI](https://github.com/infocusmodereal/dwarvenpick/actions/workflows/ci.yml/badge.svg)](https://github.com/infocusmodereal/dwarvenpick/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

`dwarvenpick` is a web-based SQL workbench focused on secure, audited ad-hoc querying across multiple data platforms.

## Features

- Tabbed SQL editor (Monaco) with syntax highlighting and keyboard shortcuts.
- SQL autocomplete (keywords + explorer objects).
- Server-backed script library with private/shared spaces, folder tree browsing, tags, autosave, version history, and optional connection binding.
- Validate SQL with engine-aware `EXPLAIN` (inline editor markers when available).
- Safe scripting: run semicolon-delimited multi-statement scripts with stop-on-error and transaction options.
- Explain and analyze query plans (engine-aware).
- Results grid with pagination, current-page sorting, and governed full-result CSV export with a visible server row cap.
- CLI package for authenticated terminal query execution via Local or LDAP auth.
- [Local MCP server](docs/cli.md#connect-an-mcp-client) for connection discovery, profile-aware schema inspection, and governed SQL.
- Connection catalog and connection management UI.
- Governance:
    - Groups and access rules (per-connection query/export/read-only controls) persisted in the application database.
    - Local user management for development and small deployments, with durable password resets and last-seen state.
- Audit trail:
    - Persisted user query history with configurable retention and optional SQL text redaction.
    - Persisted admin audit events with configurable retention.
- Operations:
    - System Health (SYSTEM_ADMIN) with engine-specific cluster checks.

## Supported engines

Current focus is JDBC-backed SQL engines:

- PostgreSQL
- MySQL
- MariaDB
- Trino
- StarRocks (via MySQL protocol, including external catalogs)
- Vertica (external driver)
- Aerospike (via Aerospike JDBC)

## Quick start (local, Docker Compose)

Prerequisites:

- Docker Desktop (or compatible Docker engine) with Compose support.

Start the full stack:

```bash
docker compose -f deploy/docker/docker-compose.yml up -d --build
```

Open:

- UI: `http://localhost:3000`
- Backend health: `http://localhost:3000/api/health`

Seeded local development users (dev only, do not reuse in production):

- `admin / Admin1234!` (roles: `SYSTEM_ADMIN`, `USER`)
- `analyst / Analyst123!` (role: `USER`)

Seeded OIDC (Keycloak) user for local SSO:

- Keycloak: `http://localhost:8081` (`admin / admin`)
- Realm: `dwarvenpick`
- User: `oidc-admin / Admin1234!`

Seeded databases in local compose:

- PostgreSQL sample source: `localhost:5432`, db `dwarvenpick`, user `dwarvenpick`, password `dwarvenpick`
- MySQL sample source: `localhost:3306`, db `orders`, user `readonly`, password `readonly`
- MariaDB sample source: `localhost:3307`, db `warehouse`, user `readonly`, password `readonly`
- Vertica sample source: `localhost:5433`, db `warehouse`, user `dbadmin`, password `dwarvenpick`
- StarRocks sample source: `localhost:9030`, db `warehouse`, user `readonly`, password `readonly`
- Trino sample source: `localhost:8088`, catalog/schema `tpch/sf1`, user `trino` (no password)
- Aerospike sample source: `localhost:3005`, namespace `test` (no auth)

The sample datasets include both transactional-style tables and analytical-style tables/views to exercise query/explain behavior.

## Persistence

The application database stores runtime state that must survive restarts and multi-replica rollouts:

- HTTP sessions
- query history, active query status, buffered query results, and audit events
- snippets and scripts/resources
- users, RBAC groups, access mappings, connections, and credential profile metadata
- connection pause state
- uploaded custom JDBC driver metadata

Schema changes are managed by Flyway migrations. Existing deployments with pre-created tables are baselined and then
migrated forward on startup.

Use a shared PostgreSQL metadata DB for production and HA deployments. The default local H2 database is intended for
development only.

The backend also uses `DWARVENPICK_EXTERNAL_DRIVERS_DIR` (default: `/opt/app/drivers`) as an artifact directory for:

- JDBC driver jars uploaded from the UI
- JDBC driver jars downloaded from Maven or an internal Maven-compatible repository
- Uploaded TLS/SSL certificates and generated keystores/truststores

Docker Compose mounts a named volume at `/opt/app/drivers` so these file artifacts persist across restarts.

Driver uploads, Maven installs, and TLS certificate uploads are disabled by default. Enable artifact writes only when
all backend replicas can access the same artifact storage, or when you intentionally run a single backend instance.

For Kubernetes (Helm), enable the external drivers volume and back it with a PVC:

- `.Values.drivers.external.enabled=true`
- `.Values.drivers.external.createPvc=true` (or provide `.Values.drivers.external.existingClaim`)

## Observability

- Logs: backend logs are emitted to stdout as JSON. Configure levels with `LOGGING_LEVEL_ROOT` and `LOGGING_LEVEL_COM_DWARVENPICK`.
- Metrics: `GET /actuator/prometheus` (toggle with `DWARVENPICK_METRICS_PROMETHEUS_ENABLED`).

## Development

Prerequisites:

- Java 21 (backend)
- Node.js 22 + npm (frontend)

The backend uses Spring Boot 4.0 and Kotlin 2.2. Use the checked-in Gradle wrapper
(8.14.3) rather than an older system Gradle. Upgrades from 0.40.x must follow the
[0.41.1 release notes](docs/release-0.41.1.md), including the database and external-identity migration steps.

Backend:

```bash
./gradlew :backend:app:bootRun
```

Frontend:

```bash
cd frontend
npm ci
npm run dev
```

By default the Vite dev server runs on `http://localhost:5173` and proxies `/api` and `/actuator` to `http://localhost:8080`.

## Repository layout

- `backend/`: Kotlin + Spring Boot backend (Gradle)
- `frontend/`: React + TypeScript web application
- `cli/`: Node.js CLI for authenticated query execution
- `deploy/`: Docker and Helm deployment assets
- `docs/`: User and operator documentation (published to GitHub Pages)

## Documentation

- User docs (GitHub Pages): https://infocusmodereal.github.io/dwarvenpick/
- Contributing: `CONTRIBUTING.md`
- Agent conventions: `AGENTS.md`

## Releases

Releases are cut from Git tags (`vX.Y.Z`). Pushing a tag triggers the `Release` GitHub Actions workflow, which publishes a GitHub Release with a versioned backend jar and Helm chart package.

## License

Apache-2.0. See `LICENSE`.

LDAP operators can configure supplemental per-user internal groups for temporary access without directory changes. See [authentication](docs/authentication.md#supplemental-ldap-user-groups).

### Integrity and concurrency

Accounts use stable IDs and explicit external identity links. Group memberships have
one authorization source, script writes reject stale revisions, and execution audit
records retain the rules and limits used at submission. See [authentication](docs/authentication.md),
[upgrade notes](docs/operations.md#identity-and-revision-integrity-upgrade) and
[governance](docs/governance.md#execution-authorization-evidence) before upgrading.
