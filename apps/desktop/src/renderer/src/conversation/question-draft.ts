import type { Question, QuestionAnswers } from '@mipa/protocol';

export interface QuestionDraft {
  readonly selected: readonly string[];
  readonly other: string;
}

export const EMPTY_DRAFT: QuestionDraft = { selected: [], other: '' };

export interface QuestionProgress {
  readonly requestId: string;
  readonly drafts: ReadonlyMap<string, QuestionDraft>;
  readonly index: number;
  readonly collapsed: boolean;
}

export const progressFor = (saved: QuestionProgress | null, requestId: string): QuestionProgress =>
  saved?.requestId === requestId ? saved : { requestId, drafts: new Map(), index: 0, collapsed: false };

export const withDraft = (progress: QuestionProgress, question: string, draft: QuestionDraft): QuestionProgress => ({
  ...progress,
  drafts: new Map(progress.drafts).set(question, draft),
});

export const toggleOption = (question: Question, draft: QuestionDraft, label: string): QuestionDraft => {
  if (!question.multiSelect) {
    return { selected: draft.selected.includes(label) ? [] : [label], other: '' };
  }
  const selected = draft.selected.includes(label)
    ? draft.selected.filter((candidate) => candidate !== label)
    : [...draft.selected, label];
  return { ...draft, selected };
};

export const setOther = (question: Question, draft: QuestionDraft, other: string): QuestionDraft =>
  question.multiSelect || other.trim() === '' ? { ...draft, other } : { selected: [], other };

export const draftAnswer = (question: Question, draft: QuestionDraft): string | null => {
  const labels = question.options.map((option) => option.label).filter((label) => draft.selected.includes(label));
  const parts = draft.other.trim() === '' ? labels : [...labels, draft.other.trim()];
  return parts.length === 0 ? null : parts.join(', ');
};

export const collectAnswers = (
  questions: readonly Question[],
  drafts: ReadonlyMap<string, QuestionDraft>,
): QuestionAnswers | null => {
  const answers: QuestionAnswers = {};
  for (const question of questions) {
    const answer = draftAnswer(question, drafts.get(question.question) ?? EMPTY_DRAFT);
    if (answer === null) {
      return null;
    }
    answers[question.question] = answer;
  }
  return answers;
};

export type QuestionStep =
  | { readonly kind: 'go'; readonly index: number }
  | { readonly kind: 'submit'; readonly answers: QuestionAnswers };

export const nextStep = (
  questions: readonly Question[],
  drafts: ReadonlyMap<string, QuestionDraft>,
  index: number,
): QuestionStep => {
  if (index < questions.length - 1) {
    return { kind: 'go', index: index + 1 };
  }
  const answers = collectAnswers(questions, drafts);
  if (answers !== null) {
    return { kind: 'submit', answers };
  }
  const unanswered = questions.findIndex(
    (question) => draftAnswer(question, drafts.get(question.question) ?? EMPTY_DRAFT) === null,
  );
  return { kind: 'go', index: unanswered };
};

const DIGIT_CODE = /^(?:Digit|Numpad)([1-9])$/;

export const optionAtCode = (question: Question, code: string): string | null => {
  const digit = DIGIT_CODE.exec(code)?.[1];
  return digit === undefined ? null : (question.options[Number(digit) - 1]?.label ?? null);
};
