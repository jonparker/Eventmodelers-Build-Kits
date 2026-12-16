/**
 * Common API client — the ONLY place that knows about base URLs, headers and
 * correlation tracing. Slice components never call `fetch` directly — they call
 * `postCommand`/`getReadModel` and handle only the request/response shape their
 * command/read model's UI contract defines.
 *
 * The backend is the cloudflare-d1 Worker (Hono + Emmett + D1). In production the same
 * Worker serves this app, so paths are relative; locally `vite.config.ts` proxies `/api`
 * to `wrangler dev`. Errors come back as RFC 9457 problem details (`title`, `detail`,
 * `status`).
 *
 * Every call here has two implementations: a real one (the Worker) and a mock one that
 * serves a numbered sample instead. This is what makes every slice component testable
 * in isolation — set `VITE_DATA_MODE=mock` and every read/write in the app is served from
 * `samples/sample-<VITE_MOCK_SAMPLE>.json` files instead of a live backend.
 */

export const API_BASE = import.meta.env.VITE_API_BASE ?? '';

/** `true` when reads/writes should be served from samples instead of the backend. */
export function isMockMode(): boolean {
  return import.meta.env.VITE_DATA_MODE === 'mock';
}

/** Which numbered sample set is active in mock mode, e.g. `"1"`, `"2"`. */
export function activeMockSample(): string {
  return import.meta.env.VITE_MOCK_SAMPLE ?? '1';
}

function requestHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    correlation_id: crypto.randomUUID(),
    ...extra,
  };
}

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  const payload = await res.json().catch(() => undefined);

  if (!res.ok) {
    const message =
      (payload && (payload.detail || payload.title || payload.error || payload.message)) ||
      `Request failed with status ${res.status}`;
    throw new ApiError(message, res.status, payload);
  }

  return payload as T;
}

export interface CommandOptions {
  /**
   * The ETag of the last read of this stream (`W/"<version>"`). The backend rejects the
   * command with 412 when the stream changed since — pass it when the screen edits data it
   * displayed, so one user cannot silently overwrite another's change.
   */
  ifMatch?: string;
}

/**
 * POST a command to `path` (the UI contract's path, filled with `buildPath` — never invented)
 * with `body` as the JSON payload. Resolves with the parsed JSON response, or throws `ApiError`
 * on a non-2xx response — the status lets a component render each documented error as its own
 * state (409 a rejected business rule, 412 a stale `ifMatch`).
 *
 * In mock mode this never hits the network — it resolves with `{ ok: true }` so a command
 * component can be exercised (submitting/success states) fully offline.
 */
export async function postCommand<TResponse = unknown>(
  path: string,
  body: unknown,
  options: CommandOptions = {},
): Promise<TResponse> {
  if (isMockMode()) {
    return { ok: true } as TResponse;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: requestHeaders(options.ifMatch ? { 'If-Match': options.ifMatch } : undefined),
    body: JSON.stringify(body),
  });

  return parseResponse<TResponse>(res);
}

/**
 * Fill an OpenAPI path template (`/api/additem/{id}`) with values, URL-encoding each one.
 * Throws if a `{param}` has no value — a contract's path parameters are required. Use the
 * contract's path verbatim as `template`; never hand-assemble a URL.
 */
export function buildPath(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter "${name}" for ${template}`);
    return encodeURIComponent(String(value));
  });
}

function mockSample<T>(samples: Record<string, T> | undefined, what: string): T {
  const n = activeMockSample();
  const sample = samples?.[n];
  if (sample === undefined) {
    throw new Error(
      `Mock mode is on (VITE_MOCK_SAMPLE=${n}) but no sample-${n}.json exists for ${what} — add one under this component's samples/ folder.`,
    );
  }
  return sample;
}

/**
 * GET a read model from the backend's published `GET` UI contract (`path` already filled via
 * `buildPath`, `query` = the contract's query `parameters`). Resolves with the parsed JSON, or
 * throws `ApiError` on a non-2xx response — the status and body let a component render each
 * documented error response as its own state (a 404 for a missing document is usually an empty
 * state, not an error). Mock mode serves `samples[activeMockSample()]` instead.
 */
export async function getReadModel<T>(
  path: string,
  query?: Record<string, string | number | boolean | undefined>,
  samples?: Record<string, T>,
): Promise<T> {
  if (isMockMode()) return mockSample(samples, `GET ${path}`);

  const qs = new URLSearchParams(
    Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  ).toString();
  const res = await fetch(`${API_BASE}${path}${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    headers: requestHeaders(),
  });

  return parseResponse<T>(res);
}
