import { runProcessors } from './processors';
import { runTodoProcessors, type TodoProcessorReport } from './todoProcessors';

export type AutomationsReport = {
  ok: boolean;
  reactors: string;
  todoProcessors: TodoProcessorReport[];
};

// Runs every automation once: the event reactors (src/common/processors.ts), then
// the todo processors (src/common/todoProcessors.ts). Called by the Cron Trigger
// (with its scheduled time) and by POST /_system/processors (without one).
export const runAutomations = async (scheduledTime?: number): Promise<AutomationsReport> => {
  let reactors = 'ok';
  try {
    await runProcessors();
  } catch (error) {
    reactors = error instanceof Error ? error.message : String(error);
  }

  const todoProcessors = await runTodoProcessors(scheduledTime);
  const ok = reactors === 'ok' && todoProcessors.every((report) => report.failed.length === 0);

  if (!ok) console.error('Automations failed', JSON.stringify({ reactors, todoProcessors }));

  return { ok, reactors, todoProcessors };
};
