import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import { UsageError } from './args.js';
import { DwarvenpickClient, HttpError, ResponseTooLargeError } from './client.js';
import { streamCsvExport } from './query-output.js';
import { authenticate, QueryInterruptedError, waitForQuery } from './query-session.js';

const httpTimeoutMs = 15_000;
const maxResponseBytes = 4 * 1024 * 1024;
const maxToolResultBytes = 64 * 1024;
const maxTrackedExecutions = 128;
const readOnlyAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const connectionId = z.string().min(1).max(256).regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/);
const objectName = z.string().min(1).max(512);
const executionIdInput = z.string().min(1).max(128).describe('Execution ID returned by run_read_only_query.');

export function startMcpServer(config, version) {
  if (!config.username || !config.password) {
    throw new UsageError('Set DWARVENPICK_USERNAME and DWARVENPICK_PASSWORD in the MCP process environment.');
  }
  const url = validateMcpUrl(config.url);
  serveStdio(() => createServer({ ...config, url }, version));
}

function createServer(config, version) {
  const server = new McpServer({ name: 'dwarvenpick', version }, { capabilities: { tools: {} } });
  const executions = new Map();
  let authenticatedClient;

  const register = (name, description, inputSchema, callback, annotations = readOnlyAnnotations) => {
    server.registerTool(
      name,
      { description, inputSchema, annotations },
      async (input, { mcpReq: { signal } }) => {
        let clientPromise;
        try {
          signal.throwIfAborted();
          clientPromise = authenticatedClient ??= login();
          const client = await clientPromise;
          signal.throwIfAborted();
          return result(await callback(client, input, signal));
        } catch (error) {
          if (authenticatedClient === clientPromise && error instanceof HttpError && error.status === 401) {
            authenticatedClient = undefined;
          }
          return toolError(error, signal);
        }
      },
    );
  };

  register(
    'list_connections',
    'List the connections available to the signed-in Dwarvenpick account and their eligible read-only query profiles.',
    z.strictObject({}),
    async (client) => ({
      connections: (await client.listConnections()).map(({ id, name, engine, credentialProfilePolicies }) => ({
        id,
        name,
        engine,
        readOnlyProfiles: (credentialProfilePolicies ?? [])
          .filter(({ readOnly }) => readOnly === true)
          .map(({ credentialProfile, justificationMode, canExport }) => ({ credentialProfile, justificationMode, canExport })),
      })),
    }),
  );

  register(
    'inspect_schema',
    'Browse schemas, tables or columns visible in Dwarvenpick. Omit schema and table to list schemas.',
    z.strictObject({
      connection: connectionId,
      schema: objectName.optional(),
      table: objectName.optional(),
      search: z.string().trim().min(1).max(128).optional(),
    }).refine(({ schema, table, search }) => (!table || schema) && (!search || (!schema && !table)), {
      message: 'A table requires a schema. Use search as a separate scope.',
    }),
    (client, { connection, schema, table, search }) => client.inspectSchema(connection, {
      includeColumns: String(Boolean(table)),
      ...(search ? { search } : schema ? { schema, ...(table ? { table } : {}) } : { schemasOnly: 'true' }),
    }),
  );

  register(
    'run_read_only_query',
    'Run one SQL statement with a read-only profile from list_connections. Execution follows the profile limits. Returns a preview, execution ID and next-page token.',
    z.strictObject({
      connection: connectionId,
      credentialProfile: z.string().trim().min(1).max(256),
      sql: z.string().trim().min(1).max(32_768),
      defaultSchema: objectName.optional(),
      limit: z.number().int().min(1).max(100).default(25),
    }),
    async (client, { connection, credentialProfile, sql, defaultSchema, limit }, signal) => {
      const { executionId } = await client.submitReadOnlyQuery({
        datasourceId: connection,
        credentialProfile,
        sql,
        defaultSchema,
        justification: config.justification,
      });
      const status = await waitForQuery(client, executionId, {
        quiet: true,
        pollIntervalMs: 500,
        signal,
      });
      if (status.status !== 'SUCCEEDED') {
        throw new McpToolError(`Query finished with status ${status.status}. See execution ${executionId} in Dwarvenpick Query History.`);
      }
      signal.throwIfAborted();
      executions.set(executionId, { rowCount: status.rowCount, maxExportRows: status.maxExportRows });
      if (executions.size > maxTrackedExecutions) {
        executions.delete(executions.keys().next().value);
      }
      return readPage(client, executionId, { pageSize: limit });
    },
  );

  register(
    'get_query_results',
    'Read a JSON page of stored results from this MCP session. Use nextPageToken from the previous result as pageToken.',
    z.strictObject({
      executionId: executionIdInput,
      pageToken: z.string().min(1).max(4096).optional(),
      pageSize: z.number().int().min(1).max(1000).default(25),
    }),
    (client, { executionId, pageToken, pageSize }) => readPage(client, executionId, { pageToken, pageSize }),
  );

  register(
    'export_query_results',
    'Save a CSV export from this MCP session to a new local file. Dwarvenpick checks export permission and enforces its row limit.',
    z.strictObject({
      executionId: executionIdInput,
      headers: z.boolean().default(true),
      spreadsheet: z.boolean().default(false).describe('Protect formula-like values when opening the CSV in a spreadsheet.'),
    }),
    async (client, { executionId, headers, spreadsheet }, signal) => {
      const { rowCount, maxExportRows } = sessionExecution(executionId);
      const base = resolve(config.mcpExportDirectory || tmpdir());
      await mkdir(base, { recursive: true, mode: 0o700 });
      const directory = await mkdtemp(join(base, 'dwarvenpick-mcp-'));
      const outputPath = join(directory, 'results.csv');
      try {
        await streamCsvExport(client, executionId, { headers, spreadsheet, outputPath, signal });
        signal.throwIfAborted();
        return { executionId, format: 'csv', rowCount, path: outputPath, uri: pathToFileURL(outputPath).href };
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        if (error instanceof HttpError && error.status === 400 && maxExportRows > 0 && rowCount > maxExportRows) {
          throw new McpToolError(`The query returned ${rowCount} rows. Dwarvenpick allows at most ${maxExportRows} rows in a CSV export.`);
        }
        throw error;
      }
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: true },
  );

  function sessionExecution(executionId) {
    const execution = executions.get(executionId);
    if (!execution) {
      throw new McpToolError('Use a recent execution ID returned by run_read_only_query in this MCP session.');
    }
    return execution;
  }

  async function readPage(client, executionId, options) {
    const { rowCount } = sessionExecution(executionId);
    try {
      const page = await client.queryResults(executionId, options);
      return {
        executionId,
        rowCount,
        columns: page.columns,
        rows: page.rows,
        nextPageToken: page.nextPageToken ?? null,
        rowLimitReached: Boolean(page.rowLimitReached),
        truncated: Boolean(page.nextPageToken || page.rowLimitReached),
      };
    } catch (error) {
      if (error instanceof ResponseTooLargeError) {
        throw pageTooLarge(executionId);
      }
      throw error;
    }
  }

  async function login() {
    const client = new DwarvenpickClient({
      baseUrl: config.url,
      maxResponseBytes,
      fetchImpl: (url, options) => fetch(url, {
        ...options,
        redirect: 'error',
        signal: options.signal ?? AbortSignal.timeout(httpTimeoutMs),
      }),
    });
    try {
      await authenticate(client, config);
      return client;
    } catch (error) {
      authenticatedClient = undefined;
      throw error;
    }
  }

  return server;
}

