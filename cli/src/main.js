import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { parseArgs, parseDurationMs, parsePositiveInteger, UsageError } from './args.js';
import { DwarvenpickClient } from './client.js';
import { formatConnections, formatCsvRow, formatTable, normalizeColumns } from './format.js';

const packageMetadata = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

export class QueryInterruptedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QueryInterruptedError';
    this.exitCode = 130;
  }
}

export async function main(argv = process.argv.slice(2), env = process.env, streams = process) {
  const parsed = parseArgs(argv);

  if (parsed.options.version || parsed.command === 'version') {
    streams.stdout.write(`${packageMetadata.version}\n`);
    return;
  }

  if (parsed.options.help || parsed.command === 'help') {
    streams.stdout.write(helpText());
    return;
  }

  const config = resolveConfig(parsed.options, env);
  const client = new DwarvenpickClient({ baseUrl: config.url });

  if (parsed.command === 'login') {
    const user = await authenticate(client, config);
    streams.stdout.write(`Authenticated as ${user.username} (${user.provider}).\n`);
    return;
  }

  if (parsed.command === 'connections') {
    await authenticate(client, config);
    const connections = await client.listConnections();
    await emit(formatConnections(connections, config.format), config.output, streams);
    return;
  }

  if (parsed.command === 'query') {
    await runQuery(client, parsed, config, streams);
    return;
  }

  throw new UsageError(`Unknown command '${parsed.command}'. Run dwarvenpick --help for usage.`);
}

export async function runQuery(client, parsed, config, streams = process) {
  await authenticate(client, config);

  const sql = await resolveSql(parsed.options, parsed.positional);
  const datasourceId = parsed.options.connection || parsed.options.datasource || config.connection;
  if (!datasourceId) {
    throw new UsageError('A connection is required. Use --connection or DWARVENPICK_CONNECTION.');
  }

  const submitResponse = await client.submitQuery({
    datasourceId,
    sql,
    credentialProfile: parsed.options['credential-profile'] || config.credentialProfile || null,
    justification: parsed.options.justification || config.justification || null,
    scriptMode: Boolean(parsed.options.script),
    stopOnError: !parsed.options['continue-on-error'],
    transactionMode: (parsed.options.transaction || 'AUTOCOMMIT').toUpperCase(),
  });

  if (!config.quiet) {
    streams.stderr.write(`Submitted query ${submitResponse.executionId} on ${submitResponse.datasourceId}.\n`);
  }

  const status = await waitForQuery(client, submitResponse.executionId, config, streams);
  if (status.status !== 'SUCCEEDED') {
    const details = status.errorSummary || status.message || status.status;
    throw new Error(`Query ${status.executionId} finished with ${status.status}: ${details}`);
  }

  const headers = !parsed.options['no-headers'];
  if (config.format === 'csv') {
    if (!config.quiet) {
      streams.stderr.write(`${csvExportStatusMessage(status)}\n`);
    }
    await streamCsvExport(client, submitResponse.executionId, { headers, outputPath: config.output }, streams);
  } else {
    await streamResults(
      client,
      submitResponse.executionId,
      {
        pageSize: config.pageSize,
        format: config.format,
        headers,
        outputPath: config.output,
      },
      streams,
    );
  }
}

export function resolveConfig(options, env) {
  return {
    url: options.url || env.DWARVENPICK_URL || 'http://localhost:3000',
    auth: (options.auth || env.DWARVENPICK_AUTH || 'auto').toLowerCase(),
    username: options.username || env.DWARVENPICK_USERNAME,
    password: options.password || env.DWARVENPICK_PASSWORD,
    connection: options.connection || env.DWARVENPICK_CONNECTION,
    credentialProfile: options['credential-profile'] || env.DWARVENPICK_CREDENTIAL_PROFILE,
    justification: options.justification || env.DWARVENPICK_JUSTIFICATION,
    format: (options.format || env.DWARVENPICK_FORMAT || 'table').toLowerCase(),
    output: options.output,
    pageSize: Math.min(parsePositiveInteger(options['page-size'], '--page-size', 500), 1000),
    pollIntervalMs: parseDurationMs(options['poll-interval'], '--poll-interval', 1_000),
    timeoutMs: parseDurationMs(options.timeout, '--timeout', 120_000),
    quiet: Boolean(options.quiet),
  };
}

export async function authenticate(client, config) {
  if (!config.username) {
    throw new UsageError('A username is required. Use --username or DWARVENPICK_USERNAME.');
  }
  if (!config.password) {
    throw new UsageError('A password is required. Use --password or DWARVENPICK_PASSWORD.');
  }
  const authMode = await client.resolveAuthMode(config.auth);
  return client.login({
    authMode,
    username: config.username,
    password: config.password,
  });
}

