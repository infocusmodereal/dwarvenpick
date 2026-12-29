package com.dwarvenpick.app.query

import com.dwarvenpick.app.datasource.ConnectionSpec
import com.dwarvenpick.app.datasource.DatasourceEngine
import com.dwarvenpick.app.datasource.DatasourcePoolManager
import com.dwarvenpick.app.datasource.PoolSettings
import com.dwarvenpick.app.datasource.QueryConnectionHandle
import com.dwarvenpick.app.rbac.QueryAccessPolicy
import io.micrometer.core.instrument.MeterRegistry
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import org.mockito.Mockito.doThrow
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.system.CapturedOutput
import org.springframework.boot.test.system.OutputCaptureExtension
import org.springframework.test.context.bean.override.mockito.MockitoBean
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.SQLSyntaxErrorException
import java.sql.Statement

@SpringBootTest(properties = ["dwarvenpick.query.simulate-fixture-queries=false"])
class QueryFailureMetricsIntegrationTests {
    @Autowired private lateinit var manager: QueryExecutionManager

    @Autowired private lateinit var registry: MeterRegistry

    @MockitoBean private lateinit var pools: DatasourcePoolManager

    @Test
    fun `configured connection exposes zero counters before its first operational failure`() {
        val id = "starrocks-warehouse"
        val counters = registry.find("dwarvenpick.query.execution.total").tag("datasourceId", id).counters()
        assertThat(counters.map { it.id.getTag("outcome") to it.id.getTag("failure_kind") })
            .containsExactlyInAnyOrder(
                "succeeded" to "none",
                "canceled" to "none",
                "failed" to "operational",
                "failed" to "query_error",
            )
        assertThat(counters.all { it.count() == 0.0 }).isTrue()
        verifyFailure(id, "select 1", listOf(SQLException("connection lost", "08006")), "operational", engine = DatasourceEngine.STARROCKS)
    }

    @Test
    fun `StarRocks invalid position remains failed in history and counts as a query error`() {
        val message = "Getting analyzing error. Detail message: ORDER BY position 2 is not in select list."
        verifyFailure(
            "starrocks-position",
            "select 1 order by 2",
            listOf(SQLSyntaxErrorException(message, "42000", 1064)),
            "query_error",
            engine = DatasourceEngine.STARROCKS,
        )
    }

    @Test
    fun `syntax failures remain failed in history and use query error metric for single and continued scripts`() {
        verifyFailure("single-syntax", "select invalid", listOf(SQLException("syntax", "42601")), "query_error")
        verifyFailure(
            "script-syntax",
            "select invalid; select invalid_again",
            listOf(SQLException("syntax", "42601"), SQLException("syntax", "42601")),
            "query_error",
        )
        verifyFailure(
            "script-mixed",
            "select invalid; select unavailable",
            listOf(SQLException("syntax", "42601"), SQLException("connection lost", "08006")),
            "operational",
        )
    }

    @Test
    fun `syntax error followed by failed cursor rollback remains operational`() {
        verifyFailure(
            "cursor-rollback",
            "select invalid",
            listOf(SQLException("syntax", "42601")),
            "operational",
            cleanupFailure = "rollback",
        )
    }

    @Test
    @ExtendWith(OutputCaptureExtension::class)
    fun `syntax error followed by failed schema restore remains operational`(output: CapturedOutput) {
        verifyFailure("schema-restore", "select invalid", listOf(SQLException("syntax", "42601")), "operational", cleanupFailure = "schema")
        assertThat(terminalFailures(output, 1).single()).contains("failureKind=operational failureSignal=cleanup")
    }