class McpToolError extends Error {}

function pageTooLarge(executionId) {
  return new McpToolError(`Results for ${executionId} exceed the MCP response limit. Use get_query_results with a smaller pageSize or request a CSV export.`);
}

function result(data) {
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > maxToolResultBytes) {
    if (data.executionId && Array.isArray(data.rows)) {
      throw pageTooLarge(data.executionId);
    }
    throw new ResponseTooLargeError();
  }
  return { structuredContent: data, content: [{ type: 'text', text: json }] };
}

function toolError(error, signal) {
  let text = 'Dwarvenpick could not complete the request. Check the configured URL and application availability.';
  if (signal.aborted || error instanceof QueryInterruptedError) {
    text = 'The request was canceled.';
  } else if (error instanceof McpToolError || error instanceof UsageError) {
    text = error.message;
  } else if (error instanceof ResponseTooLargeError) {
    text = 'The result exceeds the MCP response limit. Narrow the metadata scope or select fewer rows and columns.';
  } else if (error instanceof HttpError) {
    text = {
      400: 'Dwarvenpick rejected the request. Check the arguments and any profile justification requirements.',
      401: 'Dwarvenpick authentication failed or expired. Check the configured credentials.',
      403: 'Dwarvenpick denied the request. Check connection access and the effective read-only profile.',
      404: 'The connection or endpoint was not found. Read-only query execution requires Dwarvenpick v0.53.0 or later.',
      409: 'The query results are unavailable. Check the execution in Dwarvenpick Query History.',
      410: 'The stored query results expired. Run the query again.',
      423: 'The connection is paused in Dwarvenpick.',
      429: 'Dwarvenpick query concurrency limit reached. Wait for running queries to complete.',
    }[error.status] ?? `Dwarvenpick returned HTTP ${error.status}.`;
  }
  return { isError: true, content: [{ type: 'text', text }] };
}

function validateMcpUrl(value) {
  const error = new UsageError('Set DWARVENPICK_URL to an HTTPS Dwarvenpick URL or an HTTP loopback URL.');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw error;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const allowedProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && loopback);
  if (!allowedProtocol || url.username || url.password || url.search || url.hash) {
    throw error;
  }
  return url.href;
}
