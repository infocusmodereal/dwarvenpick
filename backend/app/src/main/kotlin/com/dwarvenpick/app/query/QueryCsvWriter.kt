package com.dwarvenpick.app.query

import java.io.BufferedWriter
import java.io.OutputStream
import java.io.OutputStreamWriter
import java.nio.charset.StandardCharsets
import java.text.Normalizer

object QueryCsvWriter {
    const val MODE_HEADER = "X-Dwarvenpick-Csv-Mode"

    fun mode(spreadsheet: Boolean): String = if (spreadsheet) "spreadsheet" else "raw"

    fun writeCsv(
        outputStream: OutputStream,
        columns: List<QueryResultColumn>,
        rows: Iterable<List<String?>>,
        includeHeaders: Boolean,
        spreadsheet: Boolean = false,
    ) {
        val writer = BufferedWriter(OutputStreamWriter(outputStream, StandardCharsets.UTF_8))
        if (includeHeaders) {
            writer.write(formatRow(columns.map { column -> column.name }, spreadsheet))
        }
        rows.forEach { row ->
            writer.write(formatRow(row, spreadsheet))
        }
        writer.flush()
    }

    internal fun formatRow(
        values: List<String?>,
        spreadsheet: Boolean = false,
    ): String = values.joinToString(",") { value -> formatCell(value, spreadsheet) } + "\n"

    private fun formatCell(
        value: String?,
        spreadsheet: Boolean,
    ): String {
        if (value == null) {
            return ""
        }

        val spreadsheetValue = spreadsheet && isFormulaLike(value)
        val text = if (spreadsheetValue) "\t$value" else value
        val requiresQuotes =
            (spreadsheet && (text.contains(';') || text.contains('\t'))) ||
                value.contains(",") ||
                value.contains("\"") ||
                value.contains("\n") ||
                value.contains("\r")

        if (!requiresQuotes) {
            return text
        }

        return "\"" + text.replace("\"", "\"\"") + "\""
    }

    private fun isFormulaLike(value: String): Boolean {
        val prefix =
            value
                .trimStart {
                    it.isWhitespace() ||
                        Character.isSpaceChar(it) ||
                        it.isISOControl() ||
                        Character.getType(it) == Character.FORMAT.toInt()
                }.take(1)
        val first = Normalizer.normalize(prefix, Normalizer.Form.NFKC).firstOrNull()
        return "=+-@".any { it == first }
    }
}
