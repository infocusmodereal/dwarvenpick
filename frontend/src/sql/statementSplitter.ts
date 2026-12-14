export type SqlStatementSegment = {
    sql: string;
    start: number;
    // Exclusive editor offset, including the terminating semicolon when present.
    end: number;
};

const trimSegment = (
    sql: string,
    start: number,
    endExclusive: number,
    terminated = false
): SqlStatementSegment | null => {
    const raw = sql.slice(start, endExclusive);
    const leftTrimmed = raw.trimStart();
    const statementSql = leftTrimmed.trimEnd();
    if (!statementSql) {
        return null;
    }

    const trimmedStart = start + raw.length - leftTrimmed.length;
    return {
        sql: statementSql,
        start: trimmedStart,
        end: terminated ? endExclusive + 1 : trimmedStart + statementSql.length
    };
};

export const splitSqlStatements = (sql: string): SqlStatementSegment[] => {
    const segments: SqlStatementSegment[] = [];
    const trailingLineComment = /[^\S\r\n]*--[^\r\n]*/y;
    let segmentStart = 0;

    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inLineComment = false;
    let inBlockComment = false;

    let index = 0;
    while (index < sql.length) {
        const current = sql[index];
        const next = sql[index + 1];

        if (inLineComment) {
            if (current === '\n' || current === '\r') {
                inLineComment = false;
            }
            index += 1;
            continue;
        }

        if (inBlockComment) {
            if (current === '*' && next === '/') {
                inBlockComment = false;
                index += 2;
                continue;
            }
            index += 1;
            continue;
        }

        if (inSingleQuote) {
            if (current === "'" && next === "'") {
                index += 2;
                continue;
            }
            if (current === "'") {
                inSingleQuote = false;
            }
            index += 1;
            continue;
        }

        if (inDoubleQuote) {
            if (current === '"' && next === '"') {
                index += 2;
                continue;
            }
            if (current === '"') {
                inDoubleQuote = false;
            }
            index += 1;
            continue;
        }

        if (current === '-' && next === '-') {
            inLineComment = true;
            index += 2;
            continue;
        }

        if (current === '/' && next === '*') {
            inBlockComment = true;
            index += 2;
            continue;
        }

        if (current === "'") {
            inSingleQuote = true;
            index += 1;
            continue;
        }

        if (current === '"') {
            inDoubleQuote = true;
            index += 1;
            continue;
        }

        if (current === ';') {
            const segment = trimSegment(sql, segmentStart, index, true);
            segmentStart = index + 1;
            if (segment) {
                segments.push(segment);
                // A same-line comment after a terminator should not start the next statement.
                trailingLineComment.lastIndex = segmentStart;
                if (trailingLineComment.test(sql)) {
                    segmentStart = trailingLineComment.lastIndex;
                }
            }
            index = segmentStart;
            continue;
        }

        index += 1;
    }

    const trailingSegment = trimSegment(sql, segmentStart, sql.length);
    if (trailingSegment) {
        segments.push(trailingSegment);
    }

    return segments;
};

export const statementAtCursor = (
    sql: string,
    cursorOffset: number,
    statements: readonly SqlStatementSegment[] = splitSqlStatements(sql)
): SqlStatementSegment | null => {
    const normalizedOffset = Math.max(0, Math.min(cursorOffset, sql.length));
    // Find the first statement starting after the cursor.
    let low = 0;
    let high = statements.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (statements[middle].start <= normalizedOffset) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }

    const previous = statements[low - 1];
    const next = statements[low];
    if (!previous || !next) {
        return previous ?? next ?? null;
    }

    // Keep the cursor with the preceding statement until it crosses a line break
    // or reaches the start of the next statement.
    if (
        normalizedOffset <= previous.end ||
        !/[\r\n]/.test(sql.slice(previous.end, normalizedOffset))
    ) {
        return previous;
    }
    return next;
};
