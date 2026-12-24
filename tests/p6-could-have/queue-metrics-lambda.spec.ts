import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LAMBDA_MODULE_URL = pathToFileURL(
  path.join(REPO_ROOT, 'infra/terraform/modules/aws_queue_metrics/lambda/index.mjs'),
).href;

interface LambdaExports {
  fetchQueueReadyCount(opts: {
    consoleUrl: string;
    queueName: string;
    username: string;
    password: string;
    fetchImpl?: typeof fetch;
  }): Promise<number>;
  collectAndPublishQueueMetrics(opts: {
    envName: string;
    consoleUrl: string;
    mqSecretArn: string;
    namespace?: string;
    commandsQueue?: string;
    dlqQueue?: string;
    secretsClient: { send(cmd: unknown): Promise<{ SecretString?: string }> };
    cloudWatchClient: { send(cmd: unknown): Promise<unknown> };
    createGetSecretCommand?: (input: unknown) => unknown;
    createPutMetricCommand?: (input: unknown) => unknown;
    fetchImpl?: typeof fetch;
  }): Promise<{
    queueReady: number;
    dlqReady: number;
    namespace: string;
    envName: string;
  }>;
}

describe('P6-02 aws_queue_metrics Lambda Handler (AC-3)', () => {
  let lambdaMod: LambdaExports;

  beforeAll(async () => {
    lambdaMod = (await import(LAMBDA_MODULE_URL)) as LambdaExports;
  });

  it('AC-3: queries RabbitMQ Management API for import.commands.q & import.commands.dlq and publishes QueueReady & DlqReady metrics', async () => {
    const requestedUrls: string[] = [];
    const authHeaders: string[] = [];
    const sentCloudWatchCommands: unknown[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.['Authorization']) {
        authHeaders.push(headers['Authorization']);
      }

      if (url.endsWith('/api/queues/%2F/import.commands.q')) {
        return new Response(JSON.stringify({ messages_ready: 17 }), { status: 200 });
      }
      if (url.endsWith('/api/queues/%2F/import.commands.dlq')) {
        return new Response(JSON.stringify({ messages_ready: 2 }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const result = await lambdaMod.collectAndPublishQueueMetrics({
      envName: 'production',
      consoleUrl: 'https://b-12345.mq.ap-southeast-1.amazonaws.com',
      mqSecretArn:
        'arn:aws:secretsmanager:ap-southeast-1:123456789012:secret:production/bankrec/mq',
      secretsClient: {
        send: async () => ({
          SecretString: JSON.stringify({ username: 'app', password: 'super-secret-mq-password' }),
        }),
      },
      cloudWatchClient: {
        send: async (cmd) => {
          sentCloudWatchCommands.push(cmd);
          return {};
        },
      },
      createGetSecretCommand: (input) => ({ input }),
      createPutMetricCommand: (input) => ({ input }),
      fetchImpl: mockFetch,
    });

    expect(result).toEqual({
      queueReady: 17,
      dlqReady: 2,
      namespace: 'BankRec/RabbitMQ',
      envName: 'production',
    });

    expect(requestedUrls).toEqual([
      'https://b-12345.mq.ap-southeast-1.amazonaws.com/api/queues/%2F/import.commands.q',
      'https://b-12345.mq.ap-southeast-1.amazonaws.com/api/queues/%2F/import.commands.dlq',
    ]);
    expect(authHeaders).toHaveLength(2);
    expect(authHeaders[0]).toBe(
      `Basic ${Buffer.from('app:super-secret-mq-password', 'utf8').toString('base64')}`,
    );

    expect(sentCloudWatchCommands).toHaveLength(1);
    const putCmd = sentCloudWatchCommands[0] as {
      input?: {
        Namespace?: string;
        MetricData?: Array<{
          MetricName: string;
          Value: number;
          Unit: string;
          Dimensions: Array<{ Name: string; Value: string }>;
        }>;
      };
    };
    expect(putCmd.input?.Namespace).toBe('BankRec/RabbitMQ');
    expect(putCmd.input?.MetricData).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          MetricName: 'QueueReady',
          Value: 17,
          Unit: 'Count',
          Dimensions: [{ Name: 'Environment', Value: 'production' }],
        }),
        expect.objectContaining({
          MetricName: 'DlqReady',
          Value: 2,
          Unit: 'Count',
          Dimensions: [{ Name: 'Environment', Value: 'production' }],
        }),
      ]),
    );
  });

  it('AC-3: returns 0 for undeclared (404) queues and throws sanitized errors on non-2xx or insecure HTTP URLs without leaking credentials', async () => {
    const depth404 = await lambdaMod.fetchQueueReadyCount({
      consoleUrl: 'https://broker.internal',
      queueName: 'import.commands.dlq',
      username: 'app',
      password: 'top-secret-password',
      fetchImpl: async () => new Response('not found', { status: 404 }),
    });
    expect(depth404).toBe(0);

    await expect(
      lambdaMod.fetchQueueReadyCount({
        consoleUrl: 'http://insecure-broker.internal',
        queueName: 'import.commands.q',
        username: 'app',
        password: 'top-secret-password',
      }),
    ).rejects.toThrow('MQ_CONSOLE_URL must be an HTTPS URL');

    let caughtMessage = '';
    try {
      await lambdaMod.fetchQueueReadyCount({
        consoleUrl: 'https://broker.internal',
        queueName: 'import.commands.q',
        username: 'app',
        password: 'top-secret-password',
        fetchImpl: async () => new Response('Unauthorized', { status: 503 }),
      });
    } catch (err: unknown) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }
    expect(caughtMessage).toContain('HTTP 503');
    expect(caughtMessage).not.toContain('top-secret-password');
  });
});