export async function resolveSql(options, positional) {
  if (options.sql) {
    return options.sql;
  }
  if (options.file) {
    return readFile(options.file, 'utf8');
  }
  if (positional.length > 0) {
    return positional.join(' ');
  }
  throw new UsageError('SQL is required. Use --sql, --file, or pass SQL as an argument.');
}

export async function waitForQuery(client, executionId, config, streams = process, signalTarget = process) {
  const deadline = Date.now() + config.timeoutMs;
  let interrupted = false;
  const onInterrupt = () => {
    interrupted = true;
  };

  signalTarget.once?.('SIGINT', onInterrupt);

  try {
    while (Date.now() <= deadline) {
      if (interrupted) {
        await requestBackendCancel(client, executionId, config, streams, 'interrupt');
        throw new QueryInterruptedError(`Interrupted while waiting for query ${executionId}; backend cancellation requested.`);
      }

      const status = await client.queryStatus(executionId);
      if (!['QUEUED', 'RUNNING'].includes(status.status)) {
        return status;
      }
      if (!config.quiet) {
        streams.stderr.write(`Query ${executionId} is ${status.status.toLowerCase()}...\n`);
      }
      await sleep(config.pollIntervalMs);
    }

    await requestBackendCancel(client, executionId, config, streams, 'timeout');
    throw new Error(`Timed out waiting for query ${executionId} after ${config.timeoutMs}ms; backend cancellation requested.`);
  } finally {
    signalTarget.off?.('SIGINT', onInterrupt);
  }
}

