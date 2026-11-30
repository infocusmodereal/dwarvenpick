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
        return starRocksSyntax.containsMatchIn(message) || starRocksTypeError.matches(message)
    }
}
