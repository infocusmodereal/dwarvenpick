---
title: Workbench
nav_order: 3
---

# Workbench

The Workbench is the main SQL editor and results viewer.

## Theme

- Use the user menu in the left rail to toggle between Light mode and Dark mode.
- The main navigation rail opens collapsed by default; use the rail toggle to expand it when you want labels.

## Editor

- Choose or search for a connection at the top of Explorer by name or engine. Hover over its icon to see the database engine. At the right of the SQL tabs, open **Schema** and type to filter. Use the arrow keys and Enter to set the default for the active tab, or choose **None** to clear it. Search includes objects inside the collapsed **System schemas** group. Open **Access & policy** at the foot of Explorer to select a profile from its searchable menu. Use arrow keys and Enter to select, or Escape to close. Auto (RBAC) shows the profile it will use. When that profile requires justification, enter a change ticket or reason below the selector. Expand **Permissions & limits** for policy details.
- Query History shows the submitting user in every row and includes it in search and CSV export. Long connection names and usernames are truncated with their full value available on hover. Select a query to inspect its execution details in the side panel.

- Create tabs for multiple queries.
- Run selection or run the full query.
- Use **Save to Scripts** to open the current editor contents as a draft in the Resource Manager with the active connection pre-selected.

### Autocomplete

The editor provides basic autocomplete:

- SQL keywords
- Schemas/tables/columns discovered by **Explorer** for the active connection
- StarRocks external catalog objects as fully qualified `catalog.database.table` references

Use `Ctrl+Space` / `Cmd+Space` to open suggestions.

### Validate

Use **Validate SQL** to check SQL syntax and planning without running the query. Validation is engine-aware and uses
`EXPLAIN` under the hood.

Notes:

- Validation may still require privileges to read metadata.
- Validation refuses `EXPLAIN ANALYZE` and `EXPLAIN` of write statements because those plan modes may execute work or
  validate a write path.
- Some engines can return line/column information; when available, the editor shows inline markers.

### Query plans

- **Explain** is available in the Query Plan tab and requests a plan where supported.
- There is no separate Analyze toolbar action. Engine `EXPLAIN ANALYZE` SQL is a deeper plan mode. Some engines may execute the query (for example PostgreSQL `EXPLAIN ANALYZE` and
  Trino `EXPLAIN ANALYZE`). Use it deliberately on large tables.

### Run Script (multi-statement)

Use **Run > Run script** for semicolon-delimited SQL scripts. The backend splits statements and executes them one-by-one.

Options:

- **Stop on error**: stop at the first failing statement (recommended for safe operations).
- **Transaction mode**:
    - `AUTOCOMMIT`: each statement commits independently.
    - `TRANSACTION`: attempt to run the whole script in one transaction and roll back on failure (where supported).

Read-only access rules apply to **every** statement in a script.

Workbench CSV export treats formula-like values as text by default for opening in
a spreadsheet. Clear **Treat formula-like values as text** when you need the raw
CSV for automation. History, Audit Events, and System Health downloads use spreadsheet mode.
The CSV API defaults to raw and accepts `spreadsheet=true` for the same text
escaping. Spreadsheet applications can change CSV interpretation when re-saving.

## Scripts

- The **Scripts** section is a server-backed Resource Manager for SQL files.
- Scripts and their version history are stored in the application database.
- Save scripts into **Private** or **Shared** spaces.
- Shared scripts require a group and can optionally allow group members to update content.
- Organize scripts with folder paths, tags, and a folder tree view.
- Associate a script with a fixed connection when you want it to open against a specific target.
- Open or run a saved script directly into the Workbench.
- Script-backed tabs autosave edits and show their save status in the editor toolbar. Closing a
  script tab waits for the server to save its latest edits. If the save fails or the script has
  a newer revision, the tab keeps your draft and offers **Retry save** or **Discard and close**.
  If a save reply is lost, retry checks the saved revision before sending another write.
- Edit mode includes version history so owners can review and restore previous saved revisions.

**Run** uses the saved SQL and the connection shown in the preview. Review the full SQL before running if the preview
is abbreviated or the saved revision changed. You can cancel the check while it is pending. It times out after
10 seconds. If an open editor tab differs, choose the saved revision in a separate local tab, use the editor version,
or cancel. The editor tab keeps its draft and original revision.

## Execution and results

Before the first execution, Results shows a single prompt. Result actions appear once an execution has started.

The toolbar below the SQL editor contains **Run**, **Format SQL**, **Validate SQL**, and **Options**.
**Run** and Ctrl/Cmd+Enter execute the selected SQL or the statement highlighted at the cursor.
The cursor stays with a statement just after its semicolon and through any
trailing whitespace or line comment on the same line. Leading whitespace on
the next line targets the next statement when one follows.

