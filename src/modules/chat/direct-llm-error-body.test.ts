import { beforeAll, describe, expect, test } from 'bun:test';
import { initDatabase } from '../../db.js';
import { truncateTestDb } from '../../test-helpers.js';
import { runDirectLlm } from './direct-llm.js';

// Gemini's OpenAI-compatible endpoint wraps this in a JSON array; the openai
// SDK reads errorResponse['error'] and otherwise reports "(no body)".
const GEMINI_OVERLOADED_BODY = [
  {
    error: {
      code: 503,
      message:
        'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
      status: 'UNAVAILABLE',
    },
  },
];

function serve(handler: () => Response) {
  return Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handler });
}

const run = (baseUrl: string) =>
  runDirectLlm('system', 'hello', 'gemini-flash-latest', () => {}, [], [], {
    baseUrl,
    allowedToolNames: [],
    disableSteering: true,
  });

const catchErr = (promise: Promise<unknown>): Promise<any> =>
  promise.then(
    () => null,
    (err) => err,
  );

describe('DirectLLM provider error bodies shaped as a JSON array', () => {
  beforeAll(async () => {
    await initDatabase(':memory:');
    await truncateTestDb();
  });

  test('a 503 array body surfaces the provider message, status and error object', async () => {
    const server = serve(() =>
      Response.json(GEMINI_OVERLOADED_BODY, { status: 503 }),
    );
    try {
      const err = await catchErr(
        run(`http://127.0.0.1:${server.port}/v1beta/openai`),
      );
      expect(err).toBeInstanceOf(Error);
      expect(err.status).toBe(503);
      expect(err.message).toBe(
        '503 This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
      );
      expect(err.error).toEqual(GEMINI_OVERLOADED_BODY[0].error);
    } finally {
      server.stop(true);
    }
  });

  test('an object-shaped error body behaves exactly as before', async () => {
    const server = serve(() =>
      Response.json(
        {
          error: {
            code: 503,
            message: 'object-shaped overload',
            status: 'UNAVAILABLE',
          },
        },
        { status: 503 },
      ),
    );
    try {
      const err = await catchErr(run(`http://127.0.0.1:${server.port}/v1`));
      expect(err.status).toBe(503);
      expect(err.message).toBe('503 object-shaped overload');
      expect(err.error).toEqual({
        code: 503,
        message: 'object-shaped overload',
        status: 'UNAVAILABLE',
      });
    } finally {
      server.stop(true);
    }
  });

  test('a streamed 200 response passes through untouched', async () => {
    const server = serve(
      () =>
        new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    try {
      const result = await run(`http://127.0.0.1:${server.port}/v1`);
      expect(result.result).toBe('ok');
    } finally {
      server.stop(true);
    }
  });
});
