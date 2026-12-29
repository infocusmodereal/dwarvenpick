package com.dwarvenpick.app.query

import com.dwarvenpick.app.datasource.DatasourceRegistryRepository
import io.micrometer.prometheusmetrics.PrometheusConfig
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.springframework.dao.DataAccessResourceFailureException

class QueryExecutionCountersTests {
    @Test
    fun `refresh recovers after a lookup failure and preserves increments while adding new connections`() {
        val connections = mock(DatasourceRegistryRepository::class.java)
        `when`(connections.listIds())
            .thenReturn(listOf("one"))
            .thenThrow(DataAccessResourceFailureException("unavailable"))
            .thenReturn(listOf("one", "two"))

        val registry = PrometheusMeterRegistry(PrometheusConfig.DEFAULT)
        try {
            val counters = QueryExecutionCounters(connections, registry)
            counters.registerBaselines()
            val samples =
                registry
                    .scrape()
                    .lineSequence()
                    .filter { it.startsWith("dwarvenpick_query_execution_total{") }
                    .toList()
            assertThat(samples).hasSize(4).allMatch { it.endsWith(" 0.0") }

            val operational = registry.queryExecutionCounter("one", "failed", "operational")
            operational.increment()
            counters.registerBaselines()
            counters.registerBaselines()

            val updated =
                registry
                    .scrape()
                    .lineSequence()
                    .single { it.contains("failure_kind=\"operational\"") && it.contains("datasourceId=\"one\"") }
            assertThat(updated).endsWith(" 1.0")
            val added = registry.find("dwarvenpick.query.execution.total").tag("datasourceId", "two").counters()
            assertThat(added).hasSize(4).allMatch { it.count() == 0.0 }
        } finally {
            registry.close()
        }
    }
}
