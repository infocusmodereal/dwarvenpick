---
title: CLI
nav_order: 7
---

# CLI

`dwarvenpick` includes a Node.js CLI package under `cli/` for running queries from a terminal.

The CLI uses the same backend API as the web UI. It authenticates with a session cookie and CSRF token, then submits
queries through the normal query execution endpoint. RBAC, credential profile resolution, read-only enforcement, query
limits, and audit logging all remain server-side.

## Supported authentication

The CLI supports password login with:

- Local auth
- LDAP auth

OIDC is browser-based in dwarvenpick, so the CLI does not perform OIDC password login. If your deployment is OIDC-only,
enable a secure LDAP or Local break-glass path before using the CLI.

## Install from a release tarball

Download the `dwarvenpick-cli-<version>.tgz` asset and `SHA256SUMS` from the matching GitHub Release, then verify and
install it:

```bash
sha256sum -c SHA256SUMS --ignore-missing
npm install -g ./dwarvenpick-cli-<version>.tgz
dwarvenpick --version
```

The CLI version should match the app release version shown by `/api/version` and the web UI version button.

## Install from source for development

```bash
cd cli
npm ci
npm link
```

Or run directly:

```bash
node cli/bin/dwarvenpick.js --help
```

## Environment variables

```bash
export DWARVENPICK_URL=https://dwarvenpick.example.com
export DWARVENPICK_AUTH=ldap
export DWARVENPICK_USERNAME=<username>
export DWARVENPICK_PASSWORD=<password>
export DWARVENPICK_CONNECTION=<connection-id>
export DWARVENPICK_JUSTIFICATION=<change-ticket-or-reason>
```

`DWARVENPICK_AUTH=auto` prefers LDAP when it is enabled and falls back to Local auth.

## Connect an MCP client

Install the CLI from the matching release, then configure your MCP client to start `dwarvenpick mcp` over stdio.
The server runs as a local subprocess and makes authenticated API requests to the instance in `DWARVENPICK_URL`.
Use HTTPS for remote instances. HTTP is available on loopback for local development.

```json
{
  "mcpServers": {
    "dwarvenpick": {
      "command": "dwarvenpick",
      "args": ["mcp"],
      "env": {
        "DWARVENPICK_URL": "https://dwarvenpick.example.com",
        "DWARVENPICK_AUTH": "ldap"
      }
    }
  }
}
```

Supply `DWARVENPICK_USERNAME` and `DWARVENPICK_PASSWORD` to the launched process from your client's environment
or secret manager. Some clients require explicitly forwarding these variables. If the client cannot find the
executable, set `command` to the installed executable's absolute path.

| Tool | Use |
| --- | --- |
| `list_connections` | Lists available connections, effective read-only profiles and their export permission. |
| `inspect_schema` | Lists schemas for a connection, tables for a schema, or columns for a specific table. A separate search scope finds matching objects. |
| `run_read_only_query` | Runs one statement with an explicit read-only profile and returns the first page, execution ID and next-page token. |
| `get_query_results` | Reads another JSON page using the execution ID and next-page token. Set `pageSize` to request up to 1,000 rows. |
| `export_query_results` | Exports the query's stored results to a new local CSV file using the backend's export endpoint. |

Read-only query execution requires Dwarvenpick v0.53.0 or later. From `list_connections`, select a connection and
profile. Then call `run_read_only_query` with those IDs and SQL such as `SELECT 1 AS value`. Dwarvenpick applies
the effective credential profile's execution limits and the same authorization and audit rules as the CLI.
If a profile requires justification, set `DWARVENPICK_JUSTIFICATION` before launching the server.

The first page defaults to 25 rows and accepts up to 100. Use `get_query_results` with its `executionId` and
`nextPageToken` as `pageToken` until the next token is null. `rowLimitReached` indicates whether the backend hit
its execution limit. Page retrieval and export accept recent execution IDs from the current MCP session.
If a page exceeds the MCP response size limit, request a smaller page.

CSV exports use the same backend export permissions, row limit and audit trail as the CLI. The tool returns the
absolute local path and URI of the finished file. Set `DWARVENPICK_MCP_EXPORT_DIR` in the launch environment to choose
where files are saved. The system temporary directory is the default. Each export gets a private subdirectory.
Set `spreadsheet: true` when opening the CSV in a spreadsheet that evaluates formulas.

## List connections

```bash
dwarvenpick connections --format table
```

Output formats:

- `table`
- `json`
- `csv`

Table and CSV output contain one row per effective credential profile available to the signed-in user. Each row shows
read-only/write capability, exact export permission, effective row/runtime/concurrency limits, justification mode, and
the independent elevated System Health flag. JSON keeps the same information as structured
`credentialProfilePolicies` data. Policies are user-specific RBAC results and must not be reused between accounts.

## Run queries

```bash
dwarvenpick query \
  --connection postgresql-core \
  --sql 'SELECT 1 AS value;' \
  --format table
```

Use a SQL file:

```bash
dwarvenpick run \
  --connection starrocks-dev-adhoc \
  --file ./query.sql \
  --format csv \
  --output ./results.csv
```

CSV output is streamed from the governed backend `/export.csv` endpoint. The exact credential profile must allow
export, and the backend CSV row cap applies. Unless `--quiet` is set, the CLI prints the completed row count and
reported cap before download. Table and JSON output continue to use paginated result retrieval.

Use a credential profile override:

```bash
dwarvenpick query \
  --connection mariadb-dev-viper2 \
  --credential-profile read-only \
  --sql 'SELECT COUNT(*) FROM warehouse.customers;'
```

Use a governed write-capable profile:

```bash
dwarvenpick query \
  --connection mariadb-dev-viper2 \
  --credential-profile read-write \
  --justification 'TOPS-123 maintenance window' \
  --sql 'UPDATE warehouse.job_control SET enabled = 0 WHERE job_id = 42;'
```

Run a multi-statement script:

```bash
dwarvenpick query \
  --connection postgresql-core \
  --script \
  --transaction TRANSACTION \
  --file ./maintenance.sql
```

## Operational notes

- Progress messages are written to stderr.
- Query output is written to stdout unless `--output` is set.
- `--page-size` controls results pagination and is capped at `1000`.
- `--timeout` and `--poll-interval` accept durations like `500ms`, `5s`, or `2m`.
- On timeout or `Ctrl-C`, the CLI requests backend cancellation before returning a non-zero exit.
- Failed or canceled queries return a non-zero exit code.

## Package README

See `cli/README.md` for the full command reference and local development commands.
