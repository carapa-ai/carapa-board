import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import { initDatabase } from '../../db.js';
import { truncateTestDb } from '../../test-helpers.js';
import { logger } from '../../logger.js';
import {
  parseReasoningEffortRejection,
  pickNearestReasoningEffort,
  runDirectLlm,
} from './direct-llm.js';

// The exact rejection shape seen from a chat template that only supports
// low/high/xhigh while the agent config sends "medium".
const REJECTED = (level: string, levels: string[]) =>
  `reasoning_effort "${level}" is not supported by the chat template, supported levels: ${levels.join(', ')}`;

const rejectEffort = (level: string, levels: string[]) =>
  Response.json(
    { error: { message: REJECTED(level, levels) } },
    {
      status: 400,
    },
  );

const okStream = () =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );

let requests: any[] = [];
let behavior: (body: any, n: number) => Response;
let server: ReturnType<typeof Bun.serve>;
let warn: ReturnType<typeof spyOn>;

const run = (
  model: string,
  extra: Record<string, any> = {},
  attachments: any[] = [],
) =>
  runDirectLlm('system', 'hello', model, () => {}, attachments, [], {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    reasoning_effort: 'medium',
    allowedToolNames: [],
    disableSteering: true,
    ...extra,
  });

const catchErr = (promise: Promise<unknown>): Promise<any> =>
  promise.then(
    () => null,
    (err) => err,
  );

const effortWarns = () =>
  warn.mock.calls.filter(
    (c: unknown[]) =>
      typeof c[1] === 'string' && c[1].includes('reasoning_effort'),
  );

beforeAll(async () => {
  await initDatabase(':memory:');
  await truncateTestDb();
  warn = spyOn(logger, 'warn');
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (req) => {
      const body = await req.json();
      requests.push(body);
      return behavior(body, requests.length);
    },
  });
});

afterAll(() => {
  warn.mockRestore();
  server.stop(true);
});

beforeEach(() => {
  requests = [];
  warn.mockClear();
  behavior = () => okStream();
});

describe('runDirectLlm reasoning_effort 400 adaptation', () => {
  test('retries once with the nearest supported level, then remembers it for later runs', async () => {
    behavior = (_body, n) =>
      n === 1 ? rejectEffort('medium', ['low', 'high', 'xhigh']) : okStream();
    const result = await run('ac1-model');
    expect(result.result).toBe('ok');
    expect(requests).toHaveLength(2);
    expect(requests[0].reasoning_effort).toBe('medium');
    expect(requests[1].reasoning_effort).toBe('high');
    expect(effortWarns()).toHaveLength(1);
    const [payload] = effortWarns()[0] as any[];
    expect(payload).toMatchObject({
      modelId: 'ac1-model',
      configured_reasoning_effort: 'medium',
      used_reasoning_effort: 'high',
    });
    expect(typeof payload.baseUrlHost).toBe('string');
    // The warn must never carry the apiKey or the request body.
    expect(JSON.stringify(payload)).not.toContain('sk-');
    expect(JSON.stringify(payload)).not.toContain('messages');

    // A second run with the same baseUrl, model and configured level sends
    // the remembered level on its first request and never fails.
    requests = [];
    warn.mockClear();
    behavior = () => okStream();
    const again = await run('ac1-model');
    expect(again.result).toBe('ok');
    expect(requests).toHaveLength(1);
    expect(requests[0].reasoning_effort).toBe('high');
    expect(effortWarns()).toHaveLength(0);
  });

  test('throws after at most two requests when the adapted level is rejected too', async () => {
    behavior = (_body, n) =>
      n === 1
        ? rejectEffort('medium', ['low', 'high', 'xhigh'])
        : rejectEffort('high', ['low', 'high', 'xhigh']);
    const err = await catchErr(run('ac3-model'));
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(400);
    expect(err.message).toContain('reasoning_effort "high"');
    expect(requests).toHaveLength(2);
    expect(requests[0].reasoning_effort).toBe('medium');
    expect(requests[1].reasoning_effort).toBe('high');
    expect(effortWarns()).toHaveLength(1);
  });

  test('a repeated rejection with attachments is not retried a third time without them', async () => {
    behavior = (_body, n) =>
      n === 1
        ? rejectEffort('medium', ['low', 'high', 'xhigh'])
        : rejectEffort('high', ['low', 'high', 'xhigh']);
    const attachment = {
      type: 'image',
      mimetype: 'image/png',
      filename: 'x.png',
      url: '/x',
      path: '/nonexistent/x.png',
    } as any;
    const err = await catchErr(run('ac6-model', {}, [attachment]));
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(400);
    expect(err.message).toContain('reasoning_effort "high"');
    // The reasoning_effort rejection is not an attachment problem: no
    // "Vision failed" retry may add a third request.
    expect(requests).toHaveLength(2);
    expect(requests[1].reasoning_effort).toBe('high');
    expect(effortWarns()).toHaveLength(1);
    expect(
      warn.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[1] === 'string' && c[1].includes('Vision failed'),
      ),
    ).toHaveLength(0);
  });

  test('throws a 400 without a parseable level list unchanged, with no retry', async () => {
    behavior = () =>
      Response.json(
        { error: { message: 'temperature is deprecated for this model' } },
        { status: 400 },
      );
    const err = await catchErr(run('ac4-model'));
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(400);
    expect(err.message).toContain('temperature is deprecated for this model');
    expect(requests).toHaveLength(1);
    expect(requests[0].reasoning_effort).toBe('medium');
    expect(effortWarns()).toHaveLength(0);
  });

  test('does not retry a 400 after meaningful output was already emitted', async () => {
    behavior = (_body, n) =>
      n === 1
        ? new Response(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content: 'let me check',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'c1',
                        type: 'function',
                        function: { name: 'get_build_info', arguments: '{}' },
                      },
                    ],
                  },
                },
              ],
            })}\n\ndata: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          )
        : rejectEffort('medium', ['low', 'high', 'xhigh']);
    const err = await catchErr(
      run('ac5-model', { allowedToolNames: ['get_build_info'] }),
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(400);
    expect(err.message).toContain('reasoning_effort');
    // The tool turn already produced output, so the 400 is not retried.
    expect(requests).toHaveLength(2);
    expect(effortWarns()).toHaveLength(0);
  });
});

