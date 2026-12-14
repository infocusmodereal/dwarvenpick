import type { editor as MonacoEditor, IPosition, IRange } from 'monaco-editor';
import {
    splitSqlStatements,
    statementAtCursor,
    type SqlStatementSegment
} from '../sql/statementSplitter';

const modelStatements = new WeakMap<
    MonacoEditor.ITextModel,
    { version: number; sql: string; statements: SqlStatementSegment[] }
>();
const statementPreviewDelayMs = 100;

const statementAtModelPosition = (model: MonacoEditor.ITextModel, position: IPosition) => {
    const version = model.getVersionId();
    let snapshot = modelStatements.get(model);
    if (snapshot?.version !== version) {
        const sql = model.getValue();
        snapshot = { version, sql, statements: splitSqlStatements(sql) };
        modelStatements.set(model, snapshot);
    }
    return statementAtCursor(snapshot.sql, model.getOffsetAt(position), snapshot.statements);
};

const resolveSqlTarget = (selectedSql: string, getStatement: () => SqlStatementSegment | null) => {
    if (selectedSql) {
        return { sql: selectedSql, mode: 'selection' as const };
    }
    return { sql: getStatement()?.sql ?? '', mode: 'statement' as const };
};

export const resolveEditorRunTarget = (
    editor: MonacoEditor.IStandaloneCodeEditor | null,
    fallback: HTMLTextAreaElement | null
) => {
    if (fallback) {
        const { value, selectionStart, selectionEnd } = fallback;
        return resolveSqlTarget(value.slice(selectionStart, selectionEnd), () =>
            statementAtCursor(value, selectionStart)
        );
    }

    const model = editor?.getModel();
    if (!model || model.isDisposed()) {
        return null;
    }
    const selection = editor?.getSelection();
    if (!selection) {
        return null;
    }
    return resolveSqlTarget(model.getValueInRange(selection), () =>
        statementAtModelPosition(model, selection.getStartPosition())
    );
};

export const attachStatementPreview = (editor: MonacoEditor.IStandaloneCodeEditor) => {
    const decorations = editor.createDecorationsCollection();
    let pending: number | undefined;

    const refresh = (model: MonacoEditor.ITextModel, position: IPosition) => {
        const statement = statementAtModelPosition(model, position);
        if (!statement) {
            decorations.clear();
            return;
        }
        const start = model.getPositionAt(statement.start);
        const end = model.getPositionAt(statement.end);
        const range: IRange = {
            startLineNumber: start.lineNumber,
            startColumn: start.column,
            endLineNumber: end.lineNumber,
            endColumn: end.column
        };
        if (!decorations.getRange(0)?.equalsRange(range)) {
            decorations.set([{ range, options: { className: 'sql-run-target' } }]);
        }
    };

    const scheduleRefresh = () => {
        window.clearTimeout(pending);
        pending = undefined;
        const model = editor.getModel();
        const selection = editor.getSelection();
        if (!model || !selection?.isEmpty()) {
            decorations.clear();
            return;
        }
        const position = selection.getStartPosition();
        if (modelStatements.get(model)?.version === model.getVersionId()) {
            refresh(model, position);
            return;
        }
        // Reuse the statement index on cursor moves and rebuild it after typing pauses.
        decorations.clear();
        pending = window.setTimeout(() => {
            pending = undefined;
            refresh(model, position);
        }, statementPreviewDelayMs);
    };

    const listeners = [
        editor.onDidChangeCursorSelection(scheduleRefresh),
        editor.onDidChangeModelContent(scheduleRefresh),
        editor.onDidChangeModel(scheduleRefresh)
    ];
    editor.onDidDispose(() => {
        window.clearTimeout(pending);
        listeners.forEach((listener) => listener.dispose());
    });
    scheduleRefresh();
};
