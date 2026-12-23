package com.dwarvenpick.app.query

import com.dwarvenpick.app.datasource.DatasourceEngine
import java.sql.SQLException
import java.sql.Statement

internal class QueryInputException(
    message: String?,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

/** Only classify errors from executing user SQL, never application storage or connection setup. */
internal object QueryFailureClassifier {
    private val querySqlStates = setOf("42601", "42804", "42846", "42883")
    private val mysqlSyntaxCodes = setOf(1064, 1065, 1582)
    private val starRocksSyntax = Regex("^Getting syntax error (?:at|from) line \\d+, column \\d+\\.")
    private val starRocksTypeError =
        Regex(
            "^Getting analyzing error from line \\d+, column \\d+ to line \\d+, column \\d+\\. " +
                "Detail message: HLL, BITMAP, PERCENTILE and ARRAY, MAP, STRUCT type couldn't as Predicate\\.$",
        )

    // Connector/J also reports 42000/1064 for unresolved columns. Match the complete diagnostic.
    private val starRocksAnalysisError =
        Regex("""Getting analyzing error(?: from line \d+, column \d+ to line \d+, column \d+)?\. Detail message: ([^\r\n]+)\.""")
    private val invalidPosition = Regex("""(?:Group by|ORDER BY) position \d+ is not in select list""")
    private val starRocksInputErrors =
        setOf(
            "WHERE clause cannot contain aggregations",
            "WHERE clause cannot contain window function",
            "WHERE clause cannot contain grouping",
            "ORDER BY clause cannot contain subquery",
            "for SELECT DISTINCT, ORDER BY expressions must appear in select list",
            "cannot combine SELECT DISTINCT with aggregate functions without GROUP BY",
        )

    private fun isStarRocksInputError(
        exception: SQLException,
        message: String,
    ): Boolean {
        if (exception.sqlState != "42000" || exception.errorCode != 1064) return false
        val detail = starRocksAnalysisError.matchEntire(message)?.groupValues?.get(1) ?: return false
        return detail in starRocksInputErrors || invalidPosition.matches(detail)
    }

    fun execute(
        statement: Statement,
        sql: String,
        engine: DatasourceEngine?,
    ): Boolean =
        try {
            statement.execute(sql)
        } catch (exception: SQLException) {
            if (isQueryError(exception, engine)) {
                throw QueryInputException(exception.message, exception)
            }
            throw exception
        }

    fun isQueryError(
        exception: SQLException,
        engine: DatasourceEngine?,
    ): Boolean {
        // Chained/secondary failures can hide an operational problem. Keep them alertable.
        if (exception.nextException != null || exception.cause != null || exception.suppressed.isNotEmpty()) return false
        if (exception.sqlState in querySqlStates) return true
        if (engine in setOf(DatasourceEngine.MYSQL, DatasourceEngine.MARIADB) &&
            exception.sqlState == "42000" &&
            exception.errorCode in mysqlSyntaxCodes
        ) {
            return true
        }
        // StarRocks uses generic JDBC states for several unrelated error classes.
        // Do not suppress the entire 42xxx class, SQLSyntaxErrorException, or storage errors.
        if (engine != DatasourceEngine.STARROCKS) return false
        val message = exception.message.orEmpty()
        return starRocksSyntax.containsMatchIn(message) ||
            starRocksTypeError.matches(message) ||
            isStarRocksInputError(exception, message)
    }
}
