import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ShellCommand } from './terminals';

export const USER_ZDOTDIR_VARIABLE = 'MIPA_USER_ZDOTDIR';

const SOURCE_USER_FILE = (
  file: string,
): string => `if [[ -f "$${USER_ZDOTDIR_VARIABLE}/${file}" && "$${USER_ZDOTDIR_VARIABLE}" != "$ZDOTDIR" ]]; then
  __mipa_zdotdir=$ZDOTDIR
  ZDOTDIR=$${USER_ZDOTDIR_VARIABLE}
  builtin . "$${USER_ZDOTDIR_VARIABLE}/${file}"
  ${file === '.zshenv' ? `${USER_ZDOTDIR_VARIABLE}=$ZDOTDIR\n  ` : ''}ZDOTDIR=$__mipa_zdotdir
  builtin unset __mipa_zdotdir
fi
`;

const ZSHRC = `if [[ -f "$${USER_ZDOTDIR_VARIABLE}/.zshrc" && "$${USER_ZDOTDIR_VARIABLE}" != "$ZDOTDIR" ]]; then
  ZDOTDIR=$${USER_ZDOTDIR_VARIABLE}
  builtin . "$${USER_ZDOTDIR_VARIABLE}/.zshrc"
fi
if [[ "$${USER_ZDOTDIR_VARIABLE}" == "$HOME" ]]; then
  builtin unset ZDOTDIR
else
  ZDOTDIR=$${USER_ZDOTDIR_VARIABLE}
fi
builtin unset ${USER_ZDOTDIR_VARIABLE}

if [[ -o interactive ]]; then
  __mipa_command_running=

  __mipa_preexec() {
    builtin local line=\${1:-$3}
    line=\${line//\\\\/\\\\\\\\}
    line=\${line//;/\\\\x3b}
    line=\${line//$'\\n'/\\\\x0a}
    line=\${line//$'\\r'/\\\\x0d}
    line=\${line//$'\\a'/\\\\x07}
    line=\${line//$'\\e'/\\\\x1b}
    builtin print -rn -- $'\\e]633;E;'"$line"$'\\a\\e]133;C\\a'
    __mipa_command_running=1
  }

  __mipa_precmd() {
    builtin local exit_code=$?
    if [[ -n "$__mipa_command_running" ]]; then
      builtin print -rn -- $'\\e]133;D;'"$exit_code"$'\\a'
      __mipa_command_running=
    fi
    builtin print -rn -- $'\\e]133;A\\a'
  }

  builtin typeset -ga precmd_functions preexec_functions
  precmd_functions=(__mipa_precmd \${precmd_functions:#__mipa_precmd})
  preexec_functions=(\${preexec_functions:#__mipa_preexec} __mipa_preexec)
fi
`;

export const ZSH_FILES: Readonly<Record<string, string>> = {
  '.zshenv': SOURCE_USER_FILE('.zshenv'),
  '.zprofile': SOURCE_USER_FILE('.zprofile'),
  '.zshrc': ZSHRC,
};

export const zshDirectory = (directory: string): string => path.join(directory, 'zsh');

export const writeShellIntegration = async (directory: string): Promise<void> => {
  const zsh = zshDirectory(directory);
  await mkdir(zsh, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries(ZSH_FILES)) {
    const target = path.join(zsh, name);
    const temporary = `${target}.tmp-${process.pid}`;
    await writeFile(temporary, content, { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, target);
  }
};

export const isZsh = (shell: ShellCommand): boolean => path.basename(shell.file) === 'zsh';

export const integratedEnvironment = (
  shell: ShellCommand,
  env: Readonly<Record<string, string>>,
  directory: string,
): Record<string, string> => {
  if (!isZsh(shell)) {
    return { ...env };
  }
  const home = env.HOME ?? '';
  return {
    ...env,
    [USER_ZDOTDIR_VARIABLE]: env.ZDOTDIR !== undefined && env.ZDOTDIR !== '' ? env.ZDOTDIR : home,
    ZDOTDIR: zshDirectory(directory),
  };
};
