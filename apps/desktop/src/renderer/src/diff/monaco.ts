import 'monaco-editor/features/codeEditor/register.js';
import 'monaco-editor/features/diffEditor/register.js';
import 'monaco-editor/features/codicon/register.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/features/clipboard/register.js';
import 'monaco-editor/features/contextmenu/register.js';
import 'monaco-editor/features/bracketMatching/register.js';
import 'monaco-editor/features/wordOperations/register.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/basic-languages/monaco.contribution.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import * as monaco from 'monaco-editor/editor.js';

export { monaco };

export const MIPA_THEME = 'mipa-dark';

const FONT_FAMILY = "'Geist Mono Variable', ui-monospace, monospace";

let installed = false;

export const installMonaco = (): void => {
  if (installed) {
    return;
  }
  installed = true;
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  monaco.editor.defineTheme(MIPA_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#141414',
      'editorGutter.background': '#141414',
      'editor.lineHighlightBackground': '#00000000',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#6b6b6b',
      'editorLineNumber.activeForeground': '#acacac',
      'scrollbarSlider.background': '#ffffff24',
      'scrollbarSlider.hoverBackground': '#ffffff3d',
      'scrollbarSlider.activeBackground': '#ffffff52',
      'diffEditor.border': '#ffffff12',
    },
  });
};

export const SHARED_DIFF_OPTIONS: monaco.editor.IStandaloneDiffEditorConstructionOptions = {
  theme: MIPA_THEME,
  readOnly: true,
  originalEditable: false,
  automaticLayout: true,
  fontFamily: FONT_FAMILY,
  fontSize: 12,
  lineHeight: 18,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderOverviewRuler: true,
  contextmenu: true,
  stickyScroll: { enabled: false },
  renderMarginRevertIcon: false,
  diffWordWrap: 'off',
  ignoreTrimWhitespace: false,
  hideUnchangedRegions: { enabled: false },
};

export const modelUri = (scope: string, path: string): monaco.Uri =>
  monaco.Uri.from({ scheme: 'mipa-diff', authority: scope, path: `/${path}` });

export const CODE_EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: MIPA_THEME,
  automaticLayout: true,
  fontFamily: FONT_FAMILY,
  fontSize: 12,
  lineHeight: 18,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  stickyScroll: { enabled: false },
  contextmenu: true,
  glyphMargin: false,
  folding: false,
  wordWrap: 'off',
  overviewRulerLanes: 0,
  scrollbar: { alwaysConsumeMouseWheel: true },
};
