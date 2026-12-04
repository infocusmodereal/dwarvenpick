import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, vi } from 'vitest';
import QueryHistorySection from '../workbench/sections/QueryHistorySection';
import type { QueryHistoryEntryResponse } from '../workbench/types';

const longQuery = `SELECT campaignID, siteID, really_long_metric_name
FROM Viper2.systemFilter
WHERE siteID IN (101, 102, 103)
ORDER BY campaignID, siteID;`;

const historyEntry: QueryHistoryEntryResponse = {
    executionId: 'exec-1',
    actor: 'analyst',
    datasourceId: 'starrocks-prod-adhoc',
    status: 'SUCCEEDED',
    message: 'ok',
    queryHash: 'hash-1',
    queryText: longQuery,
    queryTextRedacted: false,
    rowCount: 50,
    columnCount: 3,
    rowLimitReached: false,
    maxRowsPerQuery: 5000,
    maxRuntimeSeconds: 300,
    credentialProfile: 'read-only',
    justification: 'TOPS-123 maintenance window',
    submittedAt: '2026-06-18T10:00:00Z',
    completedAt: '2026-06-18T10:00:01Z',
    durationMs: 1000
};
const originalExecCommand = document.execCommand;

const renderQueryHistorySection = (
    overrides: Partial<ComponentProps<typeof QueryHistorySection>> = {}
) =>
    render(
        <QueryHistorySection
            hidden={false}
            visibleDatasources={[]}
            datasourceFilter=""
            onDatasourceFilterChange={vi.fn()}
            statusFilter=""
            onStatusFilterChange={vi.fn()}
            fromFilter=""
            onFromFilterChange={vi.fn()}
            toFilter=""
            onToFilterChange={vi.fn()}
            loadingQueryHistory={false}
            errorMessage=""
            onRefresh={vi.fn()}
            sortOrder="newest"
            onToggleSortOrder={vi.fn()}
            onClearFilters={vi.fn()}
            entries={[historyEntry]}
            pageIndex={0}
            pageSize={100}
            hasNextPage={false}
            search=""
            onSearchChange={vi.fn()}
            onPageIndexChange={vi.fn()}
            onPageSizeChange={vi.fn()}
            onOpenEntry={vi.fn()}
            {...overrides}
        />
    );

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: originalExecCommand
    });
});

