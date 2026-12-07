import { describe, expect, it } from 'vitest';
import { configDirectory, defaultDaemonPaths, profileName } from './paths';

describe('profiles', () => {
  it('keeps the plain mipa folders without a profile, and suffixes them for one', () => {
    const env = { XDG_RUNTIME_DIR: '/run/user/1', XDG_STATE_HOME: '/state', XDG_CONFIG_HOME: '/cfg' };
    expect(profileName(env)).toBe('mipa');
    expect(defaultDaemonPaths(env)).toEqual({ runtimeDir: '/run/user/1/mipa', stateDir: '/state/mipa' });
    const dev = { ...env, MIPA_PROFILE: 'dev' };
    expect(defaultDaemonPaths(dev)).toEqual({ runtimeDir: '/run/user/1/mipa-dev', stateDir: '/state/mipa-dev' });
    expect(configDirectory(dev)).toBe('/cfg/mipa-dev');
  });

  it('refuses a profile that is not a simple name', () => {
    expect(() => profileName({ MIPA_PROFILE: '../x' })).toThrow(/MIPA_PROFILE/);
  });
});
