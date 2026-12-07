import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const cliPath = fileURLToPath(new URL('../bin/dwarvenpick.js', import.meta.url));

test('MCP stdio submits a read-only query, pages results, and exports CSV', { timeout: 15_000 }, async () => {
  const { client, requests, exportDirectory, close } = await connectFixture({ capped: true });
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'cancel_query', 'export_query_results', 'get_query_results', 'get_query_status', 'inspect_schema',
      'list_connections', 'run_query', 'run_read_only_query', 'wait_query',
    ]);
    assert.deepEqual(requests, []);

    const { structuredContent: connections } = await client.callTool({ name: 'list_connections', arguments: {} });
    assert.deepEqual(connections.connections[0].credentialProfilePolicies, [
      { credentialProfile: 'reader', readOnly: true, justificationMode: 'NONE', canExport: true },
      { credentialProfile: 'writer', readOnly: false, justificationMode: 'PROFILE_REQUIRED', maxRuntimeSeconds: 90 },
    ]);
    const { structuredContent: schema } = await client.callTool({
      name: 'inspect_schema',
      arguments: { connection: 'analytics', credentialProfile: 'writer', schema: 'public', table: 'orders' },
    });
    assert.equal(schema.schemas[0].tables[0].columns[0].name, 'id');
    const inspection = requests.find(({ path }) => path === '/api/datasources/analytics/schema-browser/profile');
    assert.equal(new URLSearchParams(inspection.query).get('credentialProfile'), 'writer');

    const requestId = randomUUID();
    const admitted = await client.callTool({
      name: 'run_read_only_query',
      arguments: { connection: 'analytics', credentialProfile: 'reader', sql: 'SELECT 1 AS value', requestId },
    });
    assert.deepEqual(admitted.structuredContent, {
      executionId: 'execution-1', status: 'QUEUED', requestId, writeOutcomeUncertain: false,
    });
    assert.equal(requests.some(({ path }) => path === '/api/queries/execution-1'), false);
    const { executionId } = admitted.structuredContent;
    const waited = await client.callTool({ name: 'wait_query', arguments: { executionId } });
    assert.equal(waited.structuredContent.status, 'SUCCEEDED');
    assert.equal(waited.structuredContent.waitTimedOut, false);
    assert.equal(waited.structuredContent.rowLimitReached, true);
    const result = await client.callTool({
      name: 'get_query_results',
      arguments: { executionId, pageSize: 1 },
    });
    assert.deepEqual(result.structuredContent, {
      executionId: 'execution-1',
      rowCount: 2,
      columns: [{ name: 'value', jdbcType: 'INTEGER' }],
      rows: [['1']],
      nextPageToken: 'next-page',
      rowLimitReached: true,
      truncated: true,
    });
    assert.equal(JSON.parse(result.content[0].text).truncated, true);

    const { nextPageToken } = result.structuredContent;
    const second = await client.callTool({
      name: 'get_query_results',
      arguments: { executionId, pageToken: nextPageToken, pageSize: 1 },
    });
    assert.deepEqual(second.structuredContent.rows, [['2']]);
    assert.equal(second.structuredContent.nextPageToken, null);
    assert.equal(second.structuredContent.truncated, true);

    const exported = await client.callTool({
      name: 'export_query_results',
      arguments: { executionId, spreadsheet: true },
    });
    assert.equal(exported.isError, undefined, JSON.stringify(exported.content));
    assert.equal(exported.structuredContent.rowCount, 2);
    assert.equal(exported.structuredContent.rowLimitReached, true);
    const outputPath = exported.structuredContent.path;
    assert.match(relative(exportDirectory, outputPath), /^dwarvenpick-mcp-/);
    assert.equal(await readFile(outputPath, 'utf8'), 'value\n1\n2\n');

    const submissions = requests.filter(({ method, path }) => method === 'POST' && path.startsWith('/api/queries'));
    assert.deepEqual(submissions.map(({ path }) => path), ['/api/queries/read-only']);
    assert.deepEqual(submissions[0].body, {
      datasourceId: 'analytics', credentialProfile: 'reader', sql: 'SELECT 1 AS value',
    });
    assert.equal(submissions[0].idempotencyKey, requestId);
    assert.equal(submissions[0].csrf, 'test-token');
    assert.equal(submissions[0].cookie, 'SESSION=test-session');
    assert.equal(requests.filter(({ path }) => path === '/api/auth/login').length, 1);
    assert.equal(requests.filter(({ path }) => path === '/api/queries/execution-1').length, 2);
    const pages = requests.filter(({ path }) => path.endsWith('/results'));
    assert.deepEqual(pages.map(({ query }) => query), ['?pageSize=1', '?pageSize=1&pageToken=next-page']);
    const exports = requests.filter(({ path }) => path.endsWith('/export.csv'));
    assert.equal(exports.length, 1);
    assert.equal(exports[0].query, '?headers=true&spreadsheet=true');
    assert.equal(exports[0].cookie, 'SESSION=test-session');
  } finally {
    await close();
  }
});

