---
title: Monitoring and alerts
parent: Operations
nav_order: 30
---

# Monitoring and alerts

## Metrics endpoint

- Prometheus metrics: `GET /actuator/prometheus`
- Health probes:
  - `GET /actuator/health/liveness`
  - `GET /actuator/health/readiness`

## Configuration

- `DWARVENPICK_METRICS_PROMETHEUS_ENABLED` (default: `true`) enables the Prometheus endpoint.
- Helm chart value: `metrics.prometheus.enabled`

## Kubernetes scraping

The Helm chart exposes the backend on `.Values.service.port` (default `8080`). Configure your Prometheus instance to scrape:

- `http://<service-name>:8080/actuator/prometheus`

If you use Prometheus Operator, create a `ServiceMonitor` that targets the backend `Service` and port.

## Key metrics

- Build and scrape identity:
  - `dwarvenpick_build_info{service=...,version=...,source_ref=...,source_sha=...,image_tag=...,build_tag=...}`
  - The constant value is `1`; use the Prometheus sample timestamp for freshness checks.
- Query lifecycle:
  - `dwarvenpick_query_active{status="queued|running"}`
  - `dwarvenpick_query_active_owned{scope="local"}`
  - `dwarvenpick_query_active_heartbeat_oldest_age_seconds`
  - `dwarvenpick_query_active_heartbeat_stale`
  - `dwarvenpick_query_remote_control_pending{action="cancel|kill"}`
  - `dwarvenpick_query_remote_control_oldest_age_seconds{action="cancel|kill"}`
  - `dwarvenpick_query_remote_control_requests_total{action="cancel|kill"}`
  - `dwarvenpick_query_remote_control_latency_seconds{action="cancel|kill"}`
  - `dwarvenpick_query_execution_total{outcome=...,failure_kind="none|query_error|operational"}`
    - Each replica registers four counters per configured datasource at startup. Success and cancellation use `none`. Failures use `operational` or `query_error`.
    - Replicas check for new datasource IDs every minute. Refreshes preserve counts. Removed IDs stay registered until restart.
    - Prometheus needs a baseline scrape before the first execution for `rate` and `increase` to include it. After startup, restart or changes to connections, use execution history to check events before that scrape. A first positive sample alone cannot establish when those events occurred.
  - `dwarvenpick_query_duration_seconds{outcome=...}`
  - `dwarvenpick_query_cancel_total`
  - `dwarvenpick_query_timeout_total`
  - `dwarvenpick_query_admission_denials_total{scope="actor|datasource|global",datasourceId=...}`
  - `dwarvenpick_query_admission_failures_total{reason="lock_contention",datasourceId=...}`
  - `dwarvenpick_query_buffered_bytes`
  - `dwarvenpick_query_buffered_budget_bytes`
- Exports:
  - `dwarvenpick_query_export_attempts_total{outcome=...}`
- Auth:
  - `dwarvenpick_auth_login_attempts_total{provider=...,outcome=...}`
- Audit persistence:
  - `dwarvenpick_audit_append_total{outcome="success|failure"}`
- Retention cleanup:
  - `dwarvenpick_retention_cleanup_total{scope="query|resource",outcome="success|failure"}`
  - `dwarvenpick_retention_cleanup_last_success_epoch_seconds{scope="query|resource"}`
  - `dwarvenpick_retention_cleanup_last_failure_epoch_seconds{scope="query|resource"}`
  - `dwarvenpick_retention_rows_total{scope=...,store=...,action="pruned|redacted"}`
- Pools:
  - `dwarvenpick_pool_active`
  - `dwarvenpick_pool_idle`
  - `dwarvenpick_pool_total`

Keep `/actuator/prometheus` enabled for internal Prometheus scraping. Public exposure must be restricted at the ingress or network boundary; disabling the endpoint also removes `dwarvenpick_build_info` and all operational metrics.

## Recommended alerts

1. High query failure rate:
   - Trigger: `sum(rate(dwarvenpick_query_execution_total{outcome="failed",failure_kind!="query_error"}[5m])) / clamp_min(sum(rate(dwarvenpick_query_execution_total{failure_kind!="query_error"}[5m])), 0.001) > 0.2`
2. Query timeout burst:
   - Trigger: `increase(dwarvenpick_query_timeout_total[5m]) > 10`
3. High queue pressure:
   - Trigger: `dwarvenpick_query_active{status="queued"} > 20` for 10m
4. Pool saturation:
   - Trigger: `dwarvenpick_pool_active / dwarvenpick_pool_total > 0.9` for 5m
5. Login failure surge:
   - Trigger: `increase(dwarvenpick_auth_login_attempts_total{outcome="failed"}[5m]) > 25`
6. Audit persistence failure:
   - Trigger: `increase(dwarvenpick_audit_append_total{outcome="failure"}[5m]) > 0`
7. Retention cleanup failure:
   - Trigger: `increase(dwarvenpick_retention_cleanup_total{outcome="failure"}[1h]) > 0`
