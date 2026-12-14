import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, vi } from 'vitest';
import App from '../App';
import { ThemeProvider } from '../theme/ThemeContext';
import type { CatalogDatasourceResponse } from '../workbench/types';

// These route tests use the textarea below and do not initialize Monaco.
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

const resolveRequestUrl = (input: RequestInfo | URL): string => {
    if (typeof input === 'string') {
        return input;
    }

    if (input instanceof URL) {
        return input.toString();
    }

    if (input instanceof Request) {
        return input.url;
    }

    return String(input);
};

const LocationProbe = () => {
    const location = useLocation();
    return <output data-testid="router-location">{location.pathname}</output>;
};

describe('App shell', () => {
    let datasources: CatalogDatasourceResponse[];

    beforeEach(() => {
        datasources = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
            const url = resolveRequestUrl(input);

            if (url.endsWith('/api/auth/me')) {
                return new Response(
                    JSON.stringify({
                        username: 'analyst',
                        displayName: 'Analyst User',
                        roles: ['USER'],
                        groups: []
                    }),
                    {
                        status: 200,
                        headers: {
                            'Content-Type': 'application/json'
                        }
                    }
                );
            }

            if (url.endsWith('/api/datasources')) {
                return new Response(JSON.stringify(datasources), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url === '/api/auth/csrf') {
                return Response.json({ headerName: 'X-CSRF-TOKEN', token: 'test-token' });
            }

            if (url === '/api/queries') {
                return Response.json({ message: 'Query received' }, { status: 400 });
            }

            if (url.endsWith('/api/auth/methods')) {
                return new Response(JSON.stringify({ methods: ['local', 'ldap'] }), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders workspace route', async () => {
        render(
            <ThemeProvider>
                <MemoryRouter initialEntries={['/workspace']}>
                    <App />
                </MemoryRouter>
            </ThemeProvider>
        );

        expect(
            await screen.findByRole('button', { name: /expand menu/i }, { timeout: 4_000 })
        ).toBeTruthy();
        expect(await screen.findByRole('tab', { name: /workbench/i })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: /query history/i })).not.toBeInTheDocument();
    });

    it('requires an editor target for Run and allows explicit script execution', async () => {
        datasources = [
            {
                id: 'test-postgres',
                name: 'Test Postgres',
                engine: 'POSTGRESQL',
                credentialProfiles: []
            }
        ];
        render(
            <ThemeProvider>
                <MemoryRouter initialEntries={['/workspace']}>
                    <App />
                </MemoryRouter>
            </ThemeProvider>
        );
        const draft = 'SELECT 1;\nSELECT 2;';
        const editor = await screen.findByTestId('mock-monaco-editor');
        fireEvent.change(editor, { target: { value: draft } });

        const queryRequests = () =>
            vi.mocked(globalThis.fetch).mock.calls.filter(([input]) => input === '/api/queries');
        const run = screen.getByRole('button', { name: 'Run' });
        expect(run).toBeEnabled();
        fireEvent.click(run);
        expect(screen.getByText('Wait for the SQL editor to load, then try again.')).toBeVisible();
        expect(queryRequests()).toHaveLength(0);

        fireEvent.click(screen.getByRole('button', { name: 'Run options' }));
        fireEvent.click(screen.getByRole('menuitem', { name: /Run script/i }));
        await waitFor(() => expect(queryRequests()).toHaveLength(1));
        const request = queryRequests()[0][1];
        expect(JSON.parse(String(request?.body))).toMatchObject({
            sql: draft,
            scriptMode: true
        });
    });

    it('renders login route', async () => {
        render(
            <ThemeProvider>
                <MemoryRouter initialEntries={['/login']}>
                    <App />
                </MemoryRouter>
            </ThemeProvider>
        );

        expect(screen.queryByText(/dwarvenpick login/i)).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: /welcome back/i })).not.toBeInTheDocument();
        expect(await screen.findByLabelText(/username/i)).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: /sign in/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /local/i })).not.toBeInTheDocument();
    });

    it('redirects unknown routes to login with replace navigation', async () => {
        render(
            <ThemeProvider>
                <MemoryRouter initialEntries={['/unknown']}>
                    <App />
                    <LocationProbe />
                </MemoryRouter>
            </ThemeProvider>
        );

        expect(await screen.findByTestId('router-location')).toHaveTextContent('/login');
        expect(await screen.findByLabelText(/username/i)).toBeInTheDocument();
    });

    it('renders datasource management panel for system admin users', async () => {
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
            const url = resolveRequestUrl(input);

            if (url.endsWith('/api/auth/me')) {
                return new Response(
                    JSON.stringify({
                        username: 'admin',
                        displayName: 'Platform Admin',
                        roles: ['SYSTEM_ADMIN', 'USER'],
                        groups: []
                    }),
                    {
                        status: 200,
                        headers: {
                            'Content-Type': 'application/json'
                        }
                    }
                );
            }

            if (url.endsWith('/api/datasources')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/auth/methods')) {
                return new Response(JSON.stringify({ methods: ['local', 'ldap'] }), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/admin/groups')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/admin/datasources')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/admin/datasource-access')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/admin/datasource-management')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/admin/drivers')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            if (url.endsWith('/api/auth/admin/users')) {
                return new Response(JSON.stringify([]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            }

            return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch;

        render(
            <ThemeProvider>
                <MemoryRouter initialEntries={['/workspace']}>
                    <App />
                </MemoryRouter>
            </ThemeProvider>
        );

        expect(
            await screen.findByRole('button', { name: /expand menu/i }, { timeout: 4_000 })
        ).toBeTruthy();
        expect(await screen.findByRole('tab', { name: /admin/i })).toBeTruthy();
    });
});