test('MCP discovers profiles across a catalog larger than the tool result limit', { timeout: 15_000 }, async () => {
  const profileNames = Array.from({ length: 230 }, (_, index) =>
    `reader-${String(index).padStart(3, '0')}-${'a'.repeat(220)}`);
  const { client, requests, close } = await connectFixture({ profileNames });
  try {
    const found = [];
    let cursor;
    do {
      const { isError, content, structuredContent } = await client.callTool({
        name: 'list_connections',
        arguments: { connection: 'analytics', ...(cursor && { cursor }) },
      });
      assert.equal(isError, undefined, JSON.stringify(content));
      for (const connection of structuredContent.connections) {
        assert.equal(connection.id, 'analytics');
        found.push(...connection.credentialProfilePolicies);
      }
      cursor = structuredContent.nextCursor;
    } while (cursor);
    assert.deepEqual(found.map(({ credentialProfile }) => credentialProfile), profileNames);
    assert.ok(Buffer.byteLength(JSON.stringify(found)) > 64 * 1024);
    assert.equal(requests.some(({ path }) => path === '/api/datasources'), false);
    const params = new URLSearchParams(requests.filter(({ path }) => path.endsWith('/profile-policies'))[1].query);
    assert.equal(params.get('connection'), 'analytics');
    assert.equal(params.get('afterCredentialProfile'), profileNames[11]);
  } finally {
    await close();
  }
});

test('MCP export uses backend authorization and cleans up on denial', { timeout: 15_000 }, async () => {
  const { client, requests, exportDirectory, close } = await connectFixture({ denyExport: true });
  try {
    const foreign = await client.callTool({
      name: 'export_query_results',
      arguments: { executionId: 'different-execution' },
    });
    assert.equal(foreign.isError, true);
    assert.match(foreign.content[0].text, /this MCP session/);
    assert.equal(requests.some(({ path }) => path.endsWith('/export.csv')), false);

    const { structuredContent } = await client.callTool({
      name: 'run_read_only_query',
      arguments: { connection: 'analytics', credentialProfile: 'reader', sql: 'SELECT 1' },
    });
    const { executionId } = structuredContent;
    await client.callTool({ name: 'wait_query', arguments: { executionId } });
    const denied = await client.callTool({ name: 'export_query_results', arguments: { executionId } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /denied the request/);
    assert.equal(requests.filter(({ path }) => path.endsWith('/export.csv')).length, 1);
    assert.deepEqual(await readdir(exportDirectory), []);
  } finally {
    await close();
  }
});

test('MCP rejects non-API responses in place of results and removes the incomplete export', { timeout: 15_000 }, async () => {
  const { client, exportDirectory, close } = await connectFixture({ invalidResults: true });
  try {
    const { structuredContent: { executionId } } = await client.callTool({
      name: 'run_read_only_query',
      arguments: { connection: 'analytics', credentialProfile: 'reader', sql: 'SELECT 1' },
    });
    await client.callTool({ name: 'wait_query', arguments: { executionId } });
    const page = await client.callTool({ name: 'get_query_results', arguments: { executionId } });
    assert.equal(page.isError, true);
    assert.match(page.content[0].text, /valid results page/);
    const exported = await client.callTool({ name: 'export_query_results', arguments: { executionId } });
    assert.equal(exported.isError, true);
    assert.match(exported.content[0].text, /did not return a CSV export/);
    assert.deepEqual(await readdir(exportDirectory), []);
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
    const oversized = await client.callTool({
      name: 'inspect_schema',
      arguments: { connection: 'analytics', credentialProfile: 'reader' },
    });
    assert.equal(oversized.isError, true);
    assert.match(oversized.content[0].text, /MCP response limit/);
    assert.ok(JSON.stringify(oversized).length < 500);
  } finally {
    await close();
  }
});

const writeArguments = {
  connection: 'analytics',
  credentialProfile: 'writer',
  sql: 'UPDATE orders SET value = 1 WHERE id = 42',
  justification: 'TEST-42',
  requestId: '7797cdd0-752c-4e1b-85db-372f82bea5f2',
};

test('MCP sends authorized writes through the explicit single-statement route', { timeout: 15_000 }, async () => {
  const { client, requests, close } = await connectFixture();
  try {
    const { tools } = await client.listTools();
    const write = tools.find(({ name }) => name === 'run_query');
    assert.equal(write.annotations.readOnlyHint, false);
    assert.equal(write.annotations.destructiveHint, true);
    const result = await client.callTool({ name: 'run_query', arguments: writeArguments });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(result.structuredContent.status, 'QUEUED');
    assert.equal(result.structuredContent.requestId, writeArguments.requestId);
    const submission = requests.find(({ method, path }) => method === 'POST' && path.startsWith('/api/queries'));
    assert.equal(submission.path, '/api/queries/single-statement');
    assert.equal(submission.idempotencyKey, writeArguments.requestId);
    assert.equal(submission.csrf, 'test-token');
    assert.deepEqual(submission.body, {
      datasourceId: 'analytics',
      credentialProfile: 'writer',
      sql: writeArguments.sql,
      justification: 'TEST-42',
    });
  } finally {
    await close();
  }
});

for (const writeFailure of ['unavailable', 'invalid-response']) {
  test(`MCP preserves the request ID after an unconfirmed write submission (${writeFailure})`, { timeout: 15_000 }, async () => {
    const { client, requests, close } = await connectFixture({ writeFailure });
    try {
      const { requestId: _, ...input } = writeArguments;
      const result = await client.callTool({ name: 'run_query', arguments: input });
      const submissions = requests.filter(({ path }) => path === '/api/queries/single-statement');
      assert.equal(submissions.length, 1);
      assert.match(submissions[0].idempotencyKey, /^[0-9a-f-]{36}$/);
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes(submissions[0].idempotencyKey));
      assert.match(result.content[0].text, /could not confirm submission/);
    } finally {
      await close();
    }
  });
}

