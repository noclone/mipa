import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const SHIMMED_COMMANDS = ['xclip', 'wl-copy', 'pbcopy'] as const;
export type ShimmedCommand = (typeof SHIMMED_COMMANDS)[number];

export const ORIGINAL_PATH_VARIABLE = 'MIPA_ORIGINAL_PATH';
export const INBOX_VARIABLE = 'MIPA_CLIPBOARD_INBOX';
export const CONVERSATION_VARIABLE = 'MIPA_CONVERSATION_ID';

const FIND_REAL = (name: string): string => `name=${name}
real=
old_ifs=$IFS
IFS=:
for dir in $${ORIGINAL_PATH_VARIABLE}; do
  if [ -n "$dir" ] && [ -x "$dir/$name" ] && ! grep -qsF ${ORIGINAL_PATH_VARIABLE} "$dir/$name"; then
    real="$dir/$name"
    break
  fi
done
IFS=$old_ifs
if [ -z "$real" ]; then
  echo "$name: command not found" >&2
  exit 127
fi
`;

const RECORD = `record() {
  if [ -z "$${INBOX_VARIABLE}" ] || [ -z "$${CONVERSATION_VARIABLE}" ] || [ ! -d "$${INBOX_VARIABLE}" ]; then
    return 1
  fi
  stamp=$(date +%s%N)
  partial="$${INBOX_VARIABLE}/.$${CONVERSATION_VARIABLE}.$stamp.$$.partial"
  final="$${INBOX_VARIABLE}/$${CONVERSATION_VARIABLE}.$stamp.$$.copy"
  return 0
}
`;

const PIPE_STDIN = `if record; then
  umask 077
  tee "$partial" | "$real" "$@"
  status=$?
  mv "$partial" "$final"
  exit $status
fi
exec "$real" "$@"
`;

const XCLIP = `${FIND_REAL('xclip')}${RECORD}copy=1
clipboard=0
files=0
expect=
for arg in "$@"; do
  if [ -n "$expect" ]; then
    if [ "$expect" = selection ]; then
      case "$arg" in c*) clipboard=1 ;; *) clipboard=0 ;; esac
    fi
    expect=
    continue
  fi
  case "$arg" in
    -se|-sel|-sele|-selec|-select|-selecti|-selectio|-selection) expect=selection ;;
    -t|-ta|-tar|-targ|-targe|-target|-d|-di|-dis|-disp|-displ|-displa|-display|-l|-lo|-loo|-loop|-loops) expect=value ;;
    -o|-ou|-out|-outp|-outpu|-output) copy=0 ;;
    -*) ;;
    *) files=1 ;;
  esac
done
if [ "$copy" = 1 ] && [ "$clipboard" = 1 ] && [ "$files" = 0 ]; then
${PIPE_STDIN.replace(/^/gm, '  ').trimEnd()}
fi
exec "$real" "$@"
`;

const WL_COPY = `${FIND_REAL('wl-copy')}${RECORD}copy=1
text=0
expect=0
for arg in "$@"; do
  if [ "$expect" = 1 ]; then
    expect=0
    continue
  fi
  case "$arg" in
    -c|--clear|-p|--primary|-h|--help|-v|--version) copy=0 ;;
    -t|--type|-s|--seat) expect=1 ;;
    --) ;;
    -*) ;;
    *) text=1 ;;
  esac
done
if [ "$copy" = 1 ] && [ "$text" = 0 ]; then
${PIPE_STDIN.replace(/^/gm, '  ').trimEnd()}
fi
if [ "$copy" = 1 ] && [ "$text" = 1 ] && record; then
  umask 077
  expect=0
  words=
  for arg in "$@"; do
    if [ "$expect" = 1 ]; then
      expect=0
      continue
    fi
    case "$arg" in
      -t|--type|-s|--seat) expect=1 ;;
      -*) ;;
      *) if [ -z "$words" ]; then words=$arg; else words="$words $arg"; fi ;;
    esac
  done
  printf '%s' "$words" > "$partial"
  "$real" "$@"
  status=$?
  mv "$partial" "$final"
  exit $status
fi
exec "$real" "$@"
`;

const PBCOPY = `${FIND_REAL('pbcopy')}${RECORD}${PIPE_STDIN}`;

export const shimScript = (command: ShimmedCommand): string => {
  const body = command === 'xclip' ? XCLIP : command === 'wl-copy' ? WL_COPY : PBCOPY;
  return `#!/bin/sh\n${body}`;
};

export const writeShims = async (directory: string): Promise<void> => {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const command of SHIMMED_COMMANDS) {
    const target = path.join(directory, command);
    const temporary = `${target}.tmp-${process.pid}`;
    await writeFile(temporary, shimScript(command), { mode: 0o700 });
    await chmod(temporary, 0o700);
    await rename(temporary, target);
  }
};

export const shimEnvironment = (
  baseEnv: Readonly<Record<string, string | undefined>>,
  shimDirectory: string,
  inbox: string,
  conversationId: string,
): Record<string, string> => {
  const original = baseEnv.PATH ?? '';
  return {
    PATH: original === '' ? shimDirectory : `${shimDirectory}:${original}`,
    [ORIGINAL_PATH_VARIABLE]: original,
    [INBOX_VARIABLE]: inbox,
    [CONVERSATION_VARIABLE]: conversationId,
  };
};
