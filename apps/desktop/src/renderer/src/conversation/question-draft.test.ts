import type { Question } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  collectAnswers,
  draftAnswer,
  EMPTY_DRAFT,
  nextStep,
  optionAtCode,
  progressFor,
  setOther,
  toggleOption,
  withDraft,
} from './question-draft';

const question = (multiSelect: boolean, text = 'Which?'): Question => ({
  question: text,
  header: '',
  options: ['Apple', 'Pear', 'Plum'].map((label) => ({ label, description: '', preview: null })),
  multiSelect,
});

describe('question drafts', () => {
  it('keeps one option, or a typed answer, for a single choice', () => {
    const single = question(false);
    const picked = toggleOption(single, EMPTY_DRAFT, 'Pear');
    expect(draftAnswer(single, picked)).toBe('Pear');
    expect(draftAnswer(single, toggleOption(single, picked, 'Plum'))).toBe('Plum');
    expect(draftAnswer(single, toggleOption(single, picked, 'Pear'))).toBeNull();
    const typed = setOther(single, picked, 'Kiwi');
    expect(typed).toEqual({ selected: [], other: 'Kiwi' });
    expect(toggleOption(single, typed, 'Apple')).toEqual({ selected: ['Apple'], other: '' });
    expect(setOther(single, picked, '  ')).toEqual({ selected: ['Pear'], other: '  ' });
  });

  it('joins the chosen options in their listed order, then the typed answer, for a multiple choice', () => {
    const multi = question(true);
    let draft = toggleOption(multi, EMPTY_DRAFT, 'Plum');
    draft = toggleOption(multi, draft, 'Apple');
    draft = setOther(multi, draft, ' Kiwi ');
    expect(draftAnswer(multi, draft)).toBe('Apple, Plum, Kiwi');
    expect(draftAnswer(multi, toggleOption(multi, draft, 'Apple'))).toBe('Plum, Kiwi');
  });

  it('collects the answers only once every question has one', () => {
    const first = question(false, 'First?');
    const second = question(true, 'Second?');
    const drafts = new Map([['First?', toggleOption(first, EMPTY_DRAFT, 'Apple')]]);
    expect(collectAnswers([first, second], drafts)).toBeNull();
    drafts.set('Second?', setOther(second, EMPTY_DRAFT, 'None'));
    expect(collectAnswers([first, second], drafts)).toEqual({ 'First?': 'Apple', 'Second?': 'None' });
  });

  it('goes to the next question, then submits from the last one or comes back to the first unanswered one', () => {
    const first = question(false, 'First?');
    const second = question(true, 'Second?');
    const third = question(false, 'Third?');
    const drafts = new Map([['Third?', toggleOption(third, EMPTY_DRAFT, 'Plum')]]);
    expect(nextStep([first, second, third], drafts, 0)).toEqual({ kind: 'go', index: 1 });
    expect(nextStep([first, second, third], drafts, 2)).toEqual({ kind: 'go', index: 0 });
    drafts.set('First?', toggleOption(first, EMPTY_DRAFT, 'Pear'));
    expect(nextStep([first, second, third], drafts, 2)).toEqual({ kind: 'go', index: 1 });
    drafts.set('Second?', setOther(second, EMPTY_DRAFT, 'Fig'));
    expect(nextStep([first, second, third], drafts, 2)).toEqual({
      kind: 'submit',
      answers: { 'First?': 'Pear', 'Second?': 'Fig', 'Third?': 'Plum' },
    });
    expect(nextStep([first], new Map([['First?', toggleOption(first, EMPTY_DRAFT, 'Apple')]]), 0)).toEqual({
      kind: 'submit',
      answers: { 'First?': 'Apple' },
    });
  });

  it('picks an option by the physical digit key, whatever the keyboard layout', () => {
    expect(optionAtCode(question(false), 'Digit2')).toBe('Pear');
    expect(optionAtCode(question(false), 'Numpad3')).toBe('Plum');
    expect(optionAtCode(question(false), 'Digit9')).toBeNull();
    expect(optionAtCode(question(false), 'Digit0')).toBeNull();
    expect(optionAtCode(question(false), 'KeyA')).toBeNull();
  });
});

describe('question progress', () => {
  it('keeps the drafts, the question shown and the fold of the same request', () => {
    const fresh = progressFor(null, 'request-1');
    expect(fresh).toEqual({ requestId: 'request-1', drafts: new Map(), index: 0, collapsed: false });
    const typed = { ...withDraft(fresh, 'Which?', { selected: [], other: 'Kiwi' }), index: 1, collapsed: true };
    expect(progressFor(typed, 'request-1')).toBe(typed);
    expect(typed.drafts.get('Which?')).toEqual({ selected: [], other: 'Kiwi' });
    expect(fresh.drafts.size).toBe(0);
  });

  it('starts afresh for another request', () => {
    const typed = withDraft(progressFor(null, 'request-1'), 'Which?', { selected: ['Pear'], other: '' });
    expect(progressFor(typed, 'request-2')).toEqual({
      requestId: 'request-2',
      drafts: new Map(),
      index: 0,
      collapsed: false,
    });
  });
});
