import { describe, expect, it } from 'vitest';
import { parseEnvironment, shellEnvironment } from './shell-environment';

describe('shell environment', () => {
  it('reads the variables between the markers, ignoring what the shell printed around them', () => {
    const output = `welcome!\n__MIPA_SHELL_ENVIRONMENT__PATH=/a:/b\0GREETING=a=b\0PWD=/x\0__MIPA_SHELL_ENVIRONMENT__bye`;
    expect(parseEnvironment(output)).toEqual({ PATH: '/a:/b', GREETING: 'a=b' });
    expect(parseEnvironment('nothing')).toBeNull();
  });

  it('runs a real shell, and gives up on one that does not exist', async () => {
    const env = await shellEnvironment('/bin/sh');
    expect(env?.HOME).toBe(process.env.HOME);
    expect(await shellEnvironment('/no/such/shell')).toBeNull();
  });
});
