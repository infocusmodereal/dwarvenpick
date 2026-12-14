import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { UsageError } from './args.js';
import { formatCsvRow, formatTable, normalizeColumns } from './format.js';

export async function streamResults(client, executionId, options = {}, streams = process) {
  const {
    pageSize,
    format = 'table',
    headers = true,
    outputPath,
    checkResultLimit,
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
      checkResultLimit?.(page);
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
    spreadsheet,
    signal,
  } = options;

  await withOutputSink(outputPath, streams, async (sink) => {
    signal?.throwIfAborted();
    const response = await client.exportCsv(executionId, {
      headers,
      ...(spreadsheet && { spreadsheet }),
      ...(signal && { signal }),
    });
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
