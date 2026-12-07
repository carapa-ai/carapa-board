import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownContent } from './markdown-content';

const block =
  '```askuserquestion\n' +
  JSON.stringify({
    questions: [
      {
        header: 'Pick',
        question: 'Which one?',
        options: [{ label: 'Alpha' }, { label: 'Beta' }],
      },
    ],
  }) +
  '\n```';

function renderCard(send: () => void | Promise<unknown>) {
  const onSendMessage = vi.fn(send);
  render(
    <MarkdownContent onSendMessage={onSendMessage}>{block}</MarkdownContent>,
  );
  return {
    onSendMessage,
    alpha: () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Alpha' }),
    beta: () => screen.getByRole<HTMLButtonElement>('button', { name: 'Beta' }),
  };
}

describe('QuestionCard send result', () => {
  it('re-enables the card and allows resending after a rejected send', async () => {
    const { onSendMessage, alpha, beta } = renderCard(() =>
      Promise.reject(new Error('boom')),
    );
    fireEvent.click(alpha());
    await waitFor(() => expect(alpha().disabled).toBe(false));
    expect(beta().disabled).toBe(false);
    expect(alpha().className).toContain('bg-blue-500/20');
    fireEvent.click(alpha());
    expect(onSendMessage).toHaveBeenCalledTimes(2);
  });

  it('stays disabled after a resolved send', async () => {
    const { onSendMessage, alpha, beta } = renderCard(() => Promise.resolve());
    fireEvent.click(alpha());
    await Promise.resolve();
    expect(alpha().disabled).toBe(true);
    expect(beta().disabled).toBe(true);
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('stays disabled after a void callback', () => {
    const { onSendMessage, alpha, beta } = renderCard(() => undefined);
    fireEvent.click(alpha());
    expect(alpha().disabled).toBe(true);
    expect(beta().disabled).toBe(true);
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });
});

const CUSTOM = '[data-ui="ask-user-question-custom-answer"]';

describe('QuestionCard answered restore with equal headers', () => {
  const form =
    '```askuserquestion\n' +
    JSON.stringify({
      questions: [
        {
          header: 'Question',
          question: 'Single?',
          options: [{ label: 'Option A' }, { label: 'Option B' }],
        },
        {
          header: 'Question',
          question: 'Multi?',
          multiSelect: true,
          options: [{ label: 'Box 1' }, { label: 'Box 2' }],
        },
      ],
    }) +
    '\n```';
  const renderAnswered = (answer: string) =>
    render(<MarkdownContent questionAnswer={answer}>{form}</MarkdownContent>);
  const selected = (name: string) =>
    screen.getByRole('button', { name }).className.includes('bg-blue-500/20');

  it('restores each question from its own line', () => {
    renderAnswered('Question: Option A\nQuestion: Box 1');
    expect(selected('Option A')).toBe(true);
    expect(selected('Box 1')).toBe(true);
    expect(selected('Box 2')).toBe(false);
  });

  it('restores checkboxes next to a typed answer on another question', () => {
    renderAnswered('[Question] (custom): typed\nQuestion: Box 1, Box 2');
    expect(selected('Option A')).toBe(false);
    expect(selected('Box 1')).toBe(true);
    expect(selected('Box 2')).toBe(true);
    const typed = document.querySelectorAll(CUSTOM);
    expect(typed).toHaveLength(1);
    expect(
      screen.getByText('Single?').parentElement?.querySelector(CUSTOM)
        ?.textContent,
    ).toBe('typed');
  });

  it('restores a typed-only answer on a multi-select question as answered', () => {
    render(
      <MarkdownContent questionAnswer="[Question] (custom): typed">
        {form
          .replace('"multiSelect":true,', '')
          .replace(
            '"question":"Single?"',
            '"question":"Single?","multiSelect":true',
          )}
      </MarkdownContent>,
    );
    // The typed line is restored (card locked), without selecting any option.
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Box 1' }).disabled,
    ).toBe(true);
    expect(selected('Box 1')).toBe(false);
    expect(selected('Option A')).toBe(false);
  });

  it('does not let a typed-only question take a later question label', () => {
    const yesNo = (question: string) => ({
      header: 'Question',
      question,
      options: [{ label: 'Yes' }, { label: 'No' }],
    });
    render(
      <MarkdownContent
        questionAnswer={'[Question] (custom): maybe\nQuestion: Yes'}
      >
        {'```askuserquestion\n' +
          JSON.stringify({ questions: [yesNo('A?'), yesNo('B?')] }) +
          '\n```'}
      </MarkdownContent>,
    );
    const yes = screen
      .getAllByRole('button', { name: 'Yes' })
      .map((b) => b.className.includes('bg-blue-500/20'));
    expect(yes).toEqual([false, true]);
  });

  it('restores picks and typed line of a multi-select after an unanswered single', () => {
    renderAnswered('Question: Box 1, Box 2\n[Question] (custom): typed');
    expect(selected('Box 1')).toBe(true);
    expect(selected('Box 2')).toBe(true);
    expect(selected('Option A')).toBe(false);
    expect(selected('Option B')).toBe(false);
  });

  it('leaves an unanswered multi-select empty before an answered single', () => {
    const [single, multi] = JSON.parse(
      form.slice(form.indexOf('{'), form.lastIndexOf('}') + 1),
    ).questions;
    const reordered =
      '```askuserquestion\n' +
      JSON.stringify({ questions: [multi, single] }) +
      '\n```';
    render(
      <MarkdownContent questionAnswer="Question: Option A">
        {reordered}
      </MarkdownContent>,
    );
    expect(selected('Option A')).toBe(true);
    expect(selected('Box 1')).toBe(false);
  });

  it('restores distinct-header forms as before', () => {
    const distinct = form
      .replace(
        '"header":"Question","question":"Single?"',
        '"header":"One","question":"Single?"',
      )
      .replace(
        '"header":"Question","question":"Multi?"',
        '"header":"Many","question":"Multi?"',
      );
    render(
      <MarkdownContent questionAnswer={'One: Option B\nMany: Box 1, Box 2'}>
        {distinct}
      </MarkdownContent>,
    );
    expect(selected('Option B')).toBe(true);
    expect(selected('Box 1')).toBe(true);
    expect(selected('Box 2')).toBe(true);
    expect(selected('Option A')).toBe(false);
  });

  const renderQuestions = (questions: unknown[], answer: string) =>
    render(
      <MarkdownContent questionAnswer={answer}>
        {'```askuserquestion\n' + JSON.stringify({ questions }) + '\n```'}
      </MarkdownContent>,
    );
  const multi = (...labels: string[]) => ({
    header: 'Question',
    question: 'Multi?',
    multiSelect: true,
    options: labels.map((label) => ({ label })),
  });

  it('requires the whole checkbox line to match a question', () => {
    renderQuestions(
      [
        multi('Alpha', 'Charlie'),
        { ...multi('Alpha', 'Bravo'), question: 'M2?' },
      ],
      'Question: Alpha, Bravo',
    );
    const [alpha1, alpha2] = screen.getAllByRole('button', { name: 'Alpha' });
    expect(alpha1.className).not.toContain('bg-blue-500/20');
    expect(alpha2.className).toContain('bg-blue-500/20');
    expect(selected('Bravo')).toBe(true);
  });

  it('keeps a headed typed answer off a headerless question', () => {
    renderQuestions(
      [
        { question: 'Plain?', options: [{ label: 'Yes' }] },
        { header: 'Feedback', question: 'Fb?', options: [{ label: 'Good' }] },
      ],
      '[Feedback] (custom): typed',
    );
    expect(
      screen.getByText('Plain?').parentElement?.querySelector(CUSTOM),
    ).toBeNull();
    expect(
      screen.getByText('Fb?').parentElement?.querySelector(CUSTOM)?.textContent,
    ).toBe('typed');
  });

  it('restores distinct headers answered out of order', () => {
    const one = {
      header: 'One',
      question: 'O?',
      options: [{ label: 'Option A' }, { label: 'Option B' }],
    };
    const many = {
      header: 'Many',
      question: 'M?',
      multiSelect: true,
      options: [{ label: 'Box 1' }, { label: 'Box 2' }],
    };
    renderQuestions([one, many], 'Many: Box 1\nOne: Option B');
    expect(selected('Option B')).toBe(true);
    expect(selected('Box 1')).toBe(true);
  });

  it('restores a typed answer of a question without options', () => {
    renderQuestions([{ question: 'Free?' }], '(custom): typed');
    expect(document.querySelector(CUSTOM)?.textContent).toBe('typed');
  });

  it('keeps the typed line of a multi-select off a later unanswered question', () => {
    const single = {
      header: 'Question',
      question: 'Single?',
      options: [{ label: 'Option A' }, { label: 'Option B' }],
    };
    const later = [single, { ...multi('Box 3', 'Box 4'), question: 'M2?' }];
    for (const next of later) {
      const { unmount } = renderQuestions(
        [multi('Box 1', 'Box 2'), next],
        'Question: Box 1\n[Question] (custom): t',
      );
      expect(selected('Box 1')).toBe(true);
      expect(
        screen.getByText('Multi?').parentElement?.querySelector(CUSTOM)
          ?.textContent,
      ).toBe('t');
      expect(document.querySelectorAll(CUSTOM)).toHaveLength(1);
      unmount();
    }
  });

  it('restores distinct-header picks that follow a typed line', () => {
    const one = {
      header: 'One',
      question: 'O?',
      options: [{ label: 'Option A' }, { label: 'Option B' }],
    };
    const many = {
      header: 'Many',
      question: 'M?',
      multiSelect: true,
      options: [{ label: 'Box 1' }, { label: 'Box 2' }],
    };
    renderQuestions(
      [one, many],
      '[Many] (custom): extra\nOne: Option B\nMany: Box 1',
    );
    expect(selected('Option B')).toBe(true);
    expect(selected('Box 1')).toBe(true);
    expect(
      screen.getByText('M?').parentElement?.querySelector(CUSTOM)?.textContent,
    ).toBe('extra');
  });

  it('keeps marking every label named in a line with a comma label', () => {
    renderQuestions(
      [
        {
          header: 'Many',
          question: 'M?',
          multiSelect: true,
          options: [
            { label: 'Salt' },
            { label: 'Pepper' },
            { label: 'Salt, Pepper' },
          ],
        },
      ],
      'Many: Salt, Pepper',
    );
    for (const name of ['Salt', 'Pepper', 'Salt, Pepper'])
      expect(selected(name)).toBe(true);
  });

  it('restores picks of a distinct header whose label ends in a space', () => {
    renderQuestions(
      [
        {
          header: 'Many',
          question: 'M?',
          multiSelect: true,
          options: [{ label: 'Salt' }, { label: 'Pepper ' }],
        },
      ],
      'Many: Salt, Pepper ',
    );
    expect(selected('Salt')).toBe(true);
    expect(selected('Pepper')).toBe(true);
  });

  it('keeps option order for overlapping distinct headers', () => {
    renderQuestions(
      [
        {
          header: 'Delivery: Speed',
          question: 'D1?',
          options: [{ label: 'Fast' }],
        },
        {
          header: 'Delivery',
          question: 'D2?',
          options: [{ label: 'Standard' }, { label: 'Speed: Fast' }],
        },
      ],
      'Delivery: Speed: Fast\nDelivery: Standard',
    );
    expect(selected('Fast')).toBe(true);
    expect(selected('Standard')).toBe(true);
    expect(selected('Speed: Fast')).toBe(false);
  });

  it('restores a headerless checkbox question from its own line', () => {
    renderQuestions(
      [
        {
          header: 'Settings',
          question: 'S?',
          multiSelect: true,
          options: [{ label: 'Fast' }, { label: 'Log' }],
        },
        {
          question: 'N?',
          multiSelect: true,
          options: [
            { label: 'Log' },
            { label: 'Notify' },
            { label: 'Archive' },
          ],
        },
      ],
      'Settings: Fast, Log\nNotify, Archive',
    );
    const card = screen.getByText('N?').parentElement as HTMLElement;
    const on = (name: string) =>
      Array.from(card.querySelectorAll('button'))
        .find((b) => b.textContent === name)
        ?.className.includes('bg-blue-500/20');
    expect(on('Log')).toBe(false);
    expect(on('Notify')).toBe(true);
    expect(on('Archive')).toBe(true);
  });

  it('takes the first prefixed line for a distinct-header checkbox question', () => {
    renderQuestions(
      [
        { header: 'Mode: Quiet', question: 'Q?', options: [{ label: 'On' }] },
        { header: 'Mode: Alert', question: 'A?', options: [{ label: 'On' }] },
        {
          header: 'Mode',
          question: 'M?',
          multiSelect: true,
          options: [{ label: 'Alert: On' }, { label: 'Off' }],
        },
      ],
      'Mode: Quiet: On\nMode: Alert: On',
    );
    const card = screen.getByText('M?').parentElement as HTMLElement;
    expect(card.querySelector('button.bg-blue-500\\/20')).toBeNull();
  });

  it('leaves an unanswered question empty', () => {
    renderAnswered('Question: Box 2');
    expect(selected('Option A')).toBe(false);
    expect(selected('Box 2')).toBe(true);
  });
});

describe('QuestionCard answered restore from stored answers', () => {
  const form =
    '```askuserquestion\n' +
    JSON.stringify({
      codexRequestId: 'req-1',
      questions: [
        {
          id: 'q1',
          header: 'Question',
          question: 'Single?',
          options: [{ label: 'Option A' }, { label: 'Option B' }],
        },
        {
          id: 'q2',
          header: 'Question',
          question: 'Multi?',
          multiSelect: true,
          isOther: true,
          options: [{ label: 'Box 1' }, { label: 'Box 2' }],
        },
      ],
    }) +
    '\n```';
  // The text is unrelated to the answers: only the stored answers can explain the form.
  const renderStored = (answers: Record<string, { answers: string[] }>) =>
    render(
      <MarkdownContent questionAnswer={{ text: 'Done.', answers }}>
        {form}
      </MarkdownContent>,
    );
  const selected = (name: string) =>
    screen.getByRole('button', { name }).className.includes('bg-blue-500/20');
  const typedOf = (question: string) =>
    screen.getByText(question).parentElement?.querySelector(CUSTOM)
      ?.textContent;

  it('restores equal-header questions by question id', () => {
    renderStored({
      q1: { answers: ['Option B'] },
      q2: { answers: ['Box 1', 'Box 2', 'typed'] },
    });
    expect(selected('Option A')).toBe(false);
    expect(selected('Option B')).toBe(true);
    expect(selected('Box 1')).toBe(true);
    expect(selected('Box 2')).toBe(true);
    expect(typedOf('Multi?')).toBe('typed');
    expect(typedOf('Single?')).toBeUndefined();
  });

  it('leaves the unanswered first question empty', () => {
    renderStored({ q2: { answers: ['Box 2'] } });
    expect(selected('Option A')).toBe(false);
    expect(selected('Option B')).toBe(false);
    expect(selected('Box 2')).toBe(true);
    expect(selected('Box 1')).toBe(false);
  });

  it('restores the typed answer of a single-select question', () => {
    renderStored({ q1: { answers: ['my own'] } });
    expect(selected('Option A')).toBe(false);
    expect(typedOf('Single?')).toBe('my own');
  });
});

describe('QuestionCard question text', () => {
  const questionBlock = (question: string, options = ['Yes', 'No']) =>
    '```askuserquestion\n' +
    JSON.stringify({
      questions: [
        {
          header: 'Check',
          question,
          options: options.map((label) => ({ label })),
        },
      ],
    }) +
    '\n```';

  it('renders Markdown in the question and keeps nested fences plain', () => {
    const { container } = render(
      <MarkdownContent>
        {questionBlock(
          '### Table Test\n\n| Stage | Status |\n| :--- | :--- |\n| A | ok |\n\n```json\n{"a":1}\n```\n\n```askuserquestion\n{"questions":[{"question":"inner","options":[{"label":"Nested"}]}]}\n```',
        )}
      </MarkdownContent>,
    );
    const card = container.querySelector('[data-ui="ask-user-question-card"]')!;
    expect(card.querySelector('h3')?.textContent).toBe('Table Test');
    expect(card.querySelector('table')).not.toBeNull();
    expect(card.querySelector('pre code')).not.toBeNull();
    expect(card.textContent).not.toContain('###');
    expect(card.textContent).not.toContain('| Stage');
    expect(
      container.querySelectorAll('[data-ui="ask-user-question-card"]'),
    ).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Nested' })).toBeNull();
  });

  it('keeps a plain question as one paragraph', () => {
    render(<MarkdownContent>{questionBlock('Which one?')}</MarkdownContent>);
    expect(screen.getByText('Which one?').tagName).toBe('P');
  });
});
