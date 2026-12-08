import type { WebApiSetup } from '@event-driven-io/emmett-honojs';
import type { SQLiteReactorOptions } from '@event-driven-io/emmett-sqlite';
import type { TodoProcessor } from './todoProcessors';

// Workers have no file system to discover slices from at runtime, so every
// slice registers itself here. The build skills add one import and one entry
// per slice; nothing else in this file changes.

// HTTP routes: each slice's routes.ts (build-state-change, build-state-view).
export const sliceApis: WebApiSetup[] = [
];

// Todo-list automations: each slice's todoProcessor.ts (build-automation). Each
// reads its todo-list read model and fires its command per open item.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const sliceTodoProcessors: TodoProcessor<any>[] = [
];

// Event reactors: each slice's processor.ts (build-automation), for automations
// whose todo list is never closed (translations of another system's events). Each entry
// is the reactor's options; src/common/processors.ts creates the reactors inside
// a handler, because Workers forbid generating random values (a processor's
// instance id) at module load.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const sliceProcessors: SQLiteReactorOptions<any>[] = [
];
