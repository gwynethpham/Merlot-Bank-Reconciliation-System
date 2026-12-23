const DEFAULT_NAMESPACE = 'BankRec/RabbitMQ';
const DEFAULT_COMMANDS_QUEUE = 'import.commands.q';
const DEFAULT_DLQ_QUEUE = 'import.commands.dlq';

/**
 * Queries the Amazon MQ RabbitMQ 4.2 Management HTTP API for a queue's ready depth.
 * Credentials are sent only in the HTTPS Basic Authorization header and never logged.
 */
export async function fetchQueueReadyCount({
  consoleUrl,
  queueName,
  username,
  password,
  fetchImpl = fetch,
}) {
  if (!consoleUrl || !consoleUrl.startsWith('https://')) {
    throw new Error('MQ_CONSOLE_URL must be an HTTPS URL');
  }
  const baseUrl = consoleUrl.replace(/\/+$/, '');
  const encodedQueue = encodeURIComponent(queueName);
  const endpoint = `${baseUrl}/api/queues/%2F/${encodedQueue}`;
  const auth = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');

  const response = await fetchImpl(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status === 404) {
    // Queue has not been declared yet by applications (§10.5); treat depth as 0.
    return 0;
  }

  if (!response.ok) {
    throw new Error(
      `RabbitMQ management API returned HTTP ${response.status} for queue ${queueName}`,
    );
  }

  const body = await response.json();
  const ready = body?.messages_ready;
  if (typeof ready !== 'number' || !Number.isFinite(ready) || ready < 0) {
    throw new Error(
      `Invalid messages_ready value in RabbitMQ management response for queue ${queueName}`,
    );
  }
  return ready;
}

/**
 * Fetches RabbitMQ credentials from Secrets Manager, reads ready depth for the command
 * and dead-letter queues, and publishes QueueReady & DlqReady custom CloudWatch metrics.
 */
export async function collectAndPublishQueueMetrics({
  envName,
  consoleUrl,
  mqSecretArn,
  namespace = DEFAULT_NAMESPACE,
  commandsQueue = DEFAULT_COMMANDS_QUEUE,
  dlqQueue = DEFAULT_DLQ_QUEUE,
  secretsClient,
  cloudWatchClient,
  createGetSecretCommand,
  createPutMetricCommand,
  fetchImpl = fetch,
}) {
  if (!envName || !mqSecretArn) {
    throw new Error('ENV_NAME and MQ_SECRET_ARN are required');
  }

  let resolvedSecretsClient = secretsClient;
  let buildGetSecret = createGetSecretCommand;
  if (!resolvedSecretsClient || !buildGetSecret) {
    const smMod = await import('@aws-sdk/client-secrets-manager');
    resolvedSecretsClient = resolvedSecretsClient ?? new smMod.SecretsManagerClient({});
    buildGetSecret = buildGetSecret ?? ((input) => new smMod.GetSecretValueCommand(input));
  }

  let resolvedCloudWatchClient = cloudWatchClient;
  let buildPutMetric = createPutMetricCommand;
  if (!resolvedCloudWatchClient || !buildPutMetric) {
    const cwMod = await import('@aws-sdk/client-cloudwatch');
    resolvedCloudWatchClient = resolvedCloudWatchClient ?? new cwMod.CloudWatchClient({});
    buildPutMetric = buildPutMetric ?? ((input) => new cwMod.PutMetricDataCommand(input));
  }

  const secretResponse = await resolvedSecretsClient.send(
    buildGetSecret({ SecretId: mqSecretArn }),
  );
  if (!secretResponse.SecretString) {
    throw new Error('Secrets Manager returned an empty MQ secret payload');
  }

  const parsed = JSON.parse(secretResponse.SecretString);
  const username = parsed?.username;
  const password = parsed?.password;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    throw new Error('MQ secret JSON must include non-empty username and password fields');
  }

  const [queueReady, dlqReady] = await Promise.all([
    fetchQueueReadyCount({
      consoleUrl,
      queueName: commandsQueue,
      username,
      password,
      fetchImpl,
    }),
    fetchQueueReadyCount({
      consoleUrl,
      queueName: dlqQueue,
      username,
      password,
      fetchImpl,
    }),
  ]);

  const timestamp = new Date();
  await resolvedCloudWatchClient.send(
    buildPutMetric({
      Namespace: namespace,
      MetricData: [
        {
          MetricName: 'QueueReady',
          Dimensions: [{ Name: 'Environment', Value: envName }],
          Timestamp: timestamp,
          Value: queueReady,
          Unit: 'Count',
        },
        {
          MetricName: 'DlqReady',
          Dimensions: [{ Name: 'Environment', Value: envName }],
          Timestamp: timestamp,
          Value: dlqReady,
          Unit: 'Count',
        },
      ],
    }),
  );

  return { queueReady, dlqReady, namespace, envName };
}

export async function handler() {
  return collectAndPublishQueueMetrics({
    envName: process.env.ENV_NAME,
    consoleUrl: process.env.MQ_CONSOLE_URL,
    mqSecretArn: process.env.MQ_SECRET_ARN,
    namespace: process.env.METRIC_NAMESPACE || DEFAULT_NAMESPACE,
    commandsQueue: process.env.COMMANDS_QUEUE || DEFAULT_COMMANDS_QUEUE,
    dlqQueue: process.env.DLQ_QUEUE || DEFAULT_DLQ_QUEUE,
  });
}
