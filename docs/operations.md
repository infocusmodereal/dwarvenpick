---
title: Operations
nav_order: 50
has_children: true
---

# Operations

Operator documentation for deploying and running `dwarvenpick`.


## Explorer metadata loads

The workspace requests `/api/datasources/{id}/schema-browser?stream=true`.
The response is JSON preceded by whitespace heartbeats, flushed every second.
On a detected HTTP disconnect, the server cancels the metadata task and evicts
its borrowed JDBC connection. This closes Trino's internal metadata statements
and cancels their coordinator queries. Keep proxy response buffering disabled
for this route; the response includes `X-Accel-Buffering: no` and `Cache-Control: no-store`.

`DWARVENPICK_SCHEMA_MAX_LOAD_SECONDS` (default `120`) bounds the streamed load,
including its queue wait, even if an intermediary delays disconnect detection.
Each backend admits at most four running metadata workers and sixteen queued
loads. A timeout, saturation, or load failure is returned as an `error` JSON
object because streaming has already committed the HTTP status. The workspace
displays that error. Authorization is checked before streaming begins.

Workbench uses `schemasOnly=true` for the initial schema list, `schema` to
load one tree branch, and `schema` plus `table` when opening a table's columns.
Search uses its own request and returns matching objects. The defaults of
`DWARVENPICK_SCHEMA_MAX_SEARCH_TABLES=250` and
`DWARVENPICK_SCHEMA_MAX_SEARCH_MATCHES=250` cap column probes and returned
objects. The Explorer flags a partial search when it reaches either budget.
Clients that omit the scopes receive the existing catalog response.

The existing non-streaming JSON endpoint remains available for older clients;
it does not have disconnect-driven cancellation. This behavior applies to
Explorer loads, not independently submitted SQL executions.

## Query submission receipts

V8 adds `query_execution_receipts` and a write marker on runtime executions.
Receipts for accepted keyed submissions retain the original ID and a request
fingerprint independently of query results and history. The receipt table is
append-only. Include it in metadata backups to preserve replay protection.
Keys whose executions expired before V8 cannot be recovered.

The database marker records that a write may have reached JDBC. A failure
or lost worker after that point leaves the outcome uncertain until an operator
verifies it on the target database.

## Query history and result sessions

Flyway V9 builds the idle-result lookup index on `query_runtime_executions`
during startup. On PostgreSQL, this standard index build blocks writes to the
table until the migration commits. Allow for contention on query admission,
heartbeats, and completion during a rolling upgrade. For a large runtime table,
schedule startup during a low-traffic window. [PostgreSQL index builds](https://www.postgresql.org/docs/16/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY)

After all replicas are upgraded, an execution's terminal status, history entry,
and `query.execute` audit event commit together in the metadata database.
Admission and scheduled cleanup both recover stale executions. A metadata write
failure can delay completion while the worker retries recording the outcome.
Recovery never reruns submitted SQL. If a lost worker may have started a write,
check the target database before submitting it again.

Each replica can expire idle result pages from the shared database, including
after a restart. Page fetches and CSV export heartbeats extend the idle window.
Query History keeps the outcome, completion time, and final row and column
counts after result pages expire. Runtime retention still removes terminal
executions with no recent result access. If result pages become unavailable
during CSV streaming, the export fails explicitly.

The upgrade leaves existing history records as stored. While the corresponding
runtime records are still retained, use this metadata query to find history
entries left active by an older backend. For write outcomes, verify against the
target database and any retained audit events.

```sql
SELECT r.execution_id, r.status AS runtime_status, h.status AS history_status,
       r.completed_at, r.write_started
FROM query_runtime_executions AS r
JOIN query_history AS h ON h.execution_id = r.execution_id
WHERE r.status IN ('SUCCEEDED', 'FAILED', 'CANCELED')
  AND h.status IN ('QUEUED', 'RUNNING')
ORDER BY r.completed_at DESC
LIMIT 100;
```

## Identity and revision integrity upgrade

Apply V6 and V7 with application writers stopped, then deploy backend and frontend
together. V6 removes the redundant `rbac_group_members` table. The authorization
source, `app_user_groups`, is retained without unioning old administrative memberships,
which could otherwise restore revoked access. Keep a database backup before upgrading.

Preflight existing databases for orphaned user roles/memberships, credential profiles,
group access mappings and script versions, plus duplicate `(resource_id, revision)`
pairs. The new constraints intentionally reject inconsistent data; reconcile such
records before retrying the migration. Historical query and audit references are
retained independently of live accounts and connections. Restoring a backup is the
rollback path; the old backend must not run against the new membership schema.

V6 invalidates persisted sessions; everyone must sign in again. Before reopening
traffic on external-only deployments, bootstrap a verified administrator identity
using the offline database procedure in [Authentication](authentication.md#external-only-upgrade-bootstrap).
This does not require enabling local login or seeded credentials. Other external
users also need verified identity links.
Legacy account IDs are assigned once as `legacy:<username>`, while new accounts use
UUIDs. Both remain stable for the lifetime of the account.

Script update, content-save and restore endpoints now require `expectedRevision`.
Missing revisions return 428; stale revisions return 409 without changing the script
or adding a version. Reload and reconcile edits before retrying. Writes and their
versions commit together, with database row locking and unique revision numbers.
Old saved browser tabs without a revision must reopen the script before saving.
