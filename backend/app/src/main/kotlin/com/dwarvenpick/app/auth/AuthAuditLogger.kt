package com.dwarvenpick.app.auth

import com.dwarvenpick.app.monitoring.MaintenanceMetrics
import com.dwarvenpick.app.monitoring.MaintenanceOutcome
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager
import java.time.Instant

data class AuthAuditEvent(
    val type: String,
    val actor: String?,
    val outcome: String,
    val ipAddress: String?,
    val details: Map<String, Any?>,
    val timestamp: Instant = Instant.now(),
)

interface AuthAuditLogger {
    fun log(event: AuthAuditEvent)
}

@Component
class AuthAuditEventStore(
    private val authAuditEventRepository: AuthAuditEventRepository,
    private val maintenanceMetrics: MaintenanceMetrics,
) {
    fun append(event: AuthAuditEvent) {
        try {
            authAuditEventRepository.append(event)
            afterAuditTransaction(
                committed = { maintenanceMetrics.recordAuditAppend(MaintenanceOutcome.SUCCESS) },
                rolledBack = { maintenanceMetrics.recordAuditAppend(MaintenanceOutcome.FAILURE) },
            )
        } catch (exception: RuntimeException) {
            maintenanceMetrics.recordAuditAppend(MaintenanceOutcome.FAILURE)
            throw exception
        }
    }

    fun snapshot(): List<AuthAuditEvent> = authAuditEventRepository.snapshot()

    fun listActors(): List<String> = authAuditEventRepository.listActors()

    fun query(
        type: String?,
        actor: String?,
        outcome: String?,
        from: Instant?,
        to: Instant?,
        limit: Int,
        actorExact: String? = null,
    ): List<AuthAuditEvent> = authAuditEventRepository.query(type, actor, outcome, from, to, limit, actorExact)

    fun pruneOlderThan(cutoff: Instant): Int = authAuditEventRepository.pruneOlderThan(cutoff)

    fun clear() = authAuditEventRepository.clear()
}

@Component
class Slf4jAuthAuditLogger(
    private val authAuditEventStore: AuthAuditEventStore,
) : AuthAuditLogger {
    private val logger = LoggerFactory.getLogger(Slf4jAuthAuditLogger::class.java)

    override fun log(event: AuthAuditEvent) {
        authAuditEventStore.append(event)
        afterAuditTransaction(committed = {
            logger.info(
                "auth_audit type={} actor={} outcome={} ip={} details={}",
                event.type,
                event.actor ?: "anonymous",
                event.outcome,
                event.ipAddress ?: "unknown",
                event.details,
            )
        })
    }
}

private fun afterAuditTransaction(
    committed: () -> Unit,
    rolledBack: () -> Unit = {},
) {
    if (!TransactionSynchronizationManager.isActualTransactionActive()) {
        committed()
        return
    }
    TransactionSynchronizationManager.registerSynchronization(
        object : TransactionSynchronization {
            override fun afterCompletion(status: Int) {
                if (status == TransactionSynchronization.STATUS_COMMITTED) {
                    committed()
                } else {
                    rolledBack()
                }
            }
        },
    )
}