The **Run** dropdown also offers selection-only execution and **Run script**. Use
Shift+Ctrl/Cmd+Enter for the complete script. During execution, **Run** becomes
**Cancel**. **Options** includes transaction and stop-on-error settings and
**Save to Scripts**. The server enforces access policy row and runtime limits.

Results, Query Plan, and Stats share a compact execution summary. Query Plan
shows the engine's textual/tabular plan from its explicit Explain action; opening
the tab never submits SQL. Unsupported connectors show an empty state.
Stats displays reported counts, execution duration, limits, application queue time,
and timestamps. The execution API does not currently expose engine CPU, scan,
shuffle, or peak-memory metrics, so the UI does not synthesize those values.

Search and sorting operate **only on the loaded page** and never rerun SQL.
Show rows controls backend result pagination, independently of the query row
limit. Columns can be hidden/restored for the current result; the native table
does not support pinning, reordering, or manual widths. Density changes row
height/padding and is remembered locally. Expand hides the editor within the
Workbench; Restore or Escape brings it back without browser fullscreen.

Select cells by clicking or focusing and pressing Enter/Space; select rows using
the row checkboxes. The result action menu offers copying selected cells/rows or
all loaded rows, clearing sorting/search, resetting the table view, and clearing
results without changing SQL or history. The separate Export button offers
governed CSV export of all materialized result rows in original order and JSON
export of the loaded page. JSON requires the executed credential profile to permit export and the loaded page to fit within the reported export row cap. JSON uses a columns/rows envelope to
preserve duplicate column names and nulls. Local search, sorting, and hidden
columns do not change export contents.

Zero-row queries remain successful empty result sets. JDBC update counts are
marked explicitly in result metadata so DDL/DML displays affected rows without
an artificial table; an ordinary SELECT column named `affected_rows` remains a
table column. Older saved results without that marker retain their table view.

## Explorer

- The Explorer shows databases/schemas/tables/columns for the active connection.
- Switching connections or closing the workspace cancels the previous Explorer load. Late responses cannot replace the active connection's metadata.
- Trino Explorer metadata is scoped to the connection's configured catalog.
- StarRocks external catalog databases are shown as `catalog.database`, so inserting a table reference produces `catalog.database.table`.
- Use it to navigate metadata and help author queries.
- Drag the vertical handle between Explorer and the editor to resize Explorer horizontally. Double-click the handle to reset.
- Use **Search** to filter schemas/tables/columns (DataGrip-style).
- Use the **Inspect** icon on a table/view to open the Object Inspector:
    - DDL / `SHOW CREATE` (engine-specific)
    - Indexes, constraints, partitions (when available)
    - Size & basic statistics (when available)
    - If the selected credentials do not have the required privileges, the inspector shows an explicit message per section.

## Query History

- Filter by connection/status/time range and sort by newest/oldest.
- Query history, active query status, and buffered result pages are stored in the application database, so they survive
  backend restarts, redeployments, and routing to a different backend replica.
- When configured, governed write-capable requests store the submitted justification in status, history, and audit.
- Paginate through persisted history and export the current page as CSV.
- History retention is controlled by `dwarvenpick.query.history-retention-days`.
- Optional SQL text redaction is controlled by `dwarvenpick.query.query-text-redaction-days`.

- **Search history** matches partial usernames and other fields across retained entries you can
  view. Administrators can use **All users** to select an exact username from the retained
  history. Search respects query text redaction. Pages follow submission time and execution ID
  as new queries finish. The CSV action exports the current page.

## Audit Events (SYSTEM_ADMIN)

- Filter audit events by action/actor/outcome/time range and sort by newest/oldest.
- Paginate results and export the current page as CSV.
- Audit event retention is controlled by `dwarvenpick.query.audit-retention-days`.

## System Health (SYSTEM_ADMIN)

- Select a connection and a **sysadmin credential profile** to run engine-specific health checks.
- Only credential profiles marked as **sysadmin** are shown in the picker.
- If no connections have a sysadmin credential profile, the page shows an explicit message.
- If the selected credentials do not have the required privileges, the page shows an explicit message.

### Control Plane

The System Health page also includes a lightweight control plane for the selected connection:

- Real-time view (polling) of queued/running queries and connection pool saturation across backend replicas.
- Latency summary (windowed) and latest error samples.
- Admin actions: pause/resume the connection, cancel/kill queued/running queries (optionally filtered by actor),
  and export queued/running queries as CSV.
- Paused connection state is stored in the application database and survives backend restarts.

Long plans scroll within the available panel space, with plan pagination in a separate footer. The plan text can be focused for keyboard scrolling.