async function requestBackendCancel(client, executionId, config, streams, reason) {
  try {
    await client.cancelQuery(executionId);
    if (!config.quiet) {
      streams.stderr.write(`Requested backend cancellation for query ${executionId} after ${reason}.\n`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!config.quiet) {
      streams.stderr.write(`Failed to request backend cancellation for query ${executionId}: ${message}\n`);
    }
  }
}

export async function streamResults(client, executionId, options = {}, streams = process) {
  const {
    pageSize,
    format = 'table',
    headers = true,
    outputPath,
  } = options;

  if (!['table', 'json', 'csv'].includes(format)) {
    throw new Error(`Unsupported output format '${format}'. Use table, json, or csv.`);
  }

  await withOutputSink(outputPath, streams, async (sink) => {
    let columns = [];
    let pageToken = null;
    let wroteCsvHeaders = false;
    let wroteJsonOpening = false;
    let wroteJsonRow = false;
    let wroteTable = false;
    let rowNumber = 1;

    do {
      const page = await client.queryResults(executionId, { pageSize, pageToken });
      // The results API provides stable column metadata on the first page; later pages may omit it.
      if (page.columns && (page.columns.length > 0 || columns.length === 0)) {
        columns = normalizeColumns(page.columns);
      }
      const rows = page.rows || [];

      if (format === 'csv') {
        if (headers && !wroteCsvHeaders) {
          await writeToSink(sink, `${formatCsvRow(columns)}\n`);
          wroteCsvHeaders = true;
        }
        for (const row of rows) {
          await writeToSink(sink, `${formatCsvRow(row)}\n`);
        }
      } else if (format === 'json') {
        if (!wroteJsonOpening) {
          await writeJsonOpeningChunk(sink, columns);
          wroteJsonOpening = true;
        }
        for (const row of rows) {
          await writeToSink(sink, `${wroteJsonRow ? ',\n' : '\n'}    ${JSON.stringify(row)}`);
          wroteJsonRow = true;
        }
      } else {
        if (wroteTable && rows.length > 0) {
          await writeToSink(sink, '\n');
        }
        if (!wroteTable || rows.length > 0) {
          await writeToSink(sink, formatTable(columns, rows, { startRow: rowNumber }));
          wroteTable = true;
        }
        rowNumber += rows.length;
      }

      pageToken = page.nextPageToken;
    } while (pageToken);

    if (format === 'json') {
      if (!wroteJsonOpening) {
        await writeJsonOpeningChunk(sink, columns);
      }
      await writeToSink(sink, `${wroteJsonRow ? '\n' : ''}  ]\n}\n`);
    }
  });
}

export async function streamCsvExport(client, executionId, options = {}, streams = process) {
  const {
    headers = true,
    outputPath,
  } = options;

  await withOutputSink(outputPath, streams, async (sink) => {
    const response = await client.exportCsv(executionId, { headers });
    if (!response.body) {
      return;
    }
    const source =
      typeof response.body.getReader === 'function'
        ? Readable.fromWeb(response.body)
        : response.body;
    for await (const chunk of source) {
      await writeToSink(sink, chunk);
    }
  });
}

function csvExportStatusMessage(status) {
  const rowCount = Number.isInteger(status.rowCount) ? status.rowCount : 0;
  const maxExportRows =
    Number.isInteger(status.maxExportRows) && status.maxExportRows > 0
      ? status.maxExportRows
      : null;
  if (maxExportRows === null) {
    return `CSV export: ${rowCount.toLocaleString()} rows; server limit not reported, backend enforcement applies.`;
  }
  if (rowCount > maxExportRows) {
    return `CSV export: ${rowCount.toLocaleString()} rows exceeds the ${maxExportRows.toLocaleString()}-row server limit.`;
  }
  return `CSV export: ${rowCount.toLocaleString()} rows of ${maxExportRows.toLocaleString()} allowed.`;
}

function helpText() {
  return `dwarvenpick CLI ${packageMetadata.version}

Usage:
  dwarvenpick login [options]
  dwarvenpick connections [options]
  dwarvenpick query --connection <id> --sql <sql> [options]
  dwarvenpick run --connection <id> --file query.sql [options]

Auth options:
  --url <url>                 Base URL. Default: DWARVENPICK_URL or http://localhost:3000
  --auth <auto|local|ldap>    Password auth method. Default: DWARVENPICK_AUTH or auto
  -u, --username <username>   Username. Default: DWARVENPICK_USERNAME
  -p, --password <password>   Password. Default: DWARVENPICK_PASSWORD

Query options:
  -c, --connection <id>       Connection ID. Default: DWARVENPICK_CONNECTION
  --credential-profile <id>   Credential profile override
  --justification <text>      Write-access justification. Default: DWARVENPICK_JUSTIFICATION
  -q, --sql <sql>             SQL text
  -f, --file <path>           Read SQL from a file
  --script                    Run as a script
  --continue-on-error         Continue script execution after statement errors
  --transaction <mode>        AUTOCOMMIT or TRANSACTION
  --page-size <rows>          Results page size, max 1000. Default: 500
  --timeout <duration>        Wait timeout, for example 120s or 2m. Default: 120s
  --poll-interval <duration>  Poll interval. Default: 1s

Output options:
  --format <table|json|csv>   Output format. Default: table
  --no-headers                Omit CSV headers
  -o, --output <path>         Write output to a regular file
  --quiet                     Suppress progress messages
  -h, --help                  Show help
  -v, --version               Show version
`;
}

async function emit(content, outputPath, streams) {
  if (outputPath) {
    await writeFile(outputPath, content, 'utf8');
    return;
  }
  streams.stdout.write(content);
}

async function withOutputSink(outputPath, streams, callback) {
  if (!outputPath) {
    await callback(streams.stdout);
    return;
  }

  await requireRegularOutputPath(outputPath);
  const stagingDirectory = await mkdtemp(join(dirname(outputPath), '.dwarvenpick-export-'));
  const stagingPath = join(stagingDirectory, 'output');
  const outputStream = createWriteStream(stagingPath, { encoding: 'utf8', mode: 0o600 });
  const closed = new Promise((resolve) => outputStream.once('close', resolve));
  let rejectStreamError;
  const streamError = new Promise((_, reject) => {
    rejectStreamError = reject;
  });
  streamError.catch(() => {});
  const onStreamError = (error) => {
    rejectStreamError(error);
  };
  outputStream.once('error', onStreamError);

  try {
    await Promise.race([callback(outputStream), streamError]);
    outputStream.end();
    await Promise.race([finished(outputStream), streamError]);
    await closed;
    await requireRegularOutputPath(outputPath);
    await rename(stagingPath, outputPath);
  } finally {
    outputStream.destroy();
    await closed;
    outputStream.off('error', onStreamError);
    await rm(stagingDirectory, { force: true, recursive: true });
  }
}

async function requireRegularOutputPath(outputPath) {
  const target = await lstat(outputPath).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (target && !target.isFile()) {
    throw new UsageError('Output path must be a regular file. Use stdout for other destinations.');
  }
}

async function writeJsonOpeningChunk(sink, columns) {
  const columnsJson = JSON.stringify(columns, null, 2).replaceAll('\n', '\n  ');
  await writeToSink(sink, `{\n  "columns": ${columnsJson},\n  "rows": [`);
}

async function writeToSink(sink, content) {
  if (!content) {
    return;
  }
  const accepted = sink.write(content);
  if (accepted === false && typeof sink.once === 'function') {
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        sink.off?.('drain', onDrain);
        sink.off?.('error', onError);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };

      sink.once('drain', onDrain);
      sink.once('error', onError);
    });
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
