import { firstPageToken } from './constants';
import type { QueryExecutionStatusResponse, QueryRunMode, WorkspaceTab } from './types';
import { isTerminalExecutionStatus } from './utils';

export const queryRunStatusMessage = (modeLabel: QueryRunMode): string => {
    switch (modeLabel) {
        case 'selection':
            return 'Running selected SQL...';
        case 'statement':
            return 'Running statement at cursor...';
        case 'script':
            return 'Running script...';
        case 'explain':
            return 'Running EXPLAIN...';
        case 'analyze':
            return 'Running analysis...';
        default:
            return 'Running full tab SQL...';
    }
};

export const prepareTabForQueryExecution = (
    tab: WorkspaceTab,
    modeLabel: QueryRunMode,
    runKind: WorkspaceTab['lastRunKind']
): WorkspaceTab => ({
    ...tab,
    planExecution: undefined,
    executionDatasourceId: undefined,
    trackingIssue: undefined,
    writeOutcomeWarning: undefined,
    resultsError: undefined,
    isExecuting: true,
    executionId: '',
    executionStatus: '',
    queryHash: '',
    lastRunKind: runKind,
    resultColumns: [],
    resultRows: [],
    nextPageToken: '',
    currentPageToken: firstPageToken,
    previousPageTokens: [],
    rowLimitReached: false,
    submittedAt: '',
    startedAt: '',
    completedAt: '',
    rowCount: 0,
    columnCount: 0,
    maxRowsPerQuery: 0,
    maxExportRows: undefined,
    maxRuntimeSeconds: 0,
    credentialProfile: '',
    scriptSummary: null,
    statusMessage: queryRunStatusMessage(modeLabel),
    errorMessage: ''
});

// Explain/Analyze has its own execution lifecycle; never replace the query's rows or metadata.
export const executionForId = (tab: WorkspaceTab, executionId: string): WorkspaceTab | undefined =>
    tab.planExecution?.executionId === executionId
        ? tab.planExecution
        : tab.executionId === executionId
          ? tab
          : undefined;

export const updateExecutionForId = (
    tab: WorkspaceTab,
    executionId: string,
    updater: (execution: WorkspaceTab) => WorkspaceTab
): WorkspaceTab => {
    if (tab.planExecution?.executionId === executionId)
        return { ...tab, planExecution: updater(tab.planExecution) };
    return tab.executionId === executionId ? updater(tab) : tab;
};

export const activeQueryExecution = (tab: WorkspaceTab): WorkspaceTab | undefined =>
    tab.planExecution?.isExecuting ? tab.planExecution : tab.isExecuting ? tab : undefined;

export const queryTrackingLabels = (issue: WorkspaceTab['trackingIssue']) => {
    if (!issue) return undefined;
    return issue.kind === 'status'
        ? { summary: 'Status unknown', badge: 'Unknown' }
        : { summary: 'Submission unconfirmed', badge: 'Unconfirmed' };
};

export const queryExecutionMessages = ({
    status,
    message = '',
    errorSummary,
    writeOutcomeUncertain
}: Pick<
    QueryExecutionStatusResponse,
    'status' | 'message' | 'errorSummary' | 'writeOutcomeUncertain'
>) => {
    const diagnostic = errorSummary ?? message;
    return {
        statusMessage: writeOutcomeUncertain ? '' : message,
        errorMessage: status === 'FAILED' ? diagnostic : '',
        writeOutcomeWarning: writeOutcomeUncertain && status !== 'FAILED' ? diagnostic : undefined
    };
};

export const applyQueryExecutionStatus = (
    execution: WorkspaceTab,
    status: QueryExecutionStatusResponse
): WorkspaceTab => ({
    ...execution,
    executionDatasourceId: status.datasourceId,
    executionStatus: status.status,
    queryHash: status.queryHash,
    ...queryExecutionMessages(status),
    rowLimitReached: status.rowLimitReached,
    submittedAt: status.submittedAt ?? execution.submittedAt,
    startedAt: status.startedAt ?? '',
    completedAt: status.completedAt ?? '',
    rowCount: status.rowCount,
    columnCount: status.columnCount,
    maxRowsPerQuery: status.maxRowsPerQuery,
    maxExportRows: status.maxExportRows,
    maxRuntimeSeconds: status.maxRuntimeSeconds,
    credentialProfile: status.credentialProfile,
    scriptSummary: status.scriptSummary ?? null,
    isExecuting: !isTerminalExecutionStatus(status.status)
});
