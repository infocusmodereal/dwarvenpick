package com.dwarvenpick.app.query

import com.dwarvenpick.app.datasource.DatasourceRegistryRepository
import io.micrometer.core.instrument.Counter
import io.micrometer.core.instrument.MeterRegistry
import org.slf4j.LoggerFactory
import org.springframework.boot.context.event.ApplicationReadyEvent
import org.springframework.context.event.EventListener
import org.springframework.dao.DataAccessException
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

internal fun MeterRegistry.queryExecutionCounter(
    datasourceId: String,
    outcome: String,
    failureKind: String,
): Counter =
    counter(
        "dwarvenpick.query.execution.total",
        "failure_kind",
        failureKind,
        "outcome",
        outcome,
        "datasourceId",
        datasourceId,
    )

@Component
internal class QueryExecutionCounters(
    private val connections: DatasourceRegistryRepository,
    private val registry: MeterRegistry,
) {
    private val logger = LoggerFactory.getLogger(javaClass)

    // Run after connection bootstrap and pick up connections added on other replicas.
    // Micrometer returns the existing counter on refresh, preserving concurrent increments.
    @EventListener(ApplicationReadyEvent::class)
    @Scheduled(initialDelay = 60_000, fixedDelay = 60_000)
    fun registerBaselines() {
        val ids =
            try {
                connections.listIds()
            } catch (exception: DataAccessException) {
                logger.warn("Could not refresh query counter baselines ({})", exception.javaClass.simpleName)
                return
            }
        ids.forEach { id ->
            registry.queryExecutionCounter(id, "succeeded", "none")
            registry.queryExecutionCounter(id, "canceled", "none")
            registry.queryExecutionCounter(id, "failed", "operational")
            registry.queryExecutionCounter(id, "failed", "query_error")
        }
    }
}
