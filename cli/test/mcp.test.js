import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const cliPath = fileURLToPath(new URL('../bin/dwarvenpick.js', import.meta.url));

test('MCP stdio uses the authenticated API and the dedicated read-only route', { timeout: 15_000 }, async () => {
  const { client, requests, close } = await connectFixture();
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'inspect_schema', 'list_connections', 'run_read_only_query',
    ]);
    assert.deepEqual(requests, []);

    const { structuredContent: connections } = await client.callTool({ name: 'list_connections', arguments: {} });
    assert.deepEqual(connections.connections[0].readOnlyProfiles, [
      { credentialProfile: 'reader', justificationMode: 'NONE' },
    ]);
    const { structuredContent: schema } = await client.callTool({
      name: 'inspect_schema',
      arguments: { connection: 'analytics', schema: 'public', table: 'orders' },
    });
    assert.equal(schema.schemas[0].tables[0].columns[0].name, 'id');

    const result = await client.callTool({
      name: 'run_read_only_query',
      arguments: { connection: 'analytics', credentialProfile: 'reader', sql: 'SELECT 1 AS value', limit: 1 },
    });
    assert.deepEqual(result.structuredContent, {
      executionId: 'execution-1',
      columns: [{ name: 'value', jdbcType: 'INTEGER' }],
      rows: [['1']],
      truncated: true,
    });
    assert.equal(JSON.parse(result.content[0].text).truncated, true);

    const submissions = requests.filter(({ method, path }) => method === 'POST' && path.startsWith('/api/queries'));
    assert.deepEqual(submissions.map(({ path }) => path), ['/api/queries/read-only']);
    assert.deepEqual(submissions[0].body, {
      datasourceId: 'analytics', credentialProfile: 'reader', sql: 'SELECT 1 AS value',
    });
    assert.equal(submissions[0].csrf, 'test-token');
    assert.equal(submissions[0].cookie, 'SESSION=test-session');
    assert.equal(requests.filter(({ path }) => path === '/api/auth/login').length, 1);
    assert.equal(requests.filter(({ path }) => path === '/api/queries/execution-1').length, 2);
    assert.equal(requests.filter(({ path }) => path.endsWith('/results')).length, 1);
  } finally {
    await close();
  }
});

test('MCP sanitizes denial responses and bounds tool output', { timeout: 15_000 }, async () => {
  const { client, requests, close } = await connectFixture({ deny: true, wideSchema: true, modern: true });
  try {
    const denied = await client.callTool({
      name: 'run_read_only_query',
      arguments: { connection: 'analytics', credentialProfile: 'writer', sql: 'SELECT 1' },
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /denied the request/);
    assert.doesNotMatch(JSON.stringify(denied), /private database detail/);
    assert.deepEqual(
      requests.filter(({ path }) => path.startsWith('/api/queries')).map(({ path }) => path),
      ['/api/queries/read-only'],
    );
    const oversized = await client.callTool({ name: 'inspect_schema', arguments: { connection: 'analytics' } });
    assert.equal(oversized.isError, true);
    assert.match(oversized.content[0].text, /MCP response limit/);
    assert.ok(JSON.stringify(oversized).length < 500);
  } finally {
    await close();
  }
});

async function connectFixture({ deny = false, wideSchema = false, modern = false } = {}) {
  const requests = [];
  let statusChecks = 0;
  const api = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }
    requests.push({
      method: req.method,
      path: url.pathname,
      body: body ? JSON.parse(body) : undefined,
      cookie: req.headers.cookie,
      csrf: req.headers['x-test-csrf'],
    });
    res.setHeader('content-type', 'application/json');
    let response;
    switch (url.pathname) {
      case '/api/auth/csrf':
        response = { token: 'test-token', headerName: 'X-Test-Csrf' };
        break;
      case '/api/auth/login':
        res.setHeader('set-cookie', 'SESSION=test-session; HttpOnly');
        response = { username: 'analyst' };
        break;
      case '/api/datasources':
        response = [{
          id: 'analytics',
          name: 'Analytics',
          engine: 'POSTGRESQL',
          credentialProfilePolicies: [
            { credentialProfile: 'reader', readOnly: true, justificationMode: 'NONE' },
            { credentialProfile: 'writer', readOnly: false, justificationMode: 'PROFILE_REQUIRED' },
          ],
        }];
        break;
      case '/api/datasources/analytics/schema-browser':
        response = { schemas: [{
          schema: wideSchema ? 'x'.repeat(70_000) : 'public',
          tables: [{ table: 'orders', columns: [{ name: 'id' }] }],
        }] };
        break;
      case '/api/queries/read-only':
        res.statusCode = deny ? 403 : 200;
        response = deny ? { error: 'private database detail' } : { executionId: 'execution-1' };
        break;
      case '/api/queries/execution-1':
        statusChecks += 1;
        response = { status: statusChecks === 1 ? 'RUNNING' : 'SUCCEEDED' };
        break;
      case '/api/queries/execution-1/results':
        response = {
          columns: [{ name: 'value', jdbcType: 'INTEGER' }],
          rows: [['1']],
          nextPageToken: 'next-page',
        };
        break;
      default:
        res.statusCode = 404;
        response = { error: 'Unexpected route' };
    }
    res.end(JSON.stringify(response));
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliPath, 'mcp'],
    env: {
      DWARVENPICK_URL: `http://127.0.0.1:${api.address().port}`,
      DWARVENPICK_AUTH: 'local',
      DWARVENPICK_USERNAME: 'analyst',
      DWARVENPICK_PASSWORD: 'test-password',
    },
  });
  const client = new Client(
    { name: 'dwarvenpick-test', version: '1.0.0' },
    { versionNegotiation: { mode: modern ? { pin: '2026-07-28' } : 'legacy' } },
  );
  const close = async () => {
    await client.close();
    await new Promise((resolve) => api.close(resolve));
  };
  try {
    await client.connect(transport);
    return { client, requests, close };
  } catch (error) {
    await close();
    throw error;
  }
}
