package com.dwarvenpick.app.query

import jakarta.validation.constraints.Max
import jakarta.validation.constraints.Min
import jakarta.validation.constraints.NotBlank

enum class QueryExecutionStatus {
    QUEUED,
    RUNNING,
    SUCCEEDED,
    FAILED,
    CANCELED,
    ;

    val isTerminal: Boolean
        get() = this == SUCCEEDED || this == FAILED || this == CANCELED
}

enum class QuerySubmissionMode {
    STANDARD,
    SINGLE_STATEMENT,
    READ_ONLY_STATEMENT,
}

enum class ScriptTransactionMode {
    AUTOCOMMIT,
    TRANSACTION,
}

data class QueryExecutionRequest(
    @field:NotBlank(message = "datasourceId is required.")
    val datasourceId: String = "",
    @field:NotBlank(message = "sql is required.")
    val sql: String = "",
    /**
     * Optional credential profile override.
     *
     * When omitted, the backend resolves the effective credential profile via RBAC rules (or SYSTEM_ADMIN defaults).
     */
    val credentialProfile: String? = null,
    /**
     * Optional operator justification for governed non-read-only execution paths.
     *
     * The backend decides when this is required after RBAC resolves the effective credential profile.
     */
    val justification: String? = null,
    /**
     * Optional default schema/database to apply for unqualified object names during this execution.
     */
    val defaultSchema: String? = null,
    /**
     * When true, the backend will split SQL into statements and execute them sequentially.
     *
     * Notes:
     * - The backend may still execute in script mode automatically when multiple statements are detected.
     * - Read-only RBAC enforcement applies to *every* statement when running in script mode.
     */
    val scriptMode: Boolean = false,
    /**
     * Script execution behavior: when false, the backend attempts to continue after statement errors.
     * The overall execution is still marked failed when any statement fails.
     */
    val stopOnError: Boolean = true,
    /**
     * Script execution behavior: AUTOCOMMIT executes each statement independently; TRANSACTION runs all statements
     * in one transaction where supported.
     */
    val transactionMode: ScriptTransactionMode = ScriptTransactionMode.AUTOCOMMIT,
)

data class QueryExecutionResponse(
    val executionId: String,
    val datasourceId: String,
    val status: String,
    val message: String,
    val queryHash: String,
    val writeOutcomeUncertain: Boolean = false,
)

data class QueryCancelResponse(
    val executionId: String,
    val status: String,
    val message: String,
    val canceledAt: String,
)

data class QueryKillResponse(
    val executionId: String,
    val status: String,
    val message: String,
    val killedAt: String,
)

data class QueryExecutionStatusResponse(
    val executionId: String,
    val datasourceId: String,
    val status: String,
    val message: String,
    val submittedAt: String,
    val startedAt: String?,
    val completedAt: String?,
    val queryHash: String,
    val errorSummary: String?,
    val rowCount: Int,
    val columnCount: Int,
    val rowLimitReached: Boolean,
    val maxRowsPerQuery: Int,
    val maxExportRows: Int? = null,
    val maxRuntimeSeconds: Int,
    val credentialProfile: String,
    val justification: String? = null,
    val scriptSummary: QueryScriptSummary? = null,
    val writeOutcomeUncertain: Boolean = false,
)

data class ActiveQueryExecutionResponse(
    val executionId: String,
    val actor: String,
    val datasourceId: String,
    val credentialProfile: String,
    val justification: String? = null,
    val status: String,
    val message: String,
    val queryHash: String,
    val sqlPreview: String,
    val submittedAt: String,
    val startedAt: String?,
    val durationMs: Long?,
    val cancelRequested: Boolean,
)

data class QueryResultsRequest(
    val pageToken: String? = null,
    @field:Min(1, message = "pageSize must be between 1 and 1000.")
    @field:Max(1000, message = "pageSize must be between 1 and 1000.")
    val pageSize: Int? = null,
)

data class QueryResultColumn(
    val name: String,
    val jdbcType: String,
    val updateCount: Boolean = false,
)

data class QueryResultsResponse(
    val executionId: String,
    val status: String,
    val columns: List<QueryResultColumn>,
    val rows: List<List<String?>>,
    val pageSize: Int,
    val nextPageToken: String?,
    val rowLimitReached: Boolean,
)

data class QueryStatusEventResponse(
    val eventId: String,
    val executionId: String,
    val datasourceId: String,
    val status: String,
    val message: String,
    val occurredAt: String,
)

data class QueryCsvExportPayload(
    val executionId: String,
    val datasourceId: String,
    val includeHeaders: Boolean,
    val rowCount: Int,
    val columns: List<QueryResultColumn>,
    val rows: Iterable<List<String?>>,
)

data class QueryHistoryEntryResponse(
    val executionId: String,
    val actor: String,
    val datasourceId: String,
    val status: String,
    val message: String,
    val queryHash: String,
    val queryText: String?,
    val queryTextRedacted: Boolean,
    val errorSummary: String?,
    val rowCount: Int,
    val columnCount: Int,
    val rowLimitReached: Boolean,
    val maxRowsPerQuery: Int,
    val maxRuntimeSeconds: Int,
    val credentialProfile: String,
    val defaultSchema: String? = null,
    val justification: String? = null,
    val submittedAt: String,
    val startedAt: String?,
    val completedAt: String?,
    val durationMs: Long?,
)

data class QueryScriptSummary(
    val statementCount: Int,
    val stopOnError: Boolean,
    val transactionMode: String,
    val statements: List<QueryScriptStatementSummary>,
)

data class QueryScriptStatementSummary(
    val index: Int,
    val status: String,
    val sqlPreview: String,
    val message: String,
)
