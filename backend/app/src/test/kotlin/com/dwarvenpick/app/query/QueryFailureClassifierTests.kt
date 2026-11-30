package com.dwarvenpick.app.query

import com.dwarvenpick.app.datasource.DatasourceEngine
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import java.sql.SQLException
import java.sql.SQLSyntaxErrorException
import java.sql.Statement

class QueryFailureClassifierTests {
    @Test
    fun `known syntax and type failures are query errors`() {
        listOf("42601", "42804", "42846", "42883").forEach { state ->
            assertThat(QueryFailureClassifier.isQueryError(SQLException("invalid SQL", state), DatasourceEngine.POSTGRESQL)).isTrue()
        }
        assertThat(QueryFailureClassifier.isQueryError(SQLException("syntax", "42000", 1064), DatasourceEngine.MYSQL)).isTrue()
        listOf(
            "Getting syntax error at line 1, column 11. Detail message: Unexpected input.",
            "Getting analyzing error from line 3, column 54 to line 3, column 59. " +
                "Detail message: HLL, BITMAP, PERCENTILE and ARRAY, MAP, STRUCT type couldn't as Predicate.",
        ).forEach { message ->
            assertThat(QueryFailureClassifier.isQueryError(SQLException(message, "HY000"), DatasourceEngine.STARROCKS)).isTrue()
            assertThat(QueryFailureClassifier.isQueryError(SQLException(message, "HY000"), DatasourceEngine.MYSQL)).isFalse()
        }
    }

    @Test
    fun `permissions storage connectivity and unknown failures remain alertable`() {
        listOf(
            SQLSyntaxErrorException("Access denied", "42000", 1142),
            SQLException("Permission denied", "42501"),
            SQLException("Connection failed", "08006"),
            SQLException("Access storage error. No files were found matching the pattern(s) or path(s)", "HY000"),
            SQLException("Getting analyzing error: internal failure", "HY000"),
            SQLException("Unknown failure"),
        ).forEach { exception ->
            assertThat(QueryFailureClassifier.isQueryError(exception, DatasourceEngine.STARROCKS)).isFalse()
        }
    }

    @Test
    fun `secondary failures cannot be hidden by a syntax error`() {
        val exception = SQLException("syntax", "42601")
        exception.setNextException(SQLException("connection lost", "08006"))
        assertThat(QueryFailureClassifier.isQueryError(exception, DatasourceEngine.POSTGRESQL)).isFalse()
        val withCause = SQLException("syntax", "42601", IllegalStateException("internal error"))
        assertThat(QueryFailureClassifier.isQueryError(withCause, DatasourceEngine.POSTGRESQL)).isFalse()
    }

    @Test
    fun `jdbc boundary preserves original error and leaves operational failures unchanged`() {
        val statement = mock(Statement::class.java)
        val syntax = SQLException("invalid syntax", "42601")
        `when`(statement.execute("bad query")).thenThrow(syntax)
        assertThatThrownBy { QueryFailureClassifier.execute(statement, "bad query", DatasourceEngine.POSTGRESQL) }
            .isInstanceOf(QueryInputException::class.java)
            .hasMessage("invalid syntax")
            .hasCause(syntax)
        val unavailable = SQLException("connection lost", "08006")
        `when`(statement.execute("select 1")).thenThrow(unavailable)
        assertThatThrownBy { QueryFailureClassifier.execute(statement, "select 1", DatasourceEngine.POSTGRESQL) }.isSameAs(unavailable)
    }
}
