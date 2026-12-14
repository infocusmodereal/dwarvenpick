import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkspacePage from '../pages/WorkspacePage';
import { ThemeProvider } from '../theme/ThemeContext';
import type { ResourceScriptResponse } from '../workbench/types';
import { buildWorkspaceTab, toPersistentTab } from '../workbench/useWorkspaceTabs';
import { clearWorkspaceDrafts, writeWorkspaceDrafts } from '../workbench/workspaceDraftStorage';

vi.mock('../workbench/components/WorkspaceSqlEditor', () => ({
    default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
        <textarea
            aria-label="SQL editor"
            value={value}
            onChange={(e) => onChange(e.target.value)}
        />
    )
}));

const savedScript = {
    resourceId: 'script',
    title: 'Orders',
    sql: 'SELECT 1;',
    datasourceId: 'primary',
    scope: 'PRIVATE',
    folderPath: '',
    tags: [],
    owner: 'tester',
    allowGroupEdit: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    currentRevision: 4,
    versionCount: 4,
    permissions: { canEdit: true, canView: true, canExecute: true, canDelete: true, canShare: true }
} satisfies ResourceScriptResponse;

type Patch = (body: object, signal?: AbortSignal | null) => Promise<Response>;

function waitForAbort(signal?: AbortSignal | null) {
    return new Promise<Response>((_, reject) => {
        if (!signal) throw new Error('Expected the request to be cancelable.');
        signal.throwIfAborted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
}

function startWorkspace(
    patch: Patch,
    options: {
        draftSql?: string;
        readScript?: () => ResourceScriptResponse;
        submitQuery?: (signal?: AbortSignal | null) => Promise<Response>;
    } = {}
) {
    const tab = buildWorkspaceTab(
        savedScript.datasourceId,
        savedScript.title,
        options.draftSql ?? savedScript.sql,
        savedScript
    );
    writeWorkspaceDrafts('user', {
        activeTabId: tab.id,
        tabs: [toPersistentTab(tab), toPersistentTab(buildWorkspaceTab('primary', 'Query 1'))]
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, request?: RequestInit) => {
            if (url === '/api/auth/methods') return Response.json({ methods: ['local'] });
            if (url === '/api/auth/me') {
                return Response.json({
                    userId: 'user',
                    username: 'tester',
                    displayName: 'Tester',
                    roles: ['USER'],
                    groups: []
                });
            }
            if (url === '/api/datasources') {
                return Response.json([
                    {
                        id: 'primary',
                        name: 'Primary',
                        engine: 'POSTGRESQL',
                        credentialProfiles: []
                    },
                    { id: 'backup', name: 'Backup', engine: 'POSTGRESQL', credentialProfiles: [] }
                ]);
            }
            if (url === '/api/auth/csrf')
                return Response.json({ headerName: 'X-Csrf', token: 'test' });
            if (url === '/api/resources/script') {
                return Response.json(options.readScript?.() ?? savedScript);
            }
            if (url === '/api/resources/script/content') {
                expect(request?.method).toBe('PATCH');
                return patch(JSON.parse(String(request?.body)) as object, request?.signal);
            }
            if (url === '/api/queries' && options.submitQuery) {
                return options.submitQuery(request?.signal);
            }
            return new Response(null, { status: 404 });
        })
    );
    vi.stubGlobal(
        'EventSource',
        class extends EventTarget {
            close() {}
        }
    );
    render(
        <ThemeProvider>
            <MemoryRouter>
                <WorkspacePage />
            </MemoryRouter>
        </ThemeProvider>
    );
}

const closeScriptTab = () => fireEvent.click(screen.getByRole('button', { name: 'Close Orders' }));

describe('saving a linked Workbench tab', () => {
    afterEach(() => {
        cleanup();
        clearWorkspaceDrafts();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('flushes on close and waits for edits made while the first save is pending', async () => {
        let firstReply!: (value: Response) => void;
        let secondReply!: (value: Response) => void;
        const patch = vi
            .fn<Patch>()
            .mockImplementationOnce(() => new Promise((resolve) => (firstReply = resolve)))
            .mockImplementationOnce(() => new Promise((resolve) => (secondReply = resolve)));
        startWorkspace(patch);
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });

        fireEvent.change(editor, { target: { value: 'SELECT 2;' } });
        closeScriptTab();
        closeScriptTab();

        await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
        expect(patch).toHaveBeenLastCalledWith(
            expect.objectContaining({
                expectedRevision: 4,
                sql: 'SELECT 2;',
                datasourceId: 'primary'
            }),
            expect.anything()
        );
        expect(screen.getByText('Saving')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Orders' })).toBeInTheDocument();

        fireEvent.change(editor, { target: { value: 'SELECT 3;' } });
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        fireEvent.click(screen.getByRole('button', { name: 'Active tab connection' }));
        fireEvent.click(screen.getByRole('option', { name: 'Backup' }));
        await act(async () => {
            firstReply(Response.json({ ...savedScript, sql: 'SELECT 2;', currentRevision: 5 }));
        });

        expect(patch).toHaveBeenCalledTimes(2);
        expect(patch).toHaveBeenLastCalledWith(
            expect.objectContaining({
                expectedRevision: 5,
                sql: 'SELECT 3;',
                datasourceId: 'backup'
            }),
            expect.anything()
        );
        expect(editor).toHaveValue('SELECT 3;');
        expect(screen.getByRole('tab', { name: 'Orders' })).toBeInTheDocument();
        await act(async () => {
            secondReply(
                Response.json({
                    ...savedScript,
                    sql: 'SELECT 3;',
                    datasourceId: 'backup',
                    currentRevision: 6
                })
            );
        });

        expect(screen.queryByRole('tab', { name: 'Orders' })).not.toBeInTheDocument();
    });

    it('keeps a timed-out draft, supports retry, and leaves a conflicted revision to explicit discard', async () => {
        const patch = vi
            .fn<Patch>()
            .mockImplementationOnce((_, signal) => waitForAbort(signal))
            .mockResolvedValueOnce(
                Response.json({ ...savedScript, sql: 'SELECT 2;', currentRevision: 5 })
            )
            .mockResolvedValueOnce(
                Response.json({ error: 'The script changed on the server.' }, { status: 409 })
            );
        startWorkspace(patch);
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });

        vi.useFakeTimers();
        fireEvent.change(editor, { target: { value: 'SELECT 2;' } });
        closeScriptTab();
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        vi.useRealTimers();
        expect(screen.getByText('The request timed out.')).toBeInTheDocument();
        expect(editor).toHaveValue('SELECT 2;');
        expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
        expect(await screen.findByText('Saved')).toBeInTheDocument();
        expect(patch).toHaveBeenLastCalledWith(
            expect.objectContaining({ expectedRevision: 4, sql: 'SELECT 2;' }),
            expect.anything()
        );

        fireEvent.change(editor, { target: { value: 'SELECT 3;' } });
        closeScriptTab();
        expect(await screen.findByText('The script changed on the server.')).toBeInTheDocument();
        expect(editor).toHaveValue('SELECT 3;');

        const confirm = vi
            .spyOn(window, 'confirm')
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(true);
        const discard = screen.getByRole('button', { name: 'Discard and close' });
        fireEvent.click(discard);
        expect(screen.getByRole('tab', { name: 'Orders' })).toBeInTheDocument();
        fireEvent.click(discard);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('tab', { name: 'Orders' })).not.toBeInTheDocument();
        expect(patch).toHaveBeenCalledTimes(3);
    });

    it('joins autosave and still checks an unconfirmed query before closing', async () => {
        let finishSave!: (value: Response) => void;
        const patch = vi.fn(() => new Promise<Response>((resolve) => (finishSave = resolve)));
        const submitQuery = vi.fn(waitForAbort);
        startWorkspace(patch, { submitQuery });
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });

        fireEvent.click(screen.getByRole('button', { name: 'Run options' }));
        fireEvent.click(screen.getByRole('menuitem', { name: /Run script/ }));
        await waitFor(() => expect(submitQuery).toHaveBeenCalledOnce());
        const signal = submitQuery.mock.calls[0][0];
        const confirm = vi
            .spyOn(window, 'confirm')
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(true);

        fireEvent.change(editor, { target: { value: 'SELECT 2;' } });
        await waitFor(() => expect(patch).toHaveBeenCalledOnce(), { timeout: 3_000 });
        closeScriptTab();
        expect(confirm).not.toHaveBeenCalled();
        expect(signal?.aborted).toBe(false);

        await act(async () => {
            finishSave(Response.json({ ...savedScript, sql: 'SELECT 2;', currentRevision: 5 }));
        });
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining('unconfirmed execution'));
        expect(screen.getByRole('tab', { name: /Orders/ })).toBeInTheDocument();
        expect(signal?.aborted).toBe(false);

        closeScriptTab();
        await waitFor(() =>
            expect(screen.queryByRole('tab', { name: /Orders/ })).not.toBeInTheDocument()
        );
        expect(signal?.aborted).toBe(true);
        expect(patch).toHaveBeenCalledOnce();
    });

    it.each([
        { scenario: 'retry confirms the saved draft without another write', newerSql: undefined },
        { scenario: 'close saves newer edits at the verified revision', newerSql: 'SELECT 3;' }
    ])('recovers a lost save response when $scenario', async ({ newerSql }) => {
        let server = savedScript;
        const patch = vi
            .fn<Patch>()
            .mockImplementationOnce(async () => {
                server = { ...savedScript, sql: 'SELECT 2;', currentRevision: 5 };
                throw new Error('Reply lost.');
            })
            .mockResolvedValueOnce(
                Response.json({ ...savedScript, sql: newerSql, currentRevision: 6 })
            );
        startWorkspace(patch, { readScript: () => server });
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });

        fireEvent.change(editor, { target: { value: 'SELECT 2;' } });
        closeScriptTab();
        expect(await screen.findByText('Reply lost.')).toBeInTheDocument();

        if (newerSql) {
            fireEvent.change(editor, { target: { value: newerSql } });
            closeScriptTab();
            await waitFor(() =>
                expect(screen.queryByRole('tab', { name: 'Orders' })).not.toBeInTheDocument()
            );
            expect(patch).toHaveBeenCalledTimes(2);
            expect(patch).toHaveBeenLastCalledWith(
                expect.objectContaining({ sql: newerSql, expectedRevision: 5 }),
                expect.anything()
            );
        } else {
            fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
            expect(await screen.findByText('Saved')).toBeInTheDocument();
            expect(patch).toHaveBeenCalledOnce();
        }
    });

    it('preserves a draft when the server revision matches its SQL but is missing its connection', async () => {
        let server: ResourceScriptResponse = savedScript;
        const patch = vi.fn<Patch>().mockImplementationOnce(async () => {
            server = {
                ...savedScript,
                sql: 'SELECT 2;',
                datasourceId: null,
                currentRevision: 5
            };
            throw new Error('Reply lost.');
        });
        startWorkspace(patch, { readScript: () => server });
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });

        fireEvent.change(editor, { target: { value: 'SELECT 2;' } });
        closeScriptTab();
        expect(await screen.findByText('Reply lost.')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
        expect(await screen.findByText(/The saved script has changed/)).toBeInTheDocument();
        expect(editor).toHaveValue('SELECT 2;');
        expect(screen.getByRole('button', { name: 'Active tab connection' })).toHaveTextContent(
            'Primary'
        );
        expect(patch).toHaveBeenCalledOnce();
    });

    it('recovers when the first write commits between verification and the guarded retry', async () => {
        let server = savedScript;
        const patch = vi
            .fn<Patch>()
            .mockRejectedValueOnce(new Error('Reply lost.'))
            .mockImplementationOnce(async () => {
                server = { ...savedScript, sql: 'SELECT 2;', currentRevision: 5 };
                return Response.json(
                    { error: 'The script changed on the server.' },
                    { status: 409 }
                );
            });
        startWorkspace(patch, { readScript: () => server });
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });

        fireEvent.change(editor, { target: { value: 'SELECT 2;' } });
        closeScriptTab();
        expect(await screen.findByText('Reply lost.')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
        expect(await screen.findByText('Saved')).toBeInTheDocument();
        expect(patch).toHaveBeenCalledTimes(2);
    });

    it('keeps a remembered draft with an older revision and issues no write', async () => {
        const patch = vi.fn();
        startWorkspace(patch, {
            draftSql: 'SELECT 9;',
            readScript: () => ({ ...savedScript, sql: 'SELECT 10;', currentRevision: 5 })
        });
        const editor = await screen.findByRole('textbox', { name: 'SQL editor' });
        expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
        closeScriptTab();

        expect(await screen.findByText(/The saved script has changed/)).toBeInTheDocument();
        expect(editor).toHaveValue('SELECT 9;');
        expect(patch).not.toHaveBeenCalled();
    });

    it('closes an unchanged restored unbound script without issuing a write', async () => {
        const patch = vi.fn<Patch>().mockResolvedValue(new Response(null, { status: 403 }));
        startWorkspace(patch, {
            readScript: () => ({
                ...savedScript,
                datasourceId: null,
                permissions: { ...savedScript.permissions, canEdit: false }
            })
        });
        await screen.findByRole('textbox', { name: 'SQL editor' });

        closeScriptTab();
        await waitFor(() =>
            expect(screen.queryByRole('tab', { name: 'Orders' })).not.toBeInTheDocument()
        );
        expect(patch).not.toHaveBeenCalled();
    });

    it('saves a connection deliberately selected after restoring an unbound script', async () => {
        const patch = vi
            .fn<Patch>()
            .mockResolvedValue(
                Response.json({ ...savedScript, datasourceId: 'backup', currentRevision: 5 })
            );
        startWorkspace(patch, { readScript: () => ({ ...savedScript, datasourceId: null }) });
        await screen.findByRole('textbox', { name: 'SQL editor' });

        vi.spyOn(window, 'confirm').mockReturnValue(true);
        fireEvent.click(screen.getByRole('button', { name: 'Active tab connection' }));
        fireEvent.click(screen.getByRole('option', { name: 'Backup' }));
        closeScriptTab();

        await waitFor(() =>
            expect(screen.queryByRole('tab', { name: 'Orders' })).not.toBeInTheDocument()
        );
        expect(patch).toHaveBeenCalledOnce();
        expect(patch).toHaveBeenLastCalledWith(
            expect.objectContaining({ datasourceId: 'backup', expectedRevision: 4 }),
            expect.anything()
        );
    });
});
