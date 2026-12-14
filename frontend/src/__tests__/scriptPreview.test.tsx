import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, vi } from 'vitest';
import App from '../App';
import { ThemeProvider } from '../theme/ThemeContext';
import type { ResourceScriptResponse } from '../workbench/types';

// These integration tests use the textarea below and do not initialize Monaco.
vi.mock('monaco-editor/esm/vs/editor/editor.api', () => ({}));
vi.mock('monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController', () => ({}));
vi.mock('monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2', () => ({}));
vi.mock('monaco-editor/esm/vs/basic-languages/sql/sql.contribution', () => ({}));

vi.mock('@monaco-editor/react', () => ({
    loader: {
        config: vi.fn()
    },
    default: ({ value, onChange }: { value?: string; onChange?: (value: string) => void }) => (
        <textarea
            data-testid="mock-monaco-editor"
            value={value ?? ''}
            onChange={(event) => onChange?.(event.target.value)}
        />
    )
}));

function mockScriptRequests(overrides?: Partial<ResourceScriptResponse>) {
    const scriptedAt = '2026-01-01T12:00:00Z';
    const script: ResourceScriptResponse = {
        resourceId: 'sales-review',
        title: 'sales-review',
        sql: 'SELECT generate_series(1,4);',
        datasourceId: 'north',
        currentRevision: 1,
        versionCount: 1,
        scope: 'PRIVATE',
        owner: 'analyst',
        folderPath: '',
        tags: [],
        allowGroupEdit: false,
        createdAt: scriptedAt,
        updatedAt: scriptedAt,
        permissions: {
            canView: true,
            canEdit: true,
            canDelete: true,
            canExecute: true,
            canShare: true
        },
        ...overrides
    };
    const savedEdits = vi.fn();
    const autosaves = vi.fn();
    const queries = vi.fn();
    const loadScript = vi.fn<(signal?: AbortSignal | null) => Promise<Response>>(async () =>
        Response.json(script)
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === '/api/auth/me') {
            return Response.json({
                username: 'analyst',
                displayName: 'Analyst',
                roles: ['USER'],
                groups: []
            });
        }
        if (url === '/api/datasources') {
            return Response.json([
                {
                    id: 'north',
                    name: 'North warehouse',
                    engine: 'POSTGRESQL',
                    credentialProfiles: []
                },
                {
                    id: 'south',
                    name: 'South warehouse',
                    engine: 'POSTGRESQL',
                    credentialProfiles: []
                }
            ]);
        }
        if (url === '/api/auth/csrf') {
            return Response.json({ headerName: 'X-CSRF-TOKEN', token: 'test-token' });
        }
        if (url.startsWith('/api/resources?')) {
            const { sql, ...summary } = script;
            return Response.json([
                { ...summary, sqlPreview: sql.slice(0, 240), sqlLength: sql.length }
            ]);
        }
        if (url === '/api/resources/sales-review/versions') return Response.json([]);
        if (url === '/api/resources/sales-review/content') {
            autosaves(JSON.parse(String(init?.body)));
            return Response.json({ error: 'Script changed since it was opened.' }, { status: 409 });
        }
        if (url === '/api/resources/sales-review') {
            if (init?.method !== 'PUT') return loadScript(init?.signal);
            const payload = JSON.parse(String(init.body));
            savedEdits(payload);
            Object.assign(script, {
                sql: payload.sql,
                datasourceId: payload.datasourceId,
                currentRevision: script.currentRevision + 1,
                versionCount: script.versionCount + 1
            });
            return Response.json(script);
        }
        if (url === '/api/queries' && init?.method === 'POST') {
            const payload = JSON.parse(String(init.body));
            queries(payload);
            return Response.json({
                executionId: 'query-1',
                datasourceId: payload.datasourceId,
                status: 'RUNNING',
                queryHash: 'query-hash',
                message: 'Running query'
            });
        }
        if (url === '/api/queries/query-1') {
            return Response.json({
                executionId: 'query-1',
                status: 'SUCCEEDED',
                submittedAt: scriptedAt,
                rowCount: 0,
                columnCount: 0,
                maxRowsPerQuery: 100,
                maxRuntimeSeconds: 10,
                rowLimitReached: false,
                credentialProfile: 'default',
                message: 'Query completed'
            });
        }
        if (url.startsWith('/api/queries/query-1/results')) {
            return Response.json({ columns: [], rows: [], rowLimitReached: false });
        }
        return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    return { script, queries, savedEdits, autosaves, loadScript };
}

