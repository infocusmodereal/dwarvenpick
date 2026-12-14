import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs, parseDurationMs, parsePositiveInteger, UsageError } from './args.js';
import { DwarvenpickClient } from './client.js';
import { formatConnections } from './format.js';
import { streamCsvExport, streamResults } from './query-output.js';
import { authenticate, waitForQuery } from './query-session.js';

export { streamCsvExport, streamResults } from './query-output.js';
export { authenticate, QueryInterruptedError, waitForQuery } from './query-session.js';

const packageMetadata = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const PARTIAL_RESULTS_EXIT_CODE = 3;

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
  if (parsed.command === 'mcp') {
    if (Object.hasOwn(parsed.options, 'password')) {
      throw new UsageError('Set DWARVENPICK_PASSWORD in the MCP process environment.');
    }
    const { startMcpServer } = await import('./mcp.js');
    startMcpServer(config, packageMetadata.version);
    return;
  }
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
  const { executionId } = submitResponse;

  if (!config.quiet) {
    streams.stderr.write(`Submitted query ${executionId} on ${submitResponse.datasourceId}.\n`);
  }

  const status = await waitForQuery(client, executionId, config, streams);
  if (status.status !== 'SUCCEEDED') {
    const details = status.errorSummary || status.message || status.status;
    throw new Error(`Query ${status.executionId} finished with ${status.status}: ${details}`);
  }

  const checkResultLimit = createResultLimitCheck(executionId, parsed.options['allow-partial'], streams.stderr);
  checkResultLimit(status);

  const headers = !parsed.options['no-headers'];
  if (config.format === 'csv') {
    if (typeof status.rowLimitReached !== 'boolean') {
      // The CSV response has no limit flag. Older responses may expose it only on the result page.
      checkResultLimit(await client.queryResults(executionId, { pageSize: 1 }));
    }
    if (!config.quiet) {
      streams.stderr.write(`${csvExportStatusMessage(status)}\n`);
    }
    await streamCsvExport(client, executionId, { headers, outputPath: config.output }, streams);
  } else {
    await streamResults(
      client,
      executionId,
      {
        pageSize: config.pageSize,
        format: config.format,
        headers,
        outputPath: config.output,
        checkResultLimit,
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
    mcpExportDirectory: env.DWARVENPICK_MCP_EXPORT_DIR,
    format: (options.format || env.DWARVENPICK_FORMAT || 'table').toLowerCase(),
    output: options.output,
    pageSize: Math.min(parsePositiveInteger(options['page-size'], '--page-size', 500), 1000),
    pollIntervalMs: parseDurationMs(options['poll-interval'], '--poll-interval', 1_000),
    timeoutMs: parseDurationMs(options.timeout, '--timeout', 120_000),
    quiet: Boolean(options.quiet),
  };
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

function createResultLimitCheck(executionId, allowPartial, stderr) {
  let warned = false;
  return ({ rowLimitReached }) => {
    if (rowLimitReached !== true || warned) return;

    const message = `Query ${executionId} succeeded. The server truncated its results.`;
    if (allowPartial !== true) {
      const error = new Error(
        `${message} Check Query History before retrying a write. Partial output requires --allow-partial.`,
      );
      error.exitCode = PARTIAL_RESULTS_EXIT_CODE;
      throw error;
    }

    stderr.write(`Warning: ${message}\n`);
    warned = true;
  };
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
  dwarvenpick mcp [--url <url>]  Start a local MCP stdio server using environment credentials.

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
  --allow-partial             Accept truncated query results and warn on stderr
  --no-headers                Omit CSV headers
  -o, --output <path>         Write output to a regular file
  --quiet                     Suppress progress messages
  -h, --help                  Show help
  -v, --version               Show version

Query exit status
  ${PARTIAL_RESULTS_EXIT_CODE}  The query succeeded and the CLI withheld truncated results.
     Treat this as terminal and skip automatic resubmission.
`;
}

async function emit(content, outputPath, streams) {
  if (outputPath) {
    await writeFile(outputPath, content, 'utf8');
    return;
  }
  streams.stdout.write(content);
}