8. Stale retention cleanup:
   - Trigger: `time() - max by (namespace, scope) (dwarvenpick_retention_cleanup_last_success_epoch_seconds) > 7200`
9. Active execution heartbeat lag:
   - Trigger: `max by (namespace) (max_over_time(dwarvenpick_query_active_heartbeat_oldest_age_seconds[5m])) > 90`
10. Pending remote query control:
   - Trigger: `max by (namespace, action) (dwarvenpick_query_remote_control_oldest_age_seconds) > 10` for 30s
11. Slow remote query control observation:
   - Trigger: p95 of `dwarvenpick_query_remote_control_latency_seconds` above 5s with at least 3 observations in 15m
12. Shared admission pressure:
   - Trigger: `increase(dwarvenpick_query_admission_denials_total{scope=~"datasource|global"}[10m]) > 20`
13. Admission coordination failure:
   - Trigger: `increase(dwarvenpick_query_admission_failures_total{reason="lock_contention"}[5m]) > 0`

Retention cleanup last-success timestamps update after every complete successful run, including runs that affect zero rows. Each backend replica runs cleanup against the shared metadata database; stale checks therefore use the newest successful timestamp for each namespace and scope. Row counters keep the bounded `scope`, `store`, and `action` dimensions and never include actor, datasource, or execution identifiers.

Query lifecycle gauges are read from the shared metadata database by every backend replica. Deduplicate
`dwarvenpick_query_active`, heartbeat, stale, and pending gauges with `max by (namespace, ...)`.
`dwarvenpick_query_active_owned{scope="local"}` is the exception: it is per-pod ownership and must be
summed by namespace. Remote-control `action` is the requested operator intent. Both cancel and kill retain
the existing cooperative statement-cancel and connection-close behavior rather than claiming an
engine-native backend termination.

`dwarvenpick_query_remote_control_latency_seconds` measures shared-database request time to the owning
backend's first observation using database timestamps. The pending-age gauge is the primary liveness
signal because requests whose owner disappears can be recovered by the stale-execution reaper without a
latency observation. The heartbeat alert uses `max_over_time` so the 120-second reaper cannot erase an
observed warning breach before Prometheus evaluates it.

### Query failure categories

Completed executions retain their existing outcome and history. The execution
counter adds the bounded `failure_kind` label: `none` for success/cancellation,
`query_error` for confirmed user SQL syntax, type and analysis errors,
and `operational` for all other failures. No SQL, error text, users or paths
become metric labels.

Classification applies only at the user JDBC statement execution boundary.
Connection setup and application storage failures remain operational. The
classifier uses a small allowlist of precise SQL states, MySQL/MariaDB syntax
codes and StarRocks diagnostics. For StarRocks analysis errors involving invalid
GROUP BY or ORDER BY positions, prohibited WHERE expressions, ORDER BY subqueries
or invalid DISTINCT combinations, both the full diagnostic and JDBC 42000/1064
must match. Unresolved columns can share this code and remain operational.
Chained, unknown and ambiguous storage failures remain operational.
Scripts continuing after errors are query errors only when every failed statement
is classified that way. Potentially executed writes and failures during rollback/connection reset remain operational.

Alert on `failure_kind!="query_error"`, not on equality to `operational`, so old
replicas without the label and future classifications remain covered. Exclude
query errors from the denominator and minimum-volume check too, to avoid masking
operational failures with invalid SQL volume. Retain a minimum eligible volume
and sustained threshold appropriate to the deployment. Existing unfiltered
queries still count every execution. Counter estimates are not audit counts,
particularly when label combinations first appear between scrapes.

### Investigating simultaneous query failures

Group terminal `query_execution` logs by time, replica, connection and
`submissionMode`. Count distinct execution IDs. One submission targets one
connection, even for a multi-statement script. A single external job can submit
multiple requests. The mode identifies the API path (`STANDARD`,
`READ_ONLY_STATEMENT` or `SINGLE_STATEMENT`), not the caller or job.

Failed executions include the same `failureKind` used for metrics and a
`failureSignal` for investigation. Neither field contains driver text or SQL.

| Signal | Interpretation |
| --- | --- |
| `connection_open` | Opening a connection failed. Check configuration, pool capacity and connectivity. |
| `jdbc_connection` | A direct JDBC exception reported SQLState class 08 outside connection acquisition. |
| `query_input` | The classifier recognized an input error. A possible write can still make the outcome operational. |
| `cleanup` | Connection cleanup failed alongside an execution error. |
| `network_blocked`, `network_unresolved`, `runtime_limit`, `queue_error` | The corresponding guard, runtime limit or queue operation failed. |
| `execution_error`, `unknown` | No narrower signal is available. This can include mixed script failures. |

Compare the same interval with scheduled job results, engine errors and
availability before attributing a shared cause. A nearby successful check
does not rule out a transient failure.