test('MCP stops an expired or interrupted wait and leaves cancellation to the explicit tool', { timeout: 15_000 }, async () => {
  const { client, requests, statusRequests, close } = await connectFixture({ keepRunning: true, modern: true });
  try {
    const foreign = await client.callTool({ name: 'cancel_query', arguments: { executionId: 'other-execution' } });
    assert.equal(foreign.isError, true);
    assert.equal(requests.some(({ path }) => path.endsWith('/cancel')), false);

    const { structuredContent: { executionId } } = await client.callTool({
      name: 'run_query', arguments: writeArguments,
    });
    const current = await client.callTool({ name: 'get_query_status', arguments: { executionId } });
    assert.equal(current.structuredContent.status, 'RUNNING');
    const expired = await client.callTool({ name: 'wait_query', arguments: { executionId, timeoutMs: 100 } });
    assert.equal(expired.structuredContent.status, 'RUNNING');
    assert.equal(expired.structuredContent.waitTimedOut, true);

    const abort = new AbortController();
    const pollStarted = once(statusRequests, 'poll');
    const waiting = client.callTool({ name: 'wait_query', arguments: { executionId } }, { signal: abort.signal });
    await pollStarted;
    abort.abort();
    await assert.rejects(waiting, /aborted/i);
    assert.equal(requests.some(({ path }) => path.endsWith('/cancel')), false);

    const nextPoll = once(statusRequests, 'poll');
    const resumed = client.callTool({ name: 'wait_query', arguments: { executionId } });
    await nextPoll;
    const canceled = await client.callTool({ name: 'cancel_query', arguments: { executionId } });
    assert.equal(canceled.structuredContent.status, 'CANCELED');
    const final = await resumed;
    assert.equal(final.structuredContent.status, 'CANCELED');
    assert.equal(final.structuredContent.writeOutcomeUncertain, true);
    assert.equal(final.structuredContent.waitTimedOut, false);
    const cancels = requests.filter(({ path }) => path.endsWith('/cancel'));
    assert.equal(cancels.length, 1);
    assert.equal(cancels[0].csrf, 'test-token');
    assert.equal(cancels[0].cookie, 'SESSION=test-session');
  } finally {
    await close();
  }
});