describe('QueryHistorySection', () => {
    it('shows the submitting user and filters by a user from outside the current page', async () => {
        const loadUsers = vi
            .fn()
            .mockResolvedValue(new Response(JSON.stringify(['admin', 'analyst'])));
        vi.stubGlobal('fetch', loadUsers);
        const connection = 'starrocks-production-very-long-connection-name';
        const onSearchChange = vi.fn();
        const onActorFilterChange = vi.fn();
        renderQueryHistorySection({
            entries: [{ ...historyEntry, datasourceId: connection }],
            onSearchChange,
            onActorFilterChange
        });
        expect(screen.getByRole('columnheader', { name: 'User' })).toBeInTheDocument();
        expect(screen.getByTitle('analyst')).toBeVisible();
        expect(screen.getByTitle(connection)).toHaveClass('history-cell-text');
        fireEvent.change(screen.getByLabelText('Search query history'), {
            target: { value: 'analyst' }
        });
        expect(onSearchChange).toHaveBeenCalledWith('analyst');
        expect(loadUsers).not.toHaveBeenCalled();
        const userFilter = screen.getByRole('button', { name: 'Filter by username' });
        expect(userFilter).toHaveTextContent('All users');
        fireEvent.click(userFilter);
        expect(loadUsers).toHaveBeenCalledWith('/api/queries/history/actors', expect.any(Object));
        const admin = await screen.findByRole('option', { name: /^admin$/ });
        fireEvent.click(admin);
        expect(onActorFilterChange).toHaveBeenCalledWith('admin');
        expect(screen.getByRole('button', { name: /^Inspect query:/ })).toBeVisible();
    });

    it('renders governed query justification in history rows', () => {
        renderQueryHistorySection();
        expect(screen.queryByRole('button', { name: 'Filter by username' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: /^Inspect query:/ }));
        expect(screen.getByText('Justification')).toBeInTheDocument();
        expect(screen.getByText('TOPS-123 maintenance window')).toBeInTheDocument();
    });

    it('inspects SQL beside the table and returns focus to the query on close', () => {
        renderQueryHistorySection();
        const query = screen.getByRole('button', { name: /^Inspect query:/ });
        fireEvent.click(query);

        const details = screen.getByRole('complementary', { name: 'Execution details' });
        expect(details.querySelector('pre')?.textContent).toBe(longQuery);
        expect(details.closest('.history-table-wrap')).toBeNull();
        expect(details).toHaveFocus();

        fireEvent.keyDown(details, { key: 'Escape' });
        expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
        expect(query).toHaveFocus();
    });

    it('dispatches open and rerun while keeping redacted SQL unavailable', () => {
        const onOpenEntry = vi.fn();
        const { rerender } = renderQueryHistorySection({ onOpenEntry });

        fireEvent.click(screen.getByRole('button', { name: /^Inspect query:/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Open in editor' }));
        fireEvent.click(screen.getByLabelText('More query actions'));
        fireEvent.click(screen.getByRole('button', { name: 'Rerun' }));
        expect(onOpenEntry).toHaveBeenNthCalledWith(1, historyEntry, false);
        expect(onOpenEntry).toHaveBeenNthCalledWith(2, historyEntry, true);

        rerender(
            <QueryHistorySection
                hidden={false}
                visibleDatasources={[]}
                datasourceFilter=""
                onDatasourceFilterChange={vi.fn()}
                statusFilter=""
                onStatusFilterChange={vi.fn()}
                fromFilter=""
                onFromFilterChange={vi.fn()}
                toFilter=""
                onToFilterChange={vi.fn()}
                loadingQueryHistory={false}
                errorMessage=""
                onRefresh={vi.fn()}
                sortOrder="newest"
                onToggleSortOrder={vi.fn()}
                onClearFilters={vi.fn()}
                entries={[{ ...historyEntry, queryTextRedacted: true }]}
                pageIndex={0}
                pageSize={100}
                hasNextPage={false}
                search=""
                onSearchChange={vi.fn()}
                onPageIndexChange={vi.fn()}
                onPageSizeChange={vi.fn()}
                onOpenEntry={onOpenEntry}
            />
        );

        const details = screen.getByRole('complementary');
        expect(details.querySelector('pre')?.textContent).toBe('[REDACTED]');
        expect(screen.getByRole('button', { name: 'Open in editor' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Copy SQL' })).toBeDisabled();
        expect(screen.queryByLabelText('More query actions')).not.toBeInTheDocument();
        expect(details).not.toHaveTextContent(longQuery);
    });

    it('renders distinct loading, empty, and error states', () => {
        const { rerender } = renderQueryHistorySection({
            entries: [],
            loadingQueryHistory: true
        });
        expect(screen.getByText('Loading query history...')).toBeInTheDocument();

        rerender(
            <QueryHistorySection
                hidden={false}
                visibleDatasources={[]}
                datasourceFilter=""
                onDatasourceFilterChange={vi.fn()}
                statusFilter=""
                onStatusFilterChange={vi.fn()}
                fromFilter=""
                onFromFilterChange={vi.fn()}
                toFilter=""
                onToFilterChange={vi.fn()}
                loadingQueryHistory={false}
                errorMessage="History is temporarily unavailable."
                onRefresh={vi.fn()}
                sortOrder="newest"
                onToggleSortOrder={vi.fn()}
                onClearFilters={vi.fn()}
                entries={[]}
                pageIndex={0}
                pageSize={100}
                hasNextPage={false}
                search=""
                onSearchChange={vi.fn()}
                onPageIndexChange={vi.fn()}
                onPageSizeChange={vi.fn()}
                onOpenEntry={vi.fn()}
            />
        );

        expect(screen.getByRole('alert')).toHaveTextContent('History is temporarily unavailable.');
        expect(
            screen.getByText('No history entries found for current filters.')
        ).toBeInTheDocument();
    });

    it('reports successful and failed query copy attempts', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const { unmount } = renderQueryHistorySection();

        fireEvent.click(screen.getByRole('button', { name: /^Inspect query:/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Copy SQL' }));
        await waitFor(() =>
            expect(screen.getByRole('status')).toHaveTextContent('Query text copied to clipboard.')
        );
        expect(writeText).toHaveBeenCalledWith(longQuery);
        unmount();

        const rejectedWrite = vi.fn().mockRejectedValue(new Error('denied'));
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: rejectedWrite } });
        renderQueryHistorySection();
        fireEvent.click(screen.getByRole('button', { name: /^Inspect query:/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Copy SQL' }));
        await waitFor(() =>
            expect(screen.getByRole('alert')).toHaveTextContent('Unable to copy query text.')
        );
    });

    it('reports a rejected legacy clipboard fallback', async () => {
        vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
        Object.defineProperty(document, 'execCommand', {
            configurable: true,
            value: vi.fn().mockReturnValue(false)
        });
        renderQueryHistorySection();

        fireEvent.click(screen.getByRole('button', { name: /^Inspect query:/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Copy SQL' }));

        await waitFor(() =>
            expect(screen.getByRole('alert')).toHaveTextContent('Unable to copy query text.')
        );
        expect(document.querySelector('textarea[readonly]')).not.toBeInTheDocument();
    });

    it('passes pagination and filter actions through the focused section contract', () => {
        const onStatusFilterChange = vi.fn();
        const onPageIndexChange = vi.fn();
        const onPageSizeChange = vi.fn();
        renderQueryHistorySection({
            hasNextPage: true,
            onStatusFilterChange,
            onPageIndexChange,
            onPageSizeChange
        });

        const status = screen.getByRole('button', { name: 'Status' });
        fireEvent.click(status);
        const statuses = screen.getByRole('listbox', { name: 'statuses' });
        expect(statuses).toHaveFocus();
        fireEvent.keyDown(statuses, { key: 'End' });
        fireEvent.keyDown(statuses, { key: 'ArrowUp' });
        fireEvent.keyDown(statuses, { key: 'Enter' });
        expect(status).toHaveFocus();

        fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));
        fireEvent.click(screen.getByRole('button', { name: 'Show rows' }));
        expect(screen.getByRole('option', { name: '100', selected: true })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('option', { name: '10' }));

        expect(onStatusFilterChange).toHaveBeenCalledWith('FAILED');
        expect(onPageIndexChange).toHaveBeenCalledWith(1);
        expect(onPageSizeChange).toHaveBeenCalledWith(10);
    });
});