describe('parseReasoningEffortRejection', () => {
  test('parses the rejected level and supported list from each error surface', () => {
    expect(
      parseReasoningEffortRejection(
        new Error(`400 ${REJECTED('medium', ['low', 'high', 'xhigh'])}`),
      ),
    ).toEqual({ level: 'medium', supported: ['low', 'high', 'xhigh'] });
    expect(
      parseReasoningEffortRejection({
        error: { message: REJECTED('high', ['low', 'high']) },
      }),
    ).toEqual({ level: 'high', supported: ['low', 'high'] });
    expect(
      parseReasoningEffortRejection({
        response: {
          data: { error: { message: REJECTED('low', ['minimal']) } },
        },
      }),
    ).toEqual({ level: 'low', supported: ['minimal'] });
  });

  test('accepts the space-separated spelling and ignores case', () => {
    expect(
      parseReasoningEffortRejection(
        new Error(
          'Reasoning Effort "Medium" is not supported, supported levels: Low, High',
        ),
      ),
    ).toEqual({ level: 'medium', supported: ['low', 'high'] });
  });

  test('returns null when the supported list does not parse', () => {
    expect(
      parseReasoningEffortRejection(
        new Error('temperature is deprecated for this model'),
      ),
    ).toBeNull();
    expect(
      parseReasoningEffortRejection(
        new Error(
          'reasoning_effort "medium" is not supported by the chat template',
        ),
      ),
    ).toBeNull();
    expect(
      parseReasoningEffortRejection(
        new Error(
          'reasoning_effort "medium" is not supported, supported levels:',
        ),
      ),
    ).toBeNull();
    expect(parseReasoningEffortRejection({})).toBeNull();
    expect(parseReasoningEffortRejection(null)).toBeNull();
    expect(parseReasoningEffortRejection(undefined)).toBeNull();
  });
});

describe('pickNearestReasoningEffort', () => {
  test('picks the next higher supported level', () => {
    expect(pickNearestReasoningEffort('medium', ['low', 'high', 'xhigh'])).toBe(
      'high',
    );
    expect(pickNearestReasoningEffort('low', ['minimal', 'medium'])).toBe(
      'medium',
    );
    expect(pickNearestReasoningEffort('minimal', ['low'])).toBe('low');
    expect(pickNearestReasoningEffort('medium', ['high', 'xhigh'])).toBe(
      'high',
    );
  });

  test('falls back to the highest lower supported level', () => {
    expect(pickNearestReasoningEffort('xhigh', ['low', 'medium'])).toBe(
      'medium',
    );
    expect(pickNearestReasoningEffort('high', ['minimal', 'low'])).toBe('low');
    expect(pickNearestReasoningEffort('medium', ['minimal'])).toBe('minimal');
  });

  test('returns null when nothing ranks', () => {
    expect(pickNearestReasoningEffort('ultra', ['low', 'high'])).toBeNull();
    expect(pickNearestReasoningEffort('medium', [])).toBeNull();
    expect(pickNearestReasoningEffort('medium', ['ultra', 'super'])).toBeNull();
  });
});
