CREATE INDEX IF NOT EXISTS query_runtime_executions_idle_results_idx
  ON query_runtime_executions (status, results_expired, last_accessed_at);
