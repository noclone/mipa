import { describe, expect, it } from 'vitest';
import { parseTaskNotification } from './task-notifications';

describe('parseTaskNotification', () => {
  it('reads the task, its tool call, its status and its summary, unescaped', () => {
    expect(
      parseTaskNotification(
        '<system-reminder>notice</system-reminder>\n<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/tmp/b1.output</output-file>\n<status>completed</status>\n<summary>Background command "a &amp;&amp; b &gt; c" completed (exit code 0)</summary>\n</task-notification>',
      ),
    ).toEqual({
      taskId: 'b1',
      toolUseId: 'toolu_1',
      status: 'completed',
      summary: 'Background command "a && b > c" completed (exit code 0)',
      result: null,
    });
  });

  it('reads the result an agent returned', () => {
    expect(
      parseTaskNotification(
        '<task-notification><status>completed</status><summary>Agent "Mockups" finished</summary><result>Three &lt;mockups&gt; ready</result></task-notification>',
      ),
    ).toMatchObject({ summary: 'Agent "Mockups" finished', result: 'Three <mockups> ready' });
  });

  it('counts any end other than completed or failed as stopped', () => {
    expect(parseTaskNotification('<task-notification><status>killed</status></task-notification>')).toEqual({
      taskId: null,
      toolUseId: null,
      status: 'stopped',
      summary: '',
      result: null,
    });
  });

  it('ignores a text that is not a task notification', () => {
    expect(parseTaskNotification('hello')).toBeNull();
    expect(parseTaskNotification('<task-notification><task-id>b1</task-id></task-notification>')).toBeNull();
  });
});
