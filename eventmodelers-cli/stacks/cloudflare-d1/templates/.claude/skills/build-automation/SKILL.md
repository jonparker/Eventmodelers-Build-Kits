---
name: build-automation
description: Implements an emmett automation slice on Cloudflare Workers + D1 from a slice.json definition — a todo-list processor (cron), an event reactor, or an inbound endpoint, depending on what drives the automation on the board
---

# Build Automation Slice

> Before doing anything else, read the slice definition from `.slices/{Context}/{slicename}/slice.json`. This file is the **source of truth** for what drives the automation and what command it fires.

---

## What an Automation Slice is

An automation fires a command without a user doing it. In Event Modeling it reads a **todo list**: a read model
listing the work still to do. Events **open** items on the list; the event the automation's own command produces
**closes** them. The list only ever shows outstanding work — an item's presence *is* its "pending" state.

```
Event Store (D1)
    │  opening event (from another slice)
    ▼
todo-list read model   ← one document per open item (a state-view slice's projection)
    │  read every minute by the Cron Trigger
    ▼
todoProcessor.ts       ← fires the command for each open item
    │
    ▼
{SliceName}Command.ts  ← decide/evolve; its event closes the item in the same transaction
```

An automation slice is a **state-change slice with a driver**. Always build the command handler first (Step 2),
then the driver that matches the board (Steps 3–4).

