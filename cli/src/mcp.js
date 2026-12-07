import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import { UsageError } from './args.js';
import { DwarvenpickClient, HttpError, InvalidApiResponseError, ResponseTooLargeError } from './client.js';
import { streamCsvExport } from './query-output.js';
import { authenticate, isActiveQueryStatus } from './query-session.js';

const httpTimeoutMs = 15_000;
const maxResponseBytes = 4 * 1024 * 1024;
const maxToolResultBytes = 64 * 1024;
const maxTrackedExecutions = 128;
const pollIntervalMs = 500;
const maxWaitMs = 20_000;
const readOnlyAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const connectionId = z.string().min(1).max(256).regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/);
const objectName = z.string().min(1).max(512);
const credentialProfileInput = z.string().trim().min(1).max(512).describe('Profile name from list_connections.');
const executionIdInput = z.string().trim().min(1).max(128).describe('Execution ID returned by run_read_only_query or run_query.');
const queryStatusState = z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED']);
const submissionResponse = z.object({
  executionId: executionIdInput,
  status: queryStatusState,
  writeOutcomeUncertain: z.boolean().optional(),
});
const resultPageResponse = z.object({
  columns: z.array(z.object({ name: z.string(), jdbcType: z.string(), updateCount: z.boolean().optional() })),
  rows: z.array(z.array(z.string().nullable())),
  nextPageToken: z.string().min(1).nullable().optional(),
  rowLimitReached: z.boolean().optional(),
});
const queryInput = z.strictObject({
  connection: connectionId,
  credentialProfile: credentialProfileInput,
  sql: z.string().trim().min(1).max(32_768),
  defaultSchema: objectName.optional(),
  justification: z.string().trim().min(1).optional().describe('Change ticket or reason required by the selected profile.'),
  requestId: z.uuid().optional().describe('Reuse the original UUID and arguments to recover a submission.'),
});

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
          const requestError = error instanceof McpToolError && error.cause ? error.cause : error;
          if (authenticatedClient === clientPromise && requestError instanceof HttpError && requestError.status === 401) {
            authenticatedClient = undefined;
          }
          return toolError(error, signal);
        }
      },
    );
  };

  register(
    'list_connections',
    'List a page of authorized connections and credential profiles with permissions, justification rules and limits. Pass nextCursor back as cursor to continue.',
    z.strictObject({
      connection: connectionId.optional(),
      cursor: z.strictObject({
        datasourceId: connectionId,
        credentialProfile: credentialProfileInput,
      }).optional(),
    }),
    async (client, input) => {
      const { entries, nextCursor } = await client.listConnectionProfiles(input);
      const connections = new Map();
      for (const { id, name, engine, policy } of entries) {
        if (!connections.has(id)) {
          connections.set(id, { id, name, engine, credentialProfilePolicies: [] });
        }
        connections.get(id).credentialProfilePolicies.push(policy);
      }
      return { connections: [...connections.values()], nextCursor: nextCursor ?? null };
    },
  );

  register(
    'inspect_schema',
    'Browse schemas, tables or columns visible to the selected credential profile. Omit schema and table to list schemas.',
    z.strictObject({
      connection: connectionId,
      credentialProfile: credentialProfileInput,
      schema: objectName.optional(),
      table: objectName.optional(),
      search: z.string().trim().min(1).max(128).optional(),
    }).refine(({ schema, table, search }) => (!table || schema) && (!search || (!schema && !table)), {
      message: 'A table requires a schema. Use search as a separate scope.',
    }),
    (client, { connection, credentialProfile, schema, table, search }) => client.inspectSchema(connection, credentialProfile, {
      includeColumns: String(Boolean(table)),
      ...(search ? { search } : schema ? { schema, ...(table ? { table } : {}) } : { schemasOnly: 'true' }),
    }),
  );

  register(
    'run_read_only_query',
    'Submit one SQL statement under a read-only profile. Returns the execution ID and current status. Use wait_query and get_query_results to retrieve the outcome.',
    queryInput,
    (client, input) => runQuery(input, (request, key) => client.submitReadOnlyQuery(request, key)),
  );

  register(
    'run_query',
    'Submit one SQL statement with an explicit authorized profile. A write-capable profile can modify the database. Returns the execution ID and current status.',
    queryInput,
    (client, input) => runQuery(input, (request, key) => client.submitSingleStatement(request, key)),
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  );

  register(
    'get_query_status',
    'Check the current status of a query submitted in this MCP session.',
    z.strictObject({ executionId: executionIdInput }),
    (client, { executionId }, signal) => refreshStatus(client, executionId, sessionExecution(executionId), signal),
  );

  register(
    'wait_query',
    'Wait asynchronously for an execution to finish or until this wait expires. Use the same execution ID to wait again.',
    z.strictObject({
      executionId: executionIdInput,
      timeoutMs: z.number().int().min(1).max(maxWaitMs).default(10_000),
    }),
    (client, { executionId, timeoutMs }, signal) => waitQuery(client, executionId, timeoutMs, signal),
  );

  register(
    'cancel_query',
    'Request backend cancellation for an execution in this MCP session. Check the final status with wait_query.',
    z.strictObject({ executionId: executionIdInput }),
    async (client, { executionId }) => {
      sessionExecution(executionId);
      const response = await client.cancelQuery(executionId);
      return { executionId, status: queryStatusState.parse(response?.status) };
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  );

  register(
    'get_query_results',
    'Read a JSON page of stored results from this MCP session. Use nextPageToken from the previous result as pageToken.',
    z.strictObject({
      executionId: executionIdInput,
      pageToken: z.string().min(1).max(4096).optional(),
      pageSize: z.number().int().min(1).max(1000).default(25),
    }),
    (client, { executionId, pageToken, pageSize }, signal) => readPage(client, executionId, { pageToken, pageSize }, signal),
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
      const { rowCount, maxExportRows, rowLimitReached } = await successfulExecution(client, executionId, signal);
      const base = resolve(config.mcpExportDirectory || tmpdir());
      await mkdir(base, { recursive: true, mode: 0o700 });
      const directory = await mkdtemp(join(base, 'dwarvenpick-mcp-'));
      const outputPath = join(directory, 'results.csv');
      try {
        await streamCsvExport(client, executionId, { headers, spreadsheet, outputPath, signal });
        signal.throwIfAborted();
        return { executionId, format: 'csv', rowCount, rowLimitReached, path: outputPath, uri: pathToFileURL(outputPath).href };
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

  async function runQuery({ connection, credentialProfile, sql, defaultSchema, justification, requestId = randomUUID() }, submit) {
    const { executionId, status, writeOutcomeUncertain } = await submitExecution(submit, {
      datasourceId: connection,
      credentialProfile,
      sql,
      defaultSchema,
      justification: justification ?? config.justification,
    }, requestId);
    const accepted = { executionId, status, writeOutcomeUncertain: Boolean(writeOutcomeUncertain) };
    if (!executions.has(executionId)) {
      executions.set(executionId, { latest: accepted });
      if (executions.size > maxTrackedExecutions) {
        executions.delete(executions.keys().next().value);
      }
    }
    return { ...accepted, requestId };
  }

  async function refreshStatus(client, executionId, execution, signal) {
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(httpTimeoutMs)]);
    const status = await client.queryStatus(executionId, { signal: requestSignal });
    const snapshot = {
      executionId,
      status: queryStatusState.parse(status?.status),
      credentialProfile: status.credentialProfile,
      submittedAt: status.submittedAt,
      startedAt: status.startedAt,
      completedAt: status.completedAt,
      rowCount: status.rowCount,
      rowLimitReached: Boolean(status.rowLimitReached),
      maxRowsPerQuery: status.maxRowsPerQuery,
      maxRuntimeSeconds: status.maxRuntimeSeconds,
      maxExportRows: status.maxExportRows,
      writeOutcomeUncertain: Boolean(status.writeOutcomeUncertain),
    };
    // Another caller may have observed a terminal state while this poll was in flight.
    if (isActiveQueryStatus(execution.latest.status) || !isActiveQueryStatus(snapshot.status)) {
      execution.latest = snapshot;
    }
    return execution.latest;
  }

  async function waitQuery(client, executionId, timeoutMs, signal) {
    const execution = sessionExecution(executionId);
    const deadline = AbortSignal.timeout(timeoutMs);
    const waitSignal = AbortSignal.any([signal, deadline]);
    try {
      while (true) {
        const snapshot = await refreshStatus(client, executionId, execution, waitSignal);
        if (!isActiveQueryStatus(snapshot.status)) {
          return { ...snapshot, waitTimedOut: false };
        }
        await delay(pollIntervalMs, undefined, { signal: waitSignal });
      }
    } catch (error) {
      signal.throwIfAborted();
      if (deadline.aborted && (error === deadline.reason || error.cause === deadline.reason)) {
        return { ...execution.latest, waitTimedOut: isActiveQueryStatus(execution.latest.status) };
      }
      throw error;
    }
  }

  async function successfulExecution(client, executionId, signal) {
    const execution = sessionExecution(executionId);
    const snapshot = execution.latest.status === 'SUCCEEDED' && execution.latest.rowCount !== undefined
      ? execution.latest
      : await refreshStatus(client, executionId, execution, signal);
    if (snapshot.status !== 'SUCCEEDED') {
      const uncertainty = snapshot.writeOutcomeUncertain ? ' The write outcome is uncertain.' : '';
      throw new McpToolError(`Execution ${executionId} has status ${snapshot.status}.${uncertainty} Check get_query_status or wait_query.`);
    }
    return snapshot;
  }

  function sessionExecution(executionId) {
    const execution = executions.get(executionId);
    if (!execution) {
      throw new McpToolError('Use a recent execution ID returned by run_read_only_query or run_query in this MCP session.');
    }
    return execution;
  }

  async function readPage(client, executionId, options, signal) {
    const { rowCount } = await successfulExecution(client, executionId, signal);
    try {
      const parsed = resultPageResponse.safeParse(await client.queryResults(executionId, options));
      if (!parsed.success) {
        throw new InvalidApiResponseError('Dwarvenpick did not return a valid results page.');
      }
      const page = parsed.data;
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

async function submitExecution(submit, request, requestId) {
  try {
    return submissionResponse.parse(await submit(request, requestId));
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 409) {
        throw new McpToolError(
          `Request ${requestId} is already bound to an execution. Check Query History before starting another execution.`,
        );
      }
      if (error.status < 500 && ![408, 499].includes(error.status)) throw error;
    }
    throw new McpToolError(
      `Dwarvenpick could not confirm submission of request ${requestId}. Check Query History. To recover the same execution, reuse this requestId and the original arguments.`,
      { cause: error },
    );
  }
}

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
  if (error instanceof McpToolError || error instanceof UsageError || error instanceof InvalidApiResponseError) {
    text = error.message;
  } else if (signal.aborted) {
    text = 'The request was canceled.';
  } else if (error instanceof ResponseTooLargeError) {
    text = 'The result exceeds the MCP response limit. Narrow the metadata scope or select fewer rows and columns.';
  } else if (error instanceof HttpError) {
    text = {
      400: 'Dwarvenpick rejected the request. Check the arguments and any profile justification requirements.',
      401: 'Dwarvenpick authentication failed or expired. Check the configured credentials.',
      403: 'Dwarvenpick denied the request. Check connection access and the selected credential profile.',
      404: 'The connection or endpoint was not found. Profile-aware MCP tools require Dwarvenpick v0.53.0 or later.',
      409: 'The query results are unavailable. Check get_query_status or Dwarvenpick Query History.',
      410: 'The stored query results expired. Check the execution in Dwarvenpick Query History.',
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