Plan requests keep their execution state and plan pagination separate from the query result. Requesting or refreshing a plan preserves the Results rows, current page, sorting, search, column visibility, and query metrics. Plan errors appear only in Query Plan. Running a new query clears the previous plan. Stats separates execution metrics from submitted/completed timestamps. The result toolbar uses Show columns and a density selector without a repeated visible label.

Explorer search uses an inline search icon and the placeholder "Search objects", while retaining its accessible name and clear action. The editor/results column fits the available viewport with both navigation panels open; a saved Explorer width is constrained to leave room for the editor. Active navigation uses theme gold in both Light and Dark.

Result export is available from the dedicated download-icon Export button, separate from the secondary actions menu. Menus distinguish headings, disabled actions and explanatory text; Run shortcuts use separate readable key labels. Results uses alternating row shading based on the logical row index so it remains stable while scrolling a virtualized page. Query Plan uses an operator-tree icon and Stats uses a chart icon.

Query Plan starts with a compact empty state and a single Explain action. Its tooltip describes the explicit execution and result preservation. Once a plan is available, the panel prioritizes the plan text with a compact Refresh plan control; errors and unsupported connectors retain concise states.

The editor shortcut help uses compact action/key rows for statement or selection, complete script, and cancellation. Autocomplete diagnostics remain collapsed and admin-only. Validate SQL retains the existing validation endpoint and inline errors; Explain is available only in Query Plan, and Analyze has been removed from the toolbar.

SQL validation feedback appears beside **Validate SQL**, separately from query results. Successful validation confirms the statement or selection; failures show the engine diagnostic and line/column when available. Dismiss with Escape, the close button, or a click outside. Editing SQL or changing tabs or execution context clears the feedback, and outdated responses are ignored.

Audit Events groups search, date range, action, actor, and outcome in one toolbar. **All actors** lists actors across retained audit events and filters by an exact name. **Search loaded events** matches partial actor names and detail values within the loaded batch of up to 200 events. Select a row to inspect its structured fields in the side panel. Use the **Timestamp** header to change the sort order. **Export CSV** downloads the current page.

Query History groups date, connection, status, search, and the admin-only user filter in one toolbar. Search excludes redacted SQL and stays active while paging or changing other filters. Select a query to see its SQL, profile, diagnostics and execution metadata next to the table. **Open in editor** loads the SQL without executing it. **Rerun** is available under the query actions for entries with visible SQL. **Export CSV** includes the matching rows on the current page.

System Health separates **Engine health**, **Query activity**, and **Connection pools**. Node details and recent errors expand on demand. Connection-wide pause/resume/cancel/kill controls are grouped under **Manage connection**; existing authorization and confirmation flows remain in place. Engine checks and query activity retain their separate update timestamps. Auto Refresh applies to query activity, while the header Refresh requests both engine health and query activity.

History uses cursor pagination for the server-filtered, authorized entries. Clients using the existing `GET /api/queries/history` array can opt into `includeTotal=true` to get the matching `X-Total-Count` response header. Audit pagination totals refer only to its loaded event batch. Both views use a compact shared pager and an outer search focus outline.

Connections uses a compact table with local search and engine filtering. Endpoint, database and profile counts are visible without opening the editor; credential values remain in the existing protected editor flow. Maintenance groups credential re-encryption separately from normal create/edit actions. System Health uses a bounded content width so metrics remain easy to scan on wide displays.


## Retrying a query submission

API clients can send an `Idempotency-Key` header with `POST /api/queries`. Generate a fresh key for each intended execution and reuse it when retrying the same request after a transport error. The server returns the original execution ID and state while its runtime record is retained. After that record expires, the same key returns HTTP 409 with the original execution ID. Changing the query, connection, profile, default schema, justification or execution options with the same key returns HTTP 409.

If the Workbench loses the submission response, it retries once with the same key when it can verify the signed-in account. **Retry original submission** repeats the original request, including the SQL and connection shown at submission. It can start that execution if the server never accepted it. If the server reports that its live status expired, use **Open Query History** to look up the original execution before closing the tab or running the SQL again.

For a query or plan with an execution ID, **Status unknown** means the Workbench cannot confirm the server's current state. The tab keeps tracking the original execution and still supports cancellation. Automatic retries are bounded. Use **Check status** to resume checking the same execution. If its live record is unavailable, open **Query History** and match the entry to the displayed execution ID. A results download error can be retried independently after the execution has succeeded.

An execution status with `writeOutcomeUncertain: true` means Dwarvenpick did not finish confirming a write that might have reached the database. Find the original execution in Query History and verify what committed on the target before starting another execution.

Check the execution state and reconcile any writes in the target database before retrying after runtime retention has elapsed. Status and error messages report when a write may already have committed.