| What drives the automation on the board | Driver | Step |
|---|---|---|
| A todo-list read model that this slice's own event closes | **Todo processor** — Cron Trigger + todo list | 4A |
| A todo list nothing closes (a translation of another system's event), or a trigger event wired straight to the automation | **Event reactor** — checkpointed, every event once | 4B |
| Nothing inbound (an external feed, a webhook) | **Inbound `POST` endpoint** | 4C |

---

## Step 1 — Read the slice.json

From the slice definition, extract:
- **sliceName** — the command being fired by the automation
- **context** — bounded context
- **processors[]** — the automation node(s). Its `dependencies[]` say what drives it:
  - `INBOUND` / `READMODEL` — its **todo list(s)**: read models listing the work still to do
  - `INBOUND` / `EVENT` — a trigger event, when the board wires one straight to the automation
  - `OUTBOUND` / `COMMAND` — the command it fires
  - `fields[]` — the data it hands to the command
- **commands[]** — command data fields
- **events[]** — events emitted by the command
- **storylines[]** (optional) — present only when the board author built an explicit walkthrough for this flow; most slices have none. See the note at the end of Step 2.
> **Slice documentation**: the slice's own `description` (slice.json, top level — markdown with the general rules and information about the slice) states what the slice covers and which rules apply. Read it before building; its rules, defaults and constraints are requirements like the specifications (never override them, never invent beyond them), and an `## Implementation Guidelines` section in it is to be followed. Absent when the slice has none.

> **Chapter info**: if `chapters.json` exists in the context folder (next to `index.json`, the parent of the slice's folder), read it too. Take the entry whose `id` equals the slice's `chapterId`: its `description` (markdown on what the chapter covers) and, for the lane the slice's elements sit in (match their `lane` / `aggregate` to a lane `label`), that lane's `description`. They carry the same weight as the slice documentation — rules, defaults and constraints are requirements, an `## Implementation Guidelines` section is to be followed — and where they conflict with the slice's own `description`, the slice wins. Skip silently when the file, the entry or the descriptions are absent.
> **Comments & description**: Each element (commands, events, readmodels, processors, screens, tables) carries a `comments: string[]` array (board comments on that node) and a `description` field. The slice itself also has `comments: string[]`. Use these as implementation hints — pass them as code comments, documentation, or validation logic where they add value. When done, resolve each used comment: `POST <BASE_URL>/api/org/<ORG_ID>/boards/<BOARD_ID>/nodes/<nodeId>/comments/<commentId>/resolve` (get comment IDs first via GET on the same path without the last two segments).


---

## Step 2 — Build the command handler

Follow the **build-state-change** skill to create:
- `{SliceName}Command.ts` (Command type, evolve, decide, handle{SliceName})
- `{SliceName}.test.ts` (DeciderSpecification tests)

**Make the command idempotent**: an automation can fire the same command twice — a todo item is read again by an
overlapping or duplicated cron run, a reactor retries a message after a failure. Track what was already done in the
state, and have `decide` return `[]` for a repeat. Add a test for it (`thenNothingHappened()`).

**But reset on the event that reopens the work.** For a todo processor, `[]` records nothing, so nothing closes the
item. That is right for a repeat inside one round — the first command's event already closed the item. When an
opening event can put the same item back on the list (a cart submitted again after it was published), `evolve` must
clear the "done" state on that event, so the next command fires again and closes it. Add a test for that round too.
The runner checks every handled item is closed and reports one that is not (`still open after its command`).

**A rejection must close the item when the board models it.** If the slice (or the model) has a failure event for this
command — e.g. `Cart Publication Failed` next to `Cart Published` — `decide` returns that event instead of throwing,
and the todo list closes on it like on the success event. A command that *throws* on a business rule leaves the item
open, and the todo processor retries it, with a growing delay, until the code changes.

**Do NOT create a `routes.ts`** for automations — the command is fired internally, not via HTTP. The one exception is
an automation with nothing inbound (Step 4C).

Refer to the build-state-change skill for the full command handler structure.

### Storyline-derived tests

> **Note beats**: an entry with `type: STORYLINE_NOTE` is a note the board author placed in the walkthrough — its `description` is markdown context (an assumption, an external condition, a time gap), and its `id` is not a board node. Read it as background for the beats around it, but it is never a step: skip it when looking for COMMAND/EVENT/READMODEL beats or judging which beats are adjacent, and never turn it into test setup or an assertion on its own.

If `storylines[]` includes a beat sequence running through this automation's todo list or trigger event → this slice's command, the command-handler test for that segment is already covered by build-state-change's own "Storyline-derived tests" step — it runs as part of following that skill above. This skill has no separate reactor-test format: a reactor's event-to-command mapping is exercised only through that command-handler test. A todo processor's `toCommand` gets its own small test (Step 4A).

---

## Step 3 — Decide the driver from the board

Look at the processor's `INBOUND` dependencies (Step 1):

1. **It reads a todo list** (`INBOUND` / `READMODEL`). Open that read model's own slice
   (`grep -l '"title": *"<Read Model Title>"' .build-kit/.slices/*/*/slice.json`) and read the read model's `INBOUND`
   event dependencies — the events that change the list.
   - If one of them is an event **this slice's command emits** (`events[]`, or its failure event), the list is closed
     by this automation's own work → **todo processor, Step 4A** — when it is a real todo list: **every item on it is
     work to do now**.
   - **A general read model is not a todo list** just because this slice's event changes it. When only *some* items
     are work to do (e.g. every cart item is listed, but only items whose product price changed should be archived):
     - a field of the item says which ones (`status`, `dueAt`, a flag) → still a todo processor, with a `filter` on
       that field (Step 4A.2), so the other items never fill the batch;
     - it depends on something else (another read model, an event elsewhere) → **event reactor, Step 4B**, on the
       event that makes an item actionable. Record why in a one-line comment, and record that a dedicated todo list
       would fit the model better:
       `npx @eventmodelers/cli info "<slice> reads <read model>, which is not a todo list — runs as an event reactor on <event>" --kind limitation`.
   - If none is, nothing ever closes the list (a translation automation relaying another system's event, or a model
     that has not drawn the closing arrow yet) → **event reactor, Step 4B**, reacting to the list's opening events.
     Unless the automation is a translation, record it so the modeller can add the closing event:
     `npx @eventmodelers/cli info "<todo list> has no closing event — <slice> runs as an event reactor" --kind limitation`.
   - It reads **several** read models: drive it from the one with the closing event (the todo list); read the others
     inside `handle` as lookups.
2. **A trigger event is wired straight to it** (`INBOUND` / `EVENT`, no todo list) → **event reactor, Step 4B**.
3. **Nothing inbound** → **endpoint, Step 4C**.

---

## Step 4A — Todo processor (Cron Trigger + todo list)

`src/common/todoProcessors.ts` (shared infra — do not change it) runs every registered todo processor on each Cron
Trigger tick (every minute, `wrangler.jsonc`) and on `POST /_system/processors`. For each one it reads open items from
the todo list — up to `TODO_BATCH_SIZE` per run (default 7, shared by all processors; the rest wait for the next run) —
and calls `handle(item)` one item at a time. The command's event closes the item inside the same D1 transaction, so a
handled item is gone from the list before the next item is read.

A failing item stays open and is retried with a growing delay (1, 2, 4 … 60 minutes), recorded in the
`emt_todo_failures` table; it never stops the rest of the list. An item still open after its command succeeded counts
as failed too: the command recorded no event that closes it (see Step 2). The run logs `Todo item failed` with the processor,
item and error, and `/_system/processors` answers `500` naming the failed items.

### Step 4A.1 — Find the todo list's collection

The todo list is a state-view slice's Pongo collection, exported from its projection file
(`src/slices/{context}/{TodoListSlice}/{TodoListSlice}Projection.ts`: `{todoList}Collection` and the
`{TodoList}ReadModel` type). Import both from there — this is the one import across slice folders an automation makes.

**Not built yet?** Build the processor anyway against the collection name the build-state-view skill will give it
(the read model's title, camelCase) and a local type with the read model's fields from slice.json. Until the todo-list
slice is built, the run reports `(todo list)` as failed; nothing else breaks.

### Step 4A.2 — Create `todoProcessor.ts`

File: `src/slices/{context}/{SliceName}/todoProcessor.ts`

```typescript
import type { TodoProcessor } from '../../../common/todoProcessors';
import {
  {todoList}Collection,
  type {TodoList}ReadModel,
} from '../{TodoListSlice}/{TodoListSlice}Projection';
import { handle{SliceName}, type {SliceName}Command } from './{SliceName}Command';

// One open todo item → the command that closes it. Pure, so it is tested on its own.
export const toCommand = (
  item: {TodoList}ReadModel,
): { streamId: string; command: {SliceName}Command } => ({
  streamId: item.{streamIdField},
  command: {
    type: '{SliceName}',
    data: {
      // map the processor's fields from the todo item, per slice.json
    },
    metadata: { correlation_id: item._id, causation_id: item._id },
  },
});

export const todoProcessor: TodoProcessor<{TodoList}ReadModel> = {
  name: '{slicename}-automation',
  todoList: {todoList}Collection.tableName,
  handle: (item) => {
    const { streamId, command } = toCommand(item);
    return handle{SliceName}(streamId, command);
  },
};
```

Key decisions:

- **`name`** — unique kebab-case (`{slicename}-automation`); failures are recorded under it.
- **Stream id** — the stream the command's events go to, from the todo item (usually the aggregate id it is about).
- **Fields** — the command's data comes from the todo item (the read model's fields, the processor's `fields[]`).
  Look up anything the item does not carry in the other read models the processor reads (Step 3), via `pongoDb`
  from `src/common/pongo.ts` — never invent a value.
- **`filter`** (optional) — a Pongo filter on the todo item's fields when only matching items are work to do
  (Step 3), e.g. `filter: { status: 'Pending' }`. For a time-based list pass a function of the run's time:
  `filter: (now) => ({ dueAt: { $lte: now.toISOString() } })` (never read the clock at module load — Workers forbid
  it). Items it excludes are never read, so they cannot fill the batch.
- **`everyMinutes`** (optional) — only when slice.json states a schedule ("every 15 minutes", "hourly"). Without one,
  the processor runs every minute.
- **Skipping an item** — express the condition as `filter` whenever it is a field of the item. Returning from
  `handle` without firing the command leaves the item open: it is read again on every run and takes a place in
  every batch, so only skip in `handle` for a rare condition that clears soon.

### Step 4A.3 — Test `toCommand`

Add to `{SliceName}.test.ts`, next to the command tests:

```typescript
import { expect } from 'vitest';
import { toCommand } from './todoProcessor';

describe('{SliceName} todo processor', () => {
  it('maps an open todo item to the command', () => {
    expect(toCommand({ _id: '{id}', /* todo item fields */ })).toEqual({
      streamId: '{stream id}',
      command: { type: '{SliceName}', data: { /* ... */ }, metadata: { correlation_id: '{id}', causation_id: '{id}' } },
    });
  });
});
```

### Step 4A.4 — Register the todo processor

Add the slice to `src/common/slices.ts` — one import and one entry, nothing else in the file changes:

```typescript
import { todoProcessor as {SliceName}TodoProcessor } from '../slices/{context}/{SliceName}/todoProcessor';

export const sliceTodoProcessors: TodoProcessor<any>[] = [
  // ... existing todo processors ...
  {SliceName}TodoProcessor,
];
```

### Step 4A.5 — Run it locally

With the Worker running (`npm run dev`), open an item (fire the opening event's command), then:

```bash
curl -X POST http://localhost:8787/_system/processors -H "Authorization: Bearer <MIGRATION_TOKEN from .dev.vars>"
```

The answer lists what each todo processor handled. Then check the todo list is empty and the command's events were
recorded (its read models changed).

---

## Step 4B — Event reactor

For a todo list nothing closes, or a trigger event wired straight to the automation. A reactor handles every
matching event once, from a stored checkpoint, so a list that only grows is never re-processed.

#### How reactors run on Workers

A Worker cannot keep a polling loop alive between requests, so reactors do not run continuously.
`src/common/processors.ts` (shared infra — do not change it) creates every registered reactor, reads the events each
one has not handled yet from its stored checkpoint, handles them, and stops when none are left. It runs:

- every minute, from the Cron Trigger in `wrangler.jsonc`;
- on demand, from `POST /_system/processors` (bearer `MIGRATION_TOKEN`) — use it locally to run automations now.

Each processor stores its checkpoint after handling a message, so a message is handled **at least once**: make the
command idempotent (see Step 2).

### Step 4B.1 — Ensure the trigger event type exists

The trigger event must be defined in `[Context]Events.ts`. If it belongs to a different context, import it from that context's events file.

If the trigger event is missing from the union type, add it:

```typescript
// in {TriggerContext}Events.ts
export type {TriggerEventName} = Event<
  '{TriggerEventName}',
  {
    // fields the processor will use to construct the command
  },
  CommonMeta
>;

export type {TriggerContext}Events = /* existing */ | {TriggerEventName};
```

### Step 4B.2 — Create `processor.ts`

File: `src/slices/{context}/{SliceName}/processor.ts`

The file exports the reactor's **options**, not a started reactor. `src/common/processors.ts` creates the reactor
inside a handler, because Workers forbid generating random values (a reactor's instance id) at module load, and
it gives the reactor the event store's D1 driver.

```typescript
import type { SQLiteReactorOptions } from '@event-driven-io/emmett-sqlite';
import type { {TriggerEventName} } from '../{TriggerContext}Events';
import { handle{SliceName}, type {SliceName}Command } from './{SliceName}Command';

export const processor: SQLiteReactorOptions<{TriggerEventName}> = {
  processorId: '{slicename}-automation',
  canHandle: ['{TriggerEventName}'],
  eachMessage: async (message) => {
    const command: {SliceName}Command = {
      type: '{SliceName}',
      data: {
        // map fields from message.data to the command's data shape, per slice.json
      },
      metadata: {
        correlation_id: message.metadata.correlation_id,
        causation_id: message.metadata.messageId,
      },
    };

    await handle{SliceName}(message.data.{streamIdField}, command);
  },
};
```

#### Key decisions when filling in the template

**`processorId`** — unique kebab-case string identifying this processor; its checkpoint is stored under it. Use format
`{slicename}-automation` (e.g. `archive-item-automation`). Never reuse ids between processors, and never rename one
that already ran: a new id starts again from the first event.

**`canHandle`** — must list only the exact event type string(s) this reactor listens to.

**Stream id** — the first argument of `handle{SliceName}` is the stream the command's events go to. Take it from the
trigger event's data per slice.json (usually the aggregate id the command is about).

**Metadata mapping:**
- `correlation_id` → the trigger message's `metadata.correlation_id`, so the whole chain shares one correlation id
- `causation_id` → the trigger message's `metadata.messageId` (the event that caused this command)

**Errors** — do not catch errors in `eachMessage`; let them propagate. The processor then stops without storing its
checkpoint for that message: the next run (cron or `/_system/processors`) retries it, and this processor's later
messages wait behind it. The run logs `Processor failed` with the processor id and
message, and `/_system/processors` answers `500` naming them — fix the cause and the next run catches up.

A message that can never succeed blocks its processor until the code changes. So a business rule that rejects the
command (`EmmettError` with 409) on every retry must not be reached: when the trigger event already shows the command
would be rejected, skip the message (`return`) instead, and record why as a code comment.

### Step 4B.3 — Register the processor

Add the slice to `src/common/slices.ts` — one import and one entry, nothing else in the file changes:

```typescript
import { processor as {SliceName}Processor } from '../slices/{context}/{SliceName}/processor';

export const sliceProcessors: SQLiteReactorOptions<any>[] = [
  // ... existing processors ...
  {SliceName}Processor,
];
```

Run it locally once the Worker is running (`npm run dev`):

```bash
curl -X POST http://localhost:8787/_system/processors -H "Authorization: Bearer <MIGRATION_TOKEN from .dev.vars>"
```

A `200` with `"ok": true` means every automation has caught up. Then check the command's effect (its events, or a read model fed by them).

### Reactor patterns reference

#### Single trigger event → single command (standard)

```typescript
eachMessage: async (message) => {
  await handleMyCommand(message.data.id, {
    type: 'MyCommand',
    data: { id: message.data.id },
    metadata: {
      correlation_id: message.metadata.correlation_id,
      causation_id: message.metadata.messageId,
    },
  });
},
```

#### Conditional processing (skip if condition not met)

Only when slice.json (`description`, `comments`, specifications) states the condition — never invent one.

```typescript
eachMessage: async (message) => {
  if (!message.data.someField) return; // condition from slice.json
  // proceed normally
},
```

#### Multiple commands from one trigger

```typescript
eachMessage: async (message) => {
  await handleFirstCommand(message.data.id, firstCommand);
  await handleSecondCommand(message.data.id, secondCommand);
},
```

Both commands must be idempotent: a retry after the second fails runs the first again.

## Step 4C — No todo list and no trigger: give the external system an endpoint

Some automations have nothing inbound on the board: no todo list, no trigger event, because the change comes from
outside (an inventory feed, a price update, a webhook). There is nothing in D1 to read or react to, so a processor
would never run, and a function nobody calls never runs either. Instead:

- no `processor.ts` / `todoProcessor.ts`, nothing in `sliceProcessors` / `sliceTodoProcessors`;
- create a `routes.ts` with a `POST` endpoint the external system calls, exactly like **build-state-change**
  Step 5 (with its `@openapi` block, Step 5a), whose body is the processor's fields from slice.json and which
  fires this slice's command;
- register it in `sliceApis` in `src/common/slices.ts` (build-state-change Step 6);
- record the decision: `npx @eventmodelers/cli info "<slice> is triggered by an external system via POST <path>" --kind decision`.

The endpoint has no authentication, like every route in this stack: say so in the `@openapi` `description`.

---

## Files to create / modify

```
src/slices/{context}/{SliceName}/
├── {SliceName}Command.ts    ← command handler (decide/evolve/handle) — see build-state-change
├── {SliceName}.test.ts      ← DeciderSpecification tests (+ toCommand test for a todo processor)
└── todoProcessor.ts         ← 4A: todo processor
    processor.ts             ← 4B: reactor options
    routes.ts                ← 4C: inbound POST endpoint

src/common/
└── slices.ts                ← register it: sliceTodoProcessors (4A), sliceProcessors (4B) or sliceApis (4C)
```

---

## Checklist

- [ ] The driver matches the board (Step 3): todo processor when this slice's event closes the todo list, reactor when nothing closes it or a trigger event is wired directly, endpoint when nothing is inbound
- [ ] The command is idempotent, and a test covers firing it twice (`thenNothingHappened()`)
- [ ] A modelled failure event is emitted by `decide` (closing the todo item) instead of throwing
- [ ] Todo processor: `toCommand` maps every command field from the todo item or a lookup — no invented values — and has a test
- [ ] Todo processor: `name` is unique (grep to verify) and it is registered in `sliceTodoProcessors`
- [ ] Reactor: `processorId` is unique, `canHandle` matches the exact event type strings, registered in `sliceProcessors`, and the missing closing event is recorded with `info` (unless it is a translation)
- [ ] Endpoint: a `POST` in `routes.ts` with an `@openapi` block, registered in `sliceApis`, decision recorded with `info`
- [ ] No filtering conditions or schedules were invented — all come from slice.json `description` or `comments`
- [ ] No field names were assumed or guessed — if a field is not in slice.json, it is not in the code
- [ ] If `storylines[]` is present, its command-handler segment was covered via build-state-change's storyline-derived tests