    @Test
    @ExtendWith(OutputCaptureExtension::class)
    fun `terminal log distinguishes acquisition from connection loss and query input without driver text`(output: CapturedOutput) {
        val lost = SQLException("private-driver-detail", "08006")
        verifyFailure(
            "pool-error",
            "select 1",
            listOf(lost),
            "operational",
            opening = true,
            mode = QuerySubmissionMode.READ_ONLY_STATEMENT,
        )
        verifyFailure("jdbc-error", "select 1", listOf(lost), "operational")
        verifyFailure("input-error", "select invalid", listOf(SQLException("private-driver-detail", "42601")), "query_error")

        val lines = terminalFailures(output, 3)
        assertThat(lines).hasSize(3).noneMatch { it.contains("private-driver-detail") || it.contains("select invalid") }
        assertThat(lines.single { it.contains("datasourceId=pool-error ") })
            .contains("submissionMode=READ_ONLY_STATEMENT", "failureKind=operational failureSignal=connection_open")
        assertThat(lines.single { it.contains("datasourceId=jdbc-error ") })
            .contains("submissionMode=STANDARD", "failureKind=operational failureSignal=jdbc_connection")
        assertThat(lines.single { it.contains("datasourceId=input-error ") })
            .contains("failureKind=query_error failureSignal=query_input")
    }

    private fun terminalFailures(
        output: CapturedOutput,
        count: Int,
    ): List<String> {
        val deadline = System.nanoTime() + 5_000_000_000

        fun failures() =
            output.all
                .lineSequence()
                .filter { it.contains("query_execution failed ") }
                .toList()

        while (failures().size < count && System.nanoTime() < deadline) {
            Thread.sleep(20)
        }
        return failures()
    }

    private fun verifyFailure(
        id: String,
        sql: String,
        errors: List<SQLException>,
        kind: String,
        cleanupFailure: String? = null,
        engine: DatasourceEngine = if (cleanupFailure != null) DatasourceEngine.POSTGRESQL else DatasourceEngine.MYSQL,
        opening: Boolean = false,
        mode: QuerySubmissionMode = QuerySubmissionMode.STANDARD,
    ) {
        val connection = mock(Connection::class.java)
        val statement = mock(Statement::class.java)
        if (cleanupFailure != null) {
            `when`(statement.fetchSize).thenReturn(100)
            `when`(connection.autoCommit).thenReturn(false)
            if (cleanupFailure == "rollback") {
                doThrow(SQLException("connection lost", "08006")).`when`(connection).rollback()
            } else {
                `when`(connection.schema).thenReturn("public")
                doThrow(SQLException("connection lost", "08006")).`when`(connection).schema = "public"
            }
        }
        `when`(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY)).thenReturn(statement)
        sql.split(";").map(String::trim).forEachIndexed { index, text ->
            `when`(statement.execute(text)).thenThrow(errors[index])
        }
        val spec =
            ConnectionSpec(
                datasourceId = id,
                datasourceName = "Test",
                credentialProfile = "ro",
                engine = engine,
                driverId = "test",
                driverClass = "test",
                driverSource = "built-in",
                jdbcUrl = "jdbc:test",
                username = "test",
                password = "test",
                pool = PoolSettings(),
            )
        if (opening) {
            `when`(pools.openConnection(id, "ro")).thenThrow(IllegalStateException(errors.first().message))
        } else {
            `when`(pools.openConnection(id, "ro")).thenReturn(QueryConnectionHandle(spec, connection))
        }
        val submitted =
            manager.submitQuery(
                actor = "metrics-test",
                mode = mode,
                ipAddress = null,
                request =
                    QueryExecutionRequest(
                        datasourceId = id,
                        sql = sql,
                        stopOnError = false,
                        defaultSchema = if (cleanupFailure == "schema") "warehouse" else null,
                    ),
                policy =
                    QueryAccessPolicy(
                        credentialProfile = "ro",
                        engine = engine,
                        readOnly = true,
                        maxRowsPerQuery = 10,
                        maxRuntimeSeconds = 10,
                        concurrencyLimit = 2,
                    ),
            )
        val deadline = System.nanoTime() + 5_000_000_000
        val search =
            registry
                .find("dwarvenpick.query.execution.total")
                .tags("datasourceId", id, "outcome", "failed", "failure_kind", kind)
        while ((search.counter()?.count() ?: 0.0) == 0.0 && System.nanoTime() < deadline) {
            Thread.sleep(20)
        }
        assertThat(search.counter()?.count()).isEqualTo(1.0)
        val history = manager.listHistory("metrics-test", false, id, null, null, null, 10, null)
        assertThat(history.single().status).isEqualTo("FAILED")
        assertThat(history.single().executionId).isEqualTo(submitted.executionId)
        assertThat(history.single().errorSummary).contains(errors.first().message!!)
    }
}
