import { expect, test } from 'bun:test';
import { dbErrorLogFields, toolErrorMessage } from './db-errors.js';

const queryError = (cause?: unknown) =>
  Object.assign(
    new Error('Failed query: insert into "t" values ($1)\nparams: secret'),
    { query: 'insert into "t" values ($1)', params: ['secret'], cause },
  );
const driverError = (message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), extra);

test('toolErrorMessage keeps non-database errors unchanged', () => {
  expect(toolErrorMessage(new Error('Task not found'))).toBe('Task not found');
});

test('toolErrorMessage reduces a query error to the Postgres reason', () => {
  expect(toolErrorMessage(queryError())).toBe(
    'Database error: the query failed (details in the board log).',
  );
  expect(toolErrorMessage(queryError(driverError('boom')))).toBe(
    'Database error: boom',
  );
  expect(
    toolErrorMessage(queryError(driverError('bad', { code: '22P02' }))),
  ).toBe('Database error (22P02): bad');
  const long = `first line ${'x'.repeat(400)}`;
  const text = toolErrorMessage(
    queryError(driverError(`${long}\nsecond line`, { code: '23505' })),
  );
  expect(text).toBe(`Database error (23505): ${long.slice(0, 300)}`);
  expect(text).not.toContain('second line');
});

test('toolErrorMessage sanitizes a query error nested in a wrapper and omits detail', () => {
  const wrapper = new Error('wrapped', {
    cause: queryError(
      driverError('duplicate key', {
        code: '23505',
        detail: 'Key (email)=(x@y) already exists.',
      }),
    ),
  });
  const text = toolErrorMessage(wrapper);
  expect(text).toBe('Database error (23505): duplicate key');
  expect(text).not.toContain('x@y');
});

test('toolErrorMessage accepts non-Error inputs', () => {
  for (const input of ['str', null, undefined]) {
    expect(toolErrorMessage(input)).toBe(String(input));
  }
});

test('dbErrorLogFields exposes the Postgres code and reason only for database errors', () => {
  expect(
    dbErrorLogFields(queryError(driverError('bad', { code: '22P02' }))),
  ).toEqual({ db_code: '22P02', db_message: 'bad' });
  expect(dbErrorLogFields(new Error('Task not found'))).toEqual({});
  expect(dbErrorLogFields(null)).toEqual({});
});
