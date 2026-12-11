import type { FastifyBaseLogger } from 'fastify';

/** splain API root. Every call is JSON; see https://splain.it/developers. */
export const SPLAIN_API_BASE_URL = 'https://splain.it/api/v1';

export type SplainAudience = 'restricted' | 'org' | 'public';
export type SplainOrientation = 'landscape' | 'portrait';
export type SplainStatus = 'generating' | 'ready' | 'failed';

export interface CreateExplainerInput {
  /** What to explain. At most 12 000 characters. This client sends no files. */
  question: string;
  /** Language code such as `en` or `pt-BR`. Defaults to the language of the question. */
  language?: string;
  /** Minutes of narration, more than 0 and at most 10. Defaults to 2. */
  length?: number;
  audience?: SplainAudience;
  orientation?: SplainOrientation;
  /**
   * 1 to 255 ASCII characters without spaces. A retry with the same key returns the
   * explainer that the first call made, so a retried call never makes a second video.
   */
  idempotencyKey?: string;
}

export interface SplainExplainer {
  id: string;
  url: string;
  status: SplainStatus;
  error: string | null;
  title: string | null;
  language: string | null;
  length: number;
  embed_code: string | null;
  created_at: string;
}

export class SplainApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'SplainApiError';
    this.status = status;
    this.code = code;
  }
}

export interface SplainClientDeps {
  /** Value of `SPLAIN_API_KEY`. When empty, the client is disabled and makes no call. */
  apiKey: string | undefined;
  baseUrl?: string;
  timeoutMs?: number;
  /** Test seam. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'warn'>;
}

export interface WaitOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

export interface SplainClient {
  /** False when no `SPLAIN_API_KEY` is configured. */
  readonly enabled: boolean;
  /** Makes a narrated video from a question and returns it while it generates. */
  createExplainer(input: CreateExplainerInput): Promise<SplainExplainer>;
  /** Reads one explainer of the key's workspace. */
  getExplainer(id: string): Promise<SplainExplainer>;
  /** Reads the explainer until it is `ready` or `failed`, or until the wait times out. */
  waitForExplainer(id: string, options?: WaitOptions): Promise<SplainExplainer>;
}

function parseErrorBody(body: unknown, status: number): SplainApiError {
  const envelope = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  const code = typeof envelope?.code === 'string' ? envelope.code : 'http_error';
  const message = typeof envelope?.message === 'string' ? envelope.message : `splain answered HTTP ${status}`;
  return new SplainApiError(status, code, message);
}

/**
 * Small server-side client for the splain API.
 *
 * The key stays in the `Authorization` header. Request payloads hold only the
 * question and the options of the call: no project files, customer data or
 * credentials are sent.
 */
export function createSplainClient(deps: SplainClientDeps): SplainClient {
  const { apiKey, baseUrl = SPLAIN_API_BASE_URL, timeoutMs = 30_000, fetchImpl = fetch, logger } = deps;

  function requireKey(): string {
    if (!apiKey) {
      throw new SplainApiError(401, 'missing_api_key', 'SPLAIN_API_KEY is not set');
    }
    return apiKey;
  }

  async function request(path: string, init: RequestInit): Promise<unknown> {
    const key = requireKey();
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers: {
          ...init.headers,
          authorization: `Bearer ${key}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      logger?.warn({ err: error, path }, 'splain request failed');
      const reason = error instanceof Error ? error.message : 'unknown error';
      throw new SplainApiError(0, 'network_error', `splain request failed: ${reason}`);
    }

    const text = await response.text();
    let body: unknown = null;
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }

    if (!response.ok) {
      throw parseErrorBody(body, response.status);
    }
    if (body === null || typeof body !== 'object') {
      throw new SplainApiError(response.status, 'invalid_response', 'splain answered without a JSON body');
    }
    return body;
  }

  return {
    enabled: Boolean(apiKey),

    async createExplainer(input: CreateExplainerInput): Promise<SplainExplainer> {
      if (!input.question.trim()) {
        throw new SplainApiError(400, 'invalid_question', 'question must not be empty');
      }
      if (input.question.length > 12_000) {
        throw new SplainApiError(400, 'invalid_question', 'question must be at most 12000 characters');
      }

      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (input.idempotencyKey) {
        headers['idempotency-key'] = input.idempotencyKey;
      }

      const body = await request('/explainers', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          question: input.question,
          ...(input.language !== undefined ? { language: input.language } : {}),
          ...(input.length !== undefined ? { length: input.length } : {}),
          ...(input.audience !== undefined ? { audience: input.audience } : {}),
          ...(input.orientation !== undefined ? { orientation: input.orientation } : {}),
        }),
      });
      logger?.debug({ explainerId: (body as SplainExplainer).id }, 'splain explainer created');
      return body as SplainExplainer;
    },

    async getExplainer(id: string): Promise<SplainExplainer> {
      const body = await request(`/explainers/${encodeURIComponent(id)}`, { method: 'GET' });
      return body as SplainExplainer;
    },

    async waitForExplainer(id: string, options: WaitOptions = {}): Promise<SplainExplainer> {
      const intervalMs = options.intervalMs ?? 5_000;
      const deadline = Date.now() + (options.timeoutMs ?? 180_000);
      let explainer = await this.getExplainer(id);
      while (explainer.status === 'generating' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        explainer = await this.getExplainer(id);
      }
      return explainer;
    },
  };
}