async function connectFixture({
  deny = false,
  denyExport = false,
  wideSchema = false,
  modern = false,
  writeFailure,
  keepRunning = false,
  capped = false,
  profileNames,
  invalidResults = false,
} = {}) {
  const exportDirectory = await mkdtemp(join(tmpdir(), 'dwarvenpick-mcp-test-'));
  const requests = [];
  let statusChecks = 0;
  let canceled = false;
  const statusRequests = new EventEmitter();
  const api = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }
    requests.push({
      method: req.method,
      path: url.pathname,
      query: url.search,
      body: body ? JSON.parse(body) : undefined,
      cookie: req.headers.cookie,
      csrf: req.headers['x-test-csrf'],
      idempotencyKey: req.headers['idempotency-key'],
    });
    if (invalidResults && /\/(results|export\.csv)$/.test(url.pathname)) {
      res.setHeader('content-type', 'text/html');
      res.end('<html>Signed out</html>');
      return;
    }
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
      case '/api/datasources/profile-policies': {
        const after = url.searchParams.get('afterCredentialProfile') ?? '';
        const policies = (profileNames?.map((credentialProfile) => ({
          credentialProfile, readOnly: true, justificationMode: 'NONE', canExport: true,
        })) ?? [
          { credentialProfile: 'reader', readOnly: true, justificationMode: 'NONE', canExport: true },
          { credentialProfile: 'writer', readOnly: false, justificationMode: 'PROFILE_REQUIRED', maxRuntimeSeconds: 90 },
        ]).filter(({ credentialProfile }) => credentialProfile > after);
        const page = policies.slice(0, 12);
        response = {
          entries: page.map((policy) => ({ id: 'analytics', name: 'Analytics', engine: 'POSTGRESQL', policy })),
          nextCursor: policies.length > page.length
            ? { datasourceId: 'analytics', credentialProfile: page.at(-1).credentialProfile }
            : null,
        };
        break;
      }
      case '/api/datasources/analytics/schema-browser/profile':
        response = { schemas: [{
          schema: wideSchema ? 'x'.repeat(70_000) : 'public',
          tables: [{ table: 'orders', columns: [{ name: 'id' }] }],
        }] };
        break;
      case '/api/queries/read-only':
        res.statusCode = deny ? 403 : 200;
        response = deny ? { error: 'private database detail' } : { executionId: 'execution-1', status: 'QUEUED' };
        break;
      case '/api/queries/single-statement':
        if (writeFailure === 'unavailable') {
          res.statusCode = 503;
          response = { error: 'Unavailable' };
        } else {
          response = writeFailure === 'invalid-response' ? null : { executionId: 'execution-1', status: 'QUEUED' };
        }
        break;
      case '/api/queries/execution-1':
        statusChecks += 1;
        statusRequests.emit('poll');
        response = canceled
          ? { status: 'CANCELED', writeOutcomeUncertain: true }
          : { status: keepRunning || statusChecks === 1 ? 'RUNNING' : 'SUCCEEDED', rowCount: 2, maxExportRows: 5000, rowLimitReached: capped };
        break;
      case '/api/queries/execution-1/cancel':
        canceled = true;
        response = { executionId: 'execution-1', status: 'CANCELED' };
        break;
      case '/api/queries/execution-1/results': {
        const next = url.searchParams.get('pageToken') === 'next-page';
        response = {
          columns: [{ name: 'value', jdbcType: 'INTEGER' }],
          rows: [[next ? '2' : '1']],
          nextPageToken: next ? null : 'next-page',
          rowLimitReached: capped,
        };
        break;
      }
      case '/api/queries/execution-1/export.csv':
        if (denyExport) {
          res.statusCode = 403;
          response = { error: 'Export is not allowed by this profile.' };
          break;
        }
        res.setHeader('content-type', 'text/csv');
        res.end('value\n1\n2\n');
        return;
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
      DWARVENPICK_MCP_EXPORT_DIR: exportDirectory,
    },
  });
  const client = new Client(
    { name: 'dwarvenpick-test', version: '1.0.0' },
    { versionNegotiation: { mode: modern ? { pin: '2026-07-28' } : 'legacy' } },
  );
  const close = async () => {
    await client.close();
    await new Promise((resolve) => api.close(resolve));
    await rm(exportDirectory, { recursive: true, force: true });
  };
  try {
    await client.connect(transport);
    return { client, requests, statusRequests, exportDirectory, close };
  } catch (error) {
    await close();
    throw error;
  }
}
