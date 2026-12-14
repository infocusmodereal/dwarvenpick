package com.dwarvenpick.app.query

import com.dwarvenpick.app.auth.AuthAuditEvent
import com.dwarvenpick.app.auth.AuthAuditLogger
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import java.time.Instant

data class QueryCompletionResult(
    val execution: PersistedQueryRuntimeMetadataRecord,
    val transitioned: Boolean,
)

internal class QueryCompletionPersistenceException(
    val executionId: String,
    val exceptionType: String,
) : RuntimeException("Query completion persistence failed for executionId=$executionId exceptionType=$exceptionType")

internal inline fun <T> withSafeCompletionFailure(
    executionId: String,
    persist: () -> T,
): T =
    try {
        persist()
    } catch (exception: QueryResultIntegrityException) {
        throw exception
    } catch (exception: QueryRuntimeWriteRejectedException) {
        throw exception
    } catch (exception: Exception) {
        // Database errors can embed query text, result values, or audit details.
        throw QueryCompletionPersistenceException(executionId, exception.javaClass.simpleName)
    }

@Service
class QueryExecutionStore(
    private val runtime: QueryRuntimeRepository,
    private val history: QueryHistoryRepository,
    private val audit: AuthAuditLogger,
) {
    @Transactional(propagation = Propagation.MANDATORY)
    fun admit(record: PersistedQueryRuntimeRecord) {
        runtime.insertInitial(record)
        saveHistory(record.executionId)
    }

    @Transactional(timeout = 10, rollbackFor = [Exception::class])
    fun start(update: QueryRuntimeExecutionUpdate) {
        runtime.startExecution(update)
        saveHistory(update.executionId)
    }

    @Transactional(timeout = 10, rollbackFor = [Exception::class])
    fun finish(
        update: QueryRuntimeExecutionUpdate,
        finalPage: QueryResultPageSnapshot? = null,
        reason: String? = null,
    ): QueryCompletionResult? {
        require(update.status.isTerminal)
        val current = runtime.lockMetadata(update.executionId) ?: return null
        if (current.ownerInstanceId != update.ownerInstanceId) {
            throw QueryRuntimeWriteRejectedException("Execution is owned by another backend.")
        }
        // Retries and late workers observe the persisted winner, including a stale-owner cancellation.
        if (current.status.isTerminal) return QueryCompletionResult(current, transitioned = false)

        // The worker checks cancellation before capturing its outcome. A later request
        // can race with the metadata write, including when that write is retried.
        val resolved =
            when {
                !current.writeStarted -> update
                update.status == QueryExecutionStatus.CANCELED ->
                    update.copy(message = "${update.message} $UNCERTAIN_WRITE_OUTCOME_MESSAGE")
                update.status == QueryExecutionStatus.FAILED ->
                    update.copy(
                        errorSummary = listOfNotNull(update.errorSummary, UNCERTAIN_WRITE_OUTCOME_MESSAGE).joinToString(" "),
                    )
                else -> update
            }
        if (resolved.status == QueryExecutionStatus.SUCCEEDED && current.status != QueryExecutionStatus.RUNNING) {
            throw QueryRuntimeWriteRejectedException("Execution '${update.executionId}' is no longer running on this backend.")
        }
        return QueryCompletionResult(finishLocked(resolved, finalPage, reason), transitioned = true)
    }

    @Transactional(timeout = 10, rollbackFor = [Exception::class])
    fun recoverStaleExecutions(
        cutoff: Instant,
        maxRows: Int = STALE_BATCH_SIZE,
    ): Int {
        val stale = runtime.lockStaleActiveExecutions(cutoff, maxRows)
        val completedAt = Instant.now()
        stale.forEach { record ->
            val update =
                QueryRuntimeExecutionUpdate(
                    executionId = record.executionId,
                    ownerInstanceId = record.ownerInstanceId,
                    status = QueryExecutionStatus.CANCELED,
                    message = if (record.writeStarted) UNCERTAIN_WRITE_OUTCOME_MESSAGE else LOST_QUERY_OUTCOME_MESSAGE,
                    errorSummary = null,
                    startedAt = record.startedAt,
                    completedAt = completedAt,
                    rowCount = 0,
                    columnCount = 0,
                    columns = emptyList(),
                    rowLimitReached = record.rowLimitReached,
                    scriptStatements = record.scriptStatements,
                    lastAccessedAt = record.lastAccessedAt,
                    cancelRequested = true,
                    heartbeatAt = record.heartbeatAt,
                )
            withSafeCompletionFailure(record.executionId) {
                finishLocked(update, finalPage = null, reason = "stale_owner")
            }
        }
        return stale.size
    }

    private fun finishLocked(
        update: QueryRuntimeExecutionUpdate,
        finalPage: QueryResultPageSnapshot?,
        reason: String?,
    ): PersistedQueryRuntimeMetadataRecord {
        runtime.finishLockedExecution(update, finalPage)
        val record = saveHistory(update.executionId)
        val details =
            buildMap {
                put("executionId", record.executionId)
                put("datasourceId", record.datasourceId)
                put("credentialProfile", record.credentialProfile)
                record.justification?.let { put("justification", it) }
                reason?.let { put("reason", it) }
                if (record.status == QueryExecutionStatus.SUCCEEDED) {
                    put("rows", record.rowCount)
                    put("rowLimitReached", record.rowLimitReached)
                }
            }
        audit.log(AuthAuditEvent("query.execute", record.actor, record.status.name.lowercase(), record.ipAddress, details))
        return record
    }

    private fun saveHistory(executionId: String): PersistedQueryRuntimeMetadataRecord {
        val record = checkNotNull(runtime.findMetadata(executionId))
        history.save(
            QueryHistoryRecord(
                executionId = record.executionId,
                actor = record.actor,
                datasourceId = record.datasourceId,
                credentialProfile = record.credentialProfile,
                defaultSchema = record.defaultSchema,
                justification = record.justification,
                queryHash = record.queryHash,
                queryText = record.sql,
                queryTextRedacted = record.sqlRedacted,
                status = record.status,
                message = record.message,
                errorSummary = record.errorSummary,
                rowCount = record.rowCount,
                columnCount = record.columnCount,
                rowLimitReached = record.rowLimitReached,
                maxRowsPerQuery = record.maxRowsPerQuery,
                maxRuntimeSeconds = record.maxRuntimeSeconds,
                submittedAt = record.submittedAt,
                startedAt = record.startedAt,
                completedAt = record.completedAt,
            ),
        )
        return record
    }

    private companion object {
        const val STALE_BATCH_SIZE = 50
    }
}
