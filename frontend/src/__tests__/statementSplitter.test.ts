import { describe, expect, it } from 'vitest';
import { splitSqlStatements, statementAtCursor } from '../sql/statementSplitter';

describe('statementSplitter', () => {
    it('splits semicolon-delimited statements and trims whitespace', () => {
        const sql = ' SELECT 1; \n\nSELECT 2 ;';
        const statements = splitSqlStatements(sql);

        expect(statements).toHaveLength(2);
        expect(statements[0].sql).toBe('SELECT 1');
        expect(statements[1].sql).toBe('SELECT 2');
        expect(sql.slice(statements[1].start, statements[1].end)).toBe('SELECT 2 ;');
    });

    it('ignores semicolons inside comments and quoted literals', () => {
        const sql = `
            SELECT 'a;b' AS text;
            -- this ; should not split
            SELECT 2 /* keep ; inside block comment */;
            SELECT "semi;colon" FROM demo;
        `;

        const statements = splitSqlStatements(sql);
        expect(statements).toHaveLength(3);
        expect(statements[0].sql).toContain("SELECT 'a;b' AS text");
        expect(statements[1].sql).toContain('SELECT 2');
        expect(statements[2].sql).toContain('SELECT "semi;colon"');
        expect(statementAtCursor(sql, sql.indexOf('a;b') + 1)).toEqual(statements[0]);
        expect(statementAtCursor(sql, sql.indexOf('inside block comment'))).toEqual(statements[1]);
    });

    it('returns statement containing cursor offset', () => {
        const sql = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
        const offset = sql.indexOf('2');
        const statement = statementAtCursor(sql, offset);

        expect(statement?.sql).toBe('SELECT 2');
    });

    it('keeps the terminator and same-line whitespace with the preceding statement', () => {
        const first = 'SELECT generate_series(1,4);';
        const second = 'SELECT generate_series(10,14);';
        const sql = first + ' \t\r\n  ' + second;
        const expected = { sql: first.slice(0, -1), start: 0, end: first.length };

        expect(statementAtCursor(sql, first.length - 1)).toEqual(expected);
        expect(statementAtCursor(sql, first.length)).toEqual(expected);
        expect(statementAtCursor(sql, sql.indexOf('\r'))).toEqual(expected);
        expect(statementAtCursor(sql, sql.indexOf('\n') + 1)?.sql).toBe(second.slice(0, -1));
    });

    it('targets adjacent SQL as soon as the next statement starts on the same line', () => {
        const sql = 'SELECT 1;SELECT 2;  SELECT 3';

        expect(statementAtCursor(sql, sql.indexOf('SELECT 2'))?.sql).toBe('SELECT 2');
        expect(statementAtCursor(sql, sql.indexOf('  '))?.sql).toBe('SELECT 2');
        expect(statementAtCursor(sql, sql.indexOf('SELECT 3'))?.sql).toBe('SELECT 3');
    });

    it('keeps a trailing line comment with the previous target and preserves leading comments', () => {
        const sql = 'SELECT 1; -- trailing ; comment\n-- leading comment\nSELECT 2;';

        expect(statementAtCursor(sql, sql.indexOf('trailing'))?.sql).toBe('SELECT 1');
        expect(statementAtCursor(sql, sql.indexOf('\n'))?.sql).toBe('SELECT 1');
        expect(statementAtCursor(sql, sql.indexOf('-- leading'))?.sql).toBe(
            '-- leading comment\nSELECT 2'
        );
    });
});
