import { RESERVED_ENV_NAMES } from '@mipa/protocol';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type ParsedEnv =
  | { readonly kind: 'ok'; readonly env: Record<string, string> }
  | { readonly kind: 'error'; readonly message: string };

export const parseEnv = (text: string): ParsedEnv => {
  const env: Record<string, string> = {};
  const lines = text.split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const equals = line.indexOf('=');
    const name = equals === -1 ? line : line.slice(0, equals).trim();
    if (equals === -1 || !NAME.test(name)) {
      return {
        kind: 'error',
        message: `Line ${index + 1}: write NAME=value, with a name made of letters, digits and _.`,
      };
    }
    if (RESERVED_ENV_NAMES.includes(name)) {
      return { kind: 'error', message: `Line ${index + 1}: mipa sets ${name} itself.` };
    }
    if (Object.hasOwn(env, name)) {
      return { kind: 'error', message: `Line ${index + 1}: ${name} is already set above.` };
    }
    env[name] = line.slice(equals + 1).trim();
  }
  return { kind: 'ok', env };
};

export const formatEnv = (env: Readonly<Record<string, string>>): string =>
  Object.entries(env)
    .map(([name, value]) => `${name}=${value}`)
    .join('\n');
