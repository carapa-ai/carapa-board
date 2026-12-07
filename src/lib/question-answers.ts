import { isRecord } from './type-guards.js';

/** Answers of a question form, keyed by question id (the `codex-answer` body shape). */
export type QuestionAnswers = Record<string, { answers: string[] }>;

export interface QuestionAnswerMetadata {
  codexRequestId: string;
  answers: QuestionAnswers;
}

const MAX_REQUEST_ID_LENGTH = 200;
const MAX_QUESTIONS = 50;
const MAX_QUESTION_ID_LENGTH = 200;
const MAX_ANSWERS_PER_QUESTION = 50;
// The answers are also sent as the text of one message (at most 100,000 characters),
// so a single typed answer may be as long as a message.
const MAX_ANSWER_LENGTH = 100_000;
const MAX_TOTAL_LENGTH = 200_000;

/**
 * Validate the answer metadata a client sends with the user message that
 * answers a question form. Strict on shape and size: the value is stored in
 * the transcript, so a malformed value is refused rather than trimmed.
 */
export function validateQuestionAnswerMetadata(raw: unknown): {
  value?: QuestionAnswerMetadata;
  error?: string;
} {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) return { error: 'questionAnswer must be an object' };
  const { codexRequestId, answers } = raw;
  if (
    typeof codexRequestId !== 'string' ||
    !codexRequestId ||
    codexRequestId.length > MAX_REQUEST_ID_LENGTH
  )
    return { error: 'questionAnswer.codexRequestId is invalid' };
  if (!isRecord(answers))
    return { error: 'questionAnswer.answers must be an object' };
  const entries = Object.entries(answers);
  // An empty object is valid: a form whose questions have no id submits none.
  if (entries.length > MAX_QUESTIONS)
    return { error: 'questionAnswer.answers has an invalid size' };
  let total = 0;
  const value: QuestionAnswers = {};
  for (const [questionId, entry] of entries) {
    if (!questionId || questionId.length > MAX_QUESTION_ID_LENGTH)
      return { error: 'questionAnswer.answers has an invalid question id' };
    if (
      !isRecord(entry) ||
      !Array.isArray(entry.answers) ||
      entry.answers.length > MAX_ANSWERS_PER_QUESTION ||
      entry.answers.some((answer) => typeof answer !== 'string')
    )
      return {
        error: 'questionAnswer.answers values must be { answers: string[] }',
      };
    if (
      entry.answers.some((answer: string) => answer.length > MAX_ANSWER_LENGTH)
    )
      return { error: 'questionAnswer answer is too long' };
    const strings = entry.answers as string[];
    total += questionId.length + strings.reduce((n, s) => n + s.length, 0);
    value[questionId] = { answers: strings };
  }
  if (total > MAX_TOTAL_LENGTH) return { error: 'questionAnswer is too large' };
  return { value: { codexRequestId, answers: value } };
}
