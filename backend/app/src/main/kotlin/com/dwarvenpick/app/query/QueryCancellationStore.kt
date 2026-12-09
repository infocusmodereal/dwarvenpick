package com.dwarvenpick.app.query

import com.dwarvenpick.app.auth.AuthAuditEvent
import com.dwarvenpick.app.auth.AuthAuditLogger
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
class QueryCancellationStore(
    private val runtime: QueryRuntimeRepository,
    private val history: QueryHistoryRepository,
    private val audit: AuthAuditLogger,
) {
    @Transactional(timeout = 10, rollbackFor = [Exception::class])
    fun finish(
        update: QueryRuntimeExecutionUpdate,
        historyRecord: QueryHistoryRecord,
        event: AuthAuditEvent,
    ): QueryHistoryRecord {
        val completion =
            if (runtime.finalizeWithoutResults(update)) {
                historyRecord
            } else {
                history
                    .findByExecutionId(update.executionId)
                    ?.takeIf { it.status == QueryExecutionStatus.CANCELED }
                    ?.let { return it }
                // A stale-owner sweep may have terminalized the runtime row before this transaction.
                val persisted = checkNotNull(runtime.findMetadata(update.executionId))
                historyRecord.copy(message = persisted.message, completedAt = persisted.completedAt)
            }
        history.save(completion)
        audit.log(event)
        return completion
    }
}
