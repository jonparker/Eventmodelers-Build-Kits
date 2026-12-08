import type { PongoFilter } from '@event-driven-io/pongo';
import { env } from 'cloudflare:workers';
import { pongoDb } from './pongo';
import { sliceTodoProcessors } from './slices';

// A worker automation reads its todo-list read model and fires its command once
// per open item. The command's own event closes the item: the todo list's inline
// projection removes it in the same D1 transaction that records the event, so a
// finished item is never picked up again.
export type TodoProcessor<Item extends { _id: string } = { _id: string }> = {
  // Unique kebab-case id, e.g. 'publish-cart-automation'.
  name: string;
  // The todo-list read model's Pongo collection name.
  todoList: string;
  // Fires the automation's command for one open item. Must be idempotent: an
  // item can be handled twice (overlapping or duplicated cron runs).
  handle: (item: Item) => Promise<unknown>;
  // Only the items matching this Pongo filter are work to do (default: every
  // item on the list). Use it when a field says whether an item is actionable,
  // so items that are not never fill the batch. A function gets the run's time,
  // for time-based lists (e.g. items whose dueAt has passed).
  filter?: PongoFilter<Item> | ((now: Date) => PongoFilter<Item>);
  // Run only every N minutes on the Cron Trigger (default: every run).
  everyMinutes?: number;
};

export type TodoProcessorReport = { name: string; handled: number; failed: string[] };

type Failure = { item_id: string; attempts: number };

const FAILURES_TABLE = 'emt_todo_failures';

// A failing item stays open on its todo list. It is retried with a growing delay
// (1, 2, 4 ... 60 minutes) and left out of the batch until then, so an item that
// keeps failing never stops the rest of the list from being processed.
const retryDelayMinutes = (attempts: number) => Math.min(2 ** (attempts - 1), 60);

let failuresTableReady: Promise<unknown> | undefined;

const ensureFailuresTable = () =>
  (failuresTableReady ??= env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS ${FAILURES_TABLE} (
      processor TEXT NOT NULL,
      item_id TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      retry_at INTEGER NOT NULL,
      last_error TEXT,
      PRIMARY KEY (processor, item_id)
    )`,
  )
    .run()
    .catch((error: unknown) => {
      failuresTableReady = undefined;
      throw error;
    }));

const batchSize = () => {
  const configured = Number((env as { TODO_BATCH_SIZE?: string }).TODO_BATCH_SIZE);
  return Number.isInteger(configured) && configured > 0 ? configured : 7;
};

const isDue = (processor: TodoProcessor, scheduledTime?: number) =>
  scheduledTime === undefined ||
  !processor.everyMinutes ||
  Math.floor(scheduledTime / 60_000) % processor.everyMinutes === 0;

// Runs every registered todo processor once. `scheduledTime` is the Cron
// Trigger's time; leave it out to run every processor now (POST /_system/processors).
// The batch size (TODO_BATCH_SIZE, default 7) is the total number of items per run,
// shared between the processors: each item costs about 6 D1 queries, and the free
// plan allows 50 per invocation. Items left over are handled on the next run.
export const runTodoProcessors = async (scheduledTime?: number): Promise<TodoProcessorReport[]> => {
  const due = sliceTodoProcessors.filter((processor) => isDue(processor, scheduledTime));
  if (due.length === 0) return [];

  await ensureFailuresTable();
  const perProcessor = Math.max(1, Math.floor(batchSize() / due.length));
  const now = Date.now();
  const reports: TodoProcessorReport[] = [];

  for (const processor of due) {
    const report: TodoProcessorReport = { name: processor.name, handled: 0, failed: [] };
    reports.push(report);

    try {
      const { results: waiting } = await env.DB.prepare(
        `SELECT item_id, attempts FROM ${FAILURES_TABLE} WHERE processor = ? AND retry_at > ?`,
      )
        .bind(processor.name, now)
        .all<Failure>();

      const items = await pongoDb
        .collection<{ _id: string }>(processor.todoList)
        .find(
          {
            ...(typeof processor.filter === 'function' ? processor.filter(new Date(now)) : processor.filter),
            ...(waiting.length > 0 ? { _id: { $nin: waiting.map((failure) => failure.item_id) } } : {}),
          },
          { limit: perProcessor },
        );

      const todoList = pongoDb.collection<{ _id: string }>(processor.todoList);

      for (const item of items) {
        try {
          await processor.handle(item);
          // The command's event must close the item. If it is still open, the command
          // recorded nothing that closes it (e.g. it decided the work was already done
          // without resetting on the event that reopened the item): without this check
          // the item would be handled again on every run, forever.
          if ((await todoList.findOne({ _id: item._id })) !== null)
            throw new Error('still open after its command: the command recorded no event that closes it');
          report.handled++;
          await env.DB.prepare(`DELETE FROM ${FAILURES_TABLE} WHERE processor = ? AND item_id = ?`)
            .bind(processor.name, item._id)
            .run();
        } catch (error) {
          report.failed.push(item._id);
          await recordFailure(processor.name, item._id, error);
        }
      }
    } catch (error) {
      // The todo list itself could not be read (e.g. its read model slice is not built yet).
      report.failed.push('(todo list)');
      console.error('Todo processor failed', { processor: processor.name, error: describe(error) });
    }
  }

  return reports;
};

const recordFailure = async (processor: string, itemId: string, error: unknown) => {
  const existing = await env.DB.prepare(
    `SELECT attempts FROM ${FAILURES_TABLE} WHERE processor = ? AND item_id = ?`,
  )
    .bind(processor, itemId)
    .first<{ attempts: number }>();
  const attempts = (existing?.attempts ?? 0) + 1;
  const retryAt = Date.now() + retryDelayMinutes(attempts) * 60_000;

  console.error('Todo item failed', { processor, itemId, attempts, error: describe(error) });

  await env.DB.prepare(
    `INSERT INTO ${FAILURES_TABLE} (processor, item_id, attempts, retry_at, last_error)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (processor, item_id) DO UPDATE SET
       attempts = excluded.attempts, retry_at = excluded.retry_at, last_error = excluded.last_error`,
  )
    .bind(processor, itemId, attempts, retryAt, describe(error))
    .run();
};

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