async function inspectSalesReview() {
    fireEvent.click(await screen.findByRole('tab', { name: 'Scripts' }, { timeout: 4_000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect script sales-review' }));
    return within(screen.getByRole('complementary', { name: 'sales-review' }));
}

function renderWorkspace() {
    render(
        <ThemeProvider>
            <MemoryRouter initialEntries={['/workspace']}>
                <App />
            </MemoryRouter>
        </ThemeProvider>
    );
}

describe('Scripts preview', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('runs the chosen saved revision without rebasing the open editor tab', async () => {
        const { script, queries, savedEdits, autosaves } = mockScriptRequests();
        const originalSql = script.sql;
        const savedSql = 'SELECT generate_series(10,14);';
        renderWorkspace();
        const preview = await inspectSalesReview();
        fireEvent.click(preview.getByRole('button', { name: 'Open in editor' }));
        expect(await screen.findByTestId('mock-monaco-editor')).toHaveValue(originalSql);

        const originalPreview = await inspectSalesReview();
        fireEvent.click(originalPreview.getByLabelText('More actions'));
        fireEvent.click(originalPreview.getByRole('button', { name: 'Edit' }));
        const form = within(await screen.findByRole('region', { name: 'Script editor' }));
        fireEvent.change(form.getByLabelText('SQL'), {
            target: { value: savedSql }
        });
        fireEvent.change(form.getByLabelText('Connection'), {
            target: { value: 'south' }
        });
        fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
        const savedPreview = within(
            await screen.findByRole('complementary', { name: 'sales-review' })
        );
        expect(savedEdits).toHaveBeenCalledWith(
            expect.objectContaining({ expectedRevision: 1, sql: savedSql, datasourceId: 'south' })
        );
        expect(await savedPreview.findByText(savedSql)).toBeVisible();

        fireEvent.click(savedPreview.getByRole('button', { name: 'Open in editor' }));
        fireEvent.click(await savedPreview.findByRole('button', { name: 'Open editor version' }));
        expect(await screen.findByTestId('mock-monaco-editor')).toHaveValue(originalSql);
        const runPreview = await inspectSalesReview();
        fireEvent.click(runPreview.getByRole('button', { name: 'Run' }));
        expect(await runPreview.findByText(originalSql)).toBeVisible();
        fireEvent.click(runPreview.getByRole('button', { name: 'Cancel' }));
        expect(queries).not.toHaveBeenCalled();
        fireEvent.click(runPreview.getByRole('button', { name: 'Run' }));
        fireEvent.click(await runPreview.findByRole('button', { name: 'Run saved revision' }));
        await waitFor(() =>
            expect(queries).toHaveBeenCalledExactlyOnceWith({
                sql: savedSql,
                datasourceId: 'south'
            })
        );
        expect(await screen.findByText('Query completed')).toBeVisible();
        expect(await screen.findByTestId('mock-monaco-editor')).toHaveValue(savedSql);

        const editorRunPreview = await inspectSalesReview();
        fireEvent.click(editorRunPreview.getByRole('button', { name: 'Run' }));
        fireEvent.click(
            await editorRunPreview.findByRole('button', { name: 'Run editor version' })
        );
        await waitFor(() =>
            expect(queries).toHaveBeenNthCalledWith(2, { sql: originalSql, datasourceId: 'north' })
        );
        const originalEditor = screen.getByTestId('mock-monaco-editor');
        expect(originalEditor).toHaveValue(originalSql);
        fireEvent.change(originalEditor, { target: { value: 'SELECT 100;' } });
        await waitFor(
            () =>
                expect(autosaves).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({
                        sql: 'SELECT 100;',
                        datasourceId: 'north',
                        expectedRevision: 1
                    })
                ),
            { timeout: 3_000 }
        );
        expect(script.sql).toBe(savedSql);
    });

    it('shows the full updated preview before running a newer server revision', async () => {
        const { script, queries } = mockScriptRequests();
        renderWorkspace();
        const preview = await inspectSalesReview();
        expect(preview.getByText(script.sql)).toBeVisible();
        expect(preview.getByText('North warehouse')).toBeVisible();

        const updatedSql = `/* ${'Long script '.repeat(30)}*/ SELECT 5;`;
        Object.assign(script, { currentRevision: 2, sql: updatedSql, datasourceId: 'south' });
        fireEvent.click(preview.getByRole('button', { name: 'Run' }));
        expect(await preview.findByText(updatedSql)).toBeVisible();
        expect(preview.getByText('South warehouse')).toBeVisible();
        expect(fetch).toHaveBeenCalledWith(
            '/api/resources/sales-review',
            expect.objectContaining({ cache: 'no-store' })
        );
        expect(queries).not.toHaveBeenCalled();

        fireEvent.click(preview.getByRole('button', { name: 'Run' }));
        await waitFor(() =>
            expect(queries).toHaveBeenCalledExactlyOnceWith({
                sql: updatedSql,
                datasourceId: 'south'
            })
        );
    });

    it('does not submit SQL without access to the saved connection', async () => {
        const { script, queries } = mockScriptRequests({ datasourceId: 'unavailable' });
        renderWorkspace();
        const preview = await inspectSalesReview();
        fireEvent.click(preview.getByRole('button', { name: 'Run' }));

        expect(
            await screen.findByText('Opened a local copy. Choose a connection before running it.')
        ).toBeVisible();
        expect(await screen.findByTestId('mock-monaco-editor')).toHaveValue(script.sql);
        expect(queries).not.toHaveBeenCalled();
    });

    it.each(['navigation', 'cancel', 'timeout'])(
        'discards a pending Scripts Run after %s',
        async (end) => {
            const { script, queries, loadScript } = mockScriptRequests();
            let resolveDetail: ((response: Response) => void) | undefined;
            loadScript.mockReturnValueOnce(
                new Promise<Response>((resolve) => {
                    resolveDetail = resolve;
                })
            );
            renderWorkspace();
            const preview = await inspectSalesReview();
            fireEvent.click(preview.getByLabelText('More actions'));
            expect(preview.getByRole('button', { name: 'Edit' })).toBeVisible();
            if (end === 'timeout') vi.useFakeTimers();
            fireEvent.click(preview.getByRole('button', { name: 'Run' }));
            const signal = loadScript.mock.lastCall?.[0];

            expect(preview.getByRole('status')).toHaveTextContent('Checking saved script');
            expect(preview.getByRole('button', { name: 'Run' })).toBeDisabled();
            expect(preview.queryByLabelText('More actions')).not.toBeInTheDocument();
            const cancel = preview.getByRole('button', { name: 'Cancel' });
            expect(cancel).toHaveFocus();
            if (end === 'navigation') {
                fireEvent.click(screen.getByRole('tab', { name: 'Workbench' }));
            } else if (end === 'cancel') {
                fireEvent.click(cancel);
            } else {
                await act(async () => vi.advanceTimersByTimeAsync(10_000));
            }
            expect(signal?.aborted).toBe(true);
            if (end !== 'navigation') {
                expect(preview.getByRole('button', { name: 'Run' })).toBeEnabled();
            }
            const timeout = screen.queryByText('Checking the saved script timed out. Try again.');
            if (end === 'timeout') expect(timeout).toBeVisible();
            else expect(timeout).not.toBeInTheDocument();

            await act(async () => {
                resolveDetail?.(Response.json(script));
            });
            expect(queries).not.toHaveBeenCalled();
        }
    );
});
