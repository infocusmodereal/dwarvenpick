import { toCsv } from '../workbench/csvDownload';
import { describe, expect, it } from 'vitest';
import {
    prepareTabForQueryExecution,
    executionForId,
    updateExecutionForId,
    queryRunStatusMessage
} from '../workbench/queryExecutionState';
import {
    buildCsvExportUrl,
    buildResultPageUrl,
    csvExportFileName,
    nextResultPageRequest,
    previousResultPageRequest
} from '../workbench/queryResults';
import { buildWorkspaceTab } from '../workbench/useWorkspaceTabs';

it('marks formula-like CSV fields as text only for spreadsheet downloads', () => {
    const headers = ['Value'];
    const rows = [['plain'], ['=1'], [' ＠text']];
    expect(toCsv(headers, rows)).toBe('Value\nplain\n=1\n ＠text\n');
    expect(toCsv(headers, rows, true)).toBe('Value\nplain\n"\t=1"\n"\t ＠text"\n');
});

describe('query workflow helpers', () => {
    it('prepares a tab for a new query execution without carrying stale results', () => {
        const tab = {
            ...buildWorkspaceTab('starrocks-prod-adhoc', 'Query 1', 'select 1'),
            executionId: 'exec-old',
            executionDatasourceId: 'previous-connection',
            resultRows: [['old']],
            resultColumns: [{ name: 'old', type: 'varchar', jdbcType: 'VARCHAR', nullable: true }],
            nextPageToken: 'next',
            previousPageTokens: ['older']
        };

        const prepared = prepareTabForQueryExecution(tab, 'analyze', 'analyze');

        expect(prepared).toMatchObject({
            isExecuting: true,
            executionId: '',
            executionDatasourceId: undefined,
            executionStatus: '',
            lastRunKind: 'analyze',
            resultRows: [],
            resultColumns: [],
            nextPageToken: '',
            previousPageTokens: [],
            statusMessage: 'Running analysis...',
            errorMessage: ''
        });
    });

    it('isolates plan status and errors from the query and rejects obsolete plan updates', () => {
        const query = {
            ...buildWorkspaceTab('postgres', 'Query', 'select 2'),
            executionId: 'query',
            resultRows: [['2']],
            rowCount: 1,
            currentPageToken: 'page-2',
            previousPageTokens: ['']
        };
        const plan = {
            ...prepareTabForQueryExecution(query, 'explain', 'explain'),
            executionId: 'plan'
        };
        const parent = { ...query, planExecution: plan };
        const failed = updateExecutionForId(parent, 'plan', (current) => ({
            ...current,
            errorMessage: 'Plan failed',
            isExecuting: false
        }));
        expect(failed.resultRows).toBe(query.resultRows);
        expect(failed.currentPageToken).toBe('page-2');
        expect(failed.rowCount).toBe(1);
        expect(failed.errorMessage).toBe('');
        expect(executionForId(failed, 'plan')?.errorMessage).toBe('Plan failed');
        const next = prepareTabForQueryExecution(failed, 'statement', 'query');
        expect(next.planExecution).toBeUndefined();
        expect(updateExecutionForId(next, 'plan', () => plan)).toBe(next);
    });

    it('maps run modes to user-facing status messages', () => {
        expect(queryRunStatusMessage('selection')).toBe('Running selected SQL...');
        expect(queryRunStatusMessage('statement')).toBe('Running statement at cursor...');
        expect(queryRunStatusMessage('script')).toBe('Running script...');
        expect(queryRunStatusMessage('all')).toBe('Running full tab SQL...');
    });

    it('builds result page requests for forward and backward paging', () => {
        const tab = {
            ...buildWorkspaceTab('starrocks-prod-adhoc', 'Query 1', 'select 1'),
            executionId: 'exec-1',
            currentPageToken: 'page-2',
            nextPageToken: 'page-3',
            previousPageTokens: ['', 'page-1']
        };

        expect(nextResultPageRequest(tab)).toEqual({
            pageToken: 'page-3',
            previousPageTokens: ['', 'page-1', 'page-2']
        });
        expect(previousResultPageRequest(tab)).toEqual({
            pageToken: 'page-1',
            previousPageTokens: ['']
        });
    });

    it('builds result and export URLs consistently', () => {
        expect(buildResultPageUrl('exec-1', 250, 'page-2')).toBe(
            '/api/queries/exec-1/results?pageSize=250&pageToken=page-2'
        );
        expect(buildCsvExportUrl('exec-1', false)).toBe(
            '/api/queries/exec-1/export.csv?headers=false'
        );
    });

    it('extracts CSV export filenames from content disposition', () => {
        expect(csvExportFileName('attachment; filename="query-result.csv"', 'fallback.csv')).toBe(
            'query-result.csv'
        );
        expect(csvExportFileName(null, 'fallback.csv')).toBe('fallback.csv');
    });
});
