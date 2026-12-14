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
| `list_connections` | Lists a page of available connections and authorized credential profiles, with permissions, limits and justification rules. |
| `inspect_schema` | Lists schemas, tables or columns visible to an explicit credential profile. A separate search scope finds matching objects. |
| `run_read_only_query` | Submits one statement with an explicit read-only profile and returns the execution ID and status. |
| `run_query` | Submits one statement with an explicit authorized profile, including writes when permitted. Returns the execution ID and status. |
| `get_query_status` | Checks the execution's current state. |
| `wait_query` | Waits for execution to finish or the wait to expire. |
| `cancel_query` | Requests cancellation from the backend. |
| `get_query_results` | Reads a JSON page of a successful execution using the execution ID and optional page token. |
| `export_query_results` | Exports the query's stored results to a new local CSV file using the backend's export endpoint. |

The profile-aware MCP tools require Dwarvenpick v0.53.0 or later. Choose a connection and profile from
`list_connections`. Return its `nextCursor` as `cursor` for the next page, or set `connection` to list one
connection's profiles. A connection with multiple authorized profiles can span multiple pages. Pass the selected profile as `credentialProfile`
to inspect schemas or run SQL. Use
`run_read_only_query` for a read-only profile and `run_query` for a write-capable profile. Dwarvenpick applies
the same profile limits, authorization and audit rules as the CLI. When required, pass a change ticket or
reason in `justification`. `DWARVENPICK_JUSTIFICATION` supplies the default.

Both submission tools return as soon as Dwarvenpick accepts the query. Supply a UUID as `requestId` if you
need to recover a submission after losing the response or restarting the MCP process. The tool generates
one if omitted. To recover the same execution, call the same tool with the original request ID and
arguments. Dwarvenpick deduplicates matching submissions for the signed-in account and rejects reuse of
that ID with different arguments. Check Query History before starting another write if its outcome is uncertain.

Use `get_query_status` for an immediate check or `wait_query` to wait for a terminal status. The default wait
is 10 seconds, configurable up to 20 seconds with `timeoutMs`. If the wait expires or the client stops waiting,
the query continues under its profile limits. Use the same execution ID to wait again. Only `cancel_query`
requests backend cancellation.

Once the query succeeds, use `get_query_results` with its `executionId` and pass each returned
`nextPageToken` back as `pageToken` until the token is null. Pages default to 25 rows and accept up to 1,000.
`rowLimitReached` indicates whether a server limit truncated the results. Status, wait, cancel, results and export use
recent execution IDs tracked in the current MCP session. If a page exceeds the response size limit,
request a smaller page.

CSV exports use the same backend export permissions, row limit and audit trail as the CLI. The tool returns the
absolute local path and URI of the finished file, plus `rowLimitReached` to flag a capped result. Set
`DWARVENPICK_MCP_EXPORT_DIR` in the launch environment to choose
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

If a server row, buffer-size, or cell-size limit truncates the results, `query` and `run` withhold the output and
exit with code `3` by default. The query succeeded. Configure automation to treat code `3` as terminal and skip
resubmission. Check Query History before retrying a write. Pass `--allow-partial` to output the available results in
any format. The CLI warns on stderr even with `--quiet`.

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
