import { UsageError } from './args.js';

export class QueryInterruptedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QueryInterruptedError';
    this.exitCode = 130;
  }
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

export function isActiveQueryStatus(status) {
  return status === 'QUEUED' || status === 'RUNNING';
}

export async function waitForQuery(client, executionId, config, streams = process, signalTarget = process) {
  const deadline = config.timeoutMs === undefined ? Infinity : Date.now() + config.timeoutMs;
  let interrupted = false;
  const onInterrupt = () => {
    interrupted = true;
  };

  signalTarget.once?.('SIGINT', onInterrupt);

  try {
    while (Date.now() <= deadline) {
      if (interrupted || config.signal?.aborted) {
        await requestBackendCancel(client, executionId, config, streams, 'interrupt');
        throw new QueryInterruptedError(`Interrupted while waiting for query ${executionId}; backend cancellation requested.`);
      }

      const status = await client.queryStatus(executionId);
      if (!isActiveQueryStatus(status.status)) {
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

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
