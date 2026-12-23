import { AmqpMessageBusAdapter } from '../../libs/common/dist/index.js';
import { Pool } from 'pg';
import { ProcessImportUseCase } from '../../apps/processing-service/dist/application/process-import.use-case.js';
import { ParserRegistry } from '../../apps/processing-service/dist/infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from '../../apps/processing-service/dist/infrastructure/postgres/batch-writer.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/dist/infrastructure/postgres/processing-job.repository.js';
import { S3ObjectReader } from '../../apps/processing-service/dist/infrastructure/s3/object-reader.js';
import { ProcessCommandConsumer } from '../../apps/processing-service/dist/interface/consumers/process-command.consumer.js';

const config = JSON.parse(process.env.LEASE_CRASH_TEST_CONFIG);
const pool = new Pool(config.database);
const bus = new AmqpMessageBusAdapter({ url: config.broker });
const reader = new S3ObjectReader(config.storage);
const postgresWriter = new PostgresBatchWriter(pool);

let batches = 0;
const batchWriter = {
  async writeBatch(input) {
    const committed = await postgresWriter.writeBatch(input);
    batches += 1;
    if (batches === 2) {
      process.send?.('checkpoint committed');
      // Keep the delivery unacknowledged while the parent terminates this process.
      await new Promise(() => undefined);
    }
    return committed;
  },
};

const useCase = new ProcessImportUseCase(
  new PostgresProcessingJobRepository(pool),
  batchWriter,
  reader,
  new ParserRegistry(),
  { batchSize: 3, leaseDurationMs: config.leaseDurationMs },
);
await bus.assertTopology();
await new ProcessCommandConsumer(bus, useCase, {
  workerId: 'crash-worker',
  prefetch: 1,
  shouldStop: () => false,
}).start();
process.send?.('worker ready');
