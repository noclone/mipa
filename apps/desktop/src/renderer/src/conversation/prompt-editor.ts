import { baseKeymap, splitBlock } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import type { Node as ProseNode } from 'prosemirror-model';
import { EditorState, Plugin, Selection, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView, type NodeView } from 'prosemirror-view';
import { type Draft, draftFromText } from './draft';
import { docToDraft, draftToDoc, IMAGE_ATTRIBUTE, promptSchema } from './prompt-doc';

export interface PromptEditorOptions {
  readonly initial: Draft;
  readonly placeholder: string;
  readonly label: string;
  renderPill(container: HTMLElement, attachmentId: string): void;
  clearPill(container: HTMLElement): void;
  changed(draft: Draft): void;
  submit(): void;
  submitAlternate?(): boolean;
  steerQueued?(): boolean;
  pasteFiles(files: readonly File[]): boolean;
  dropFiles(files: readonly File[]): boolean;
  handleKey(event: KeyboardEvent): boolean;
  selectionChanged(): void;
}

export interface CursorText {
  readonly before: string;
  readonly after: string;
}

export interface PromptEditor {
  setDraft(draft: Draft): void;
  fill(text: string): void;
  insertImages(attachmentIds: readonly string[]): void;
  firstLineAroundCursor(): CursorText | null;
  setPlaceholder(text: string): void;
  replaceStartOfFirstLine(text: string, consumedAfterCursor: number): void;
  refreshLabels(): void;
  focus(): void;
  hasFocus(): boolean;
  destroy(): void;
}

class ImagePillView implements NodeView {
  readonly dom: HTMLElement;
  readonly #attachmentId: string;
  readonly #views: Set<ImagePillView>;
  readonly #options: PromptEditorOptions;

  constructor(node: ProseNode, options: PromptEditorOptions, views: Set<ImagePillView>) {
    this.#attachmentId = String(node.attrs.attachmentId);
    this.#options = options;
    this.#views = views;
    this.dom = document.createElement('span');
    this.dom.className = 'image-node';
    this.dom.contentEditable = 'false';
    this.dom.setAttribute(IMAGE_ATTRIBUTE, this.#attachmentId);
    this.refresh();
    views.add(this);
  }

  refresh(): void {
    this.#options.renderPill(this.dom, this.#attachmentId);
  }

  ignoreMutation(): boolean {
    return true;
  }

  stopEvent(): boolean {
    return false;
  }

  destroy(): void {
    this.#views.delete(this);
    this.#options.clearPill(this.dom);
  }
}

const isEmptyDoc = (doc: ProseNode): boolean => doc.childCount === 1 && doc.firstChild?.content.size === 0;

const placeholderPlugin = (text: () => string): Plugin =>
  new Plugin({
    props: {
      decorations: (state) =>
        isEmptyDoc(state.doc)
          ? DecorationSet.create(state.doc, [
              Decoration.node(0, state.doc.firstChild?.nodeSize ?? 2, {
                class: 'placeholder',
                'data-placeholder': text(),
              }),
            ])
          : null,
    },
  });

const filesOf = (list: FileList | null | undefined): File[] => [...(list ?? [])];

const stateFor = (draft: Draft, plugins: readonly Plugin[]): EditorState =>
  EditorState.create({ doc: draftToDoc(draft), plugins: [...plugins] });

export const createPromptEditor = (mount: HTMLElement, options: PromptEditorOptions): PromptEditor => {
  const views = new Set<ImagePillView>();
  let placeholder = options.placeholder;
  const plugins = [
    history(),
    keymap({
      Enter: () => {
        options.submit();
        return true;
      },
      'Mod-Enter': () => options.submitAlternate?.() ?? false,
      'Mod-Shift-Enter': () => options.steerQueued?.() ?? false,
      'Shift-Enter': splitBlock,
      'Mod-z': undo,
      'Mod-y': redo,
      'Mod-Shift-z': redo,
    }),
    keymap(baseKeymap),
    placeholderPlugin(() => placeholder),
  ];
  let applying = false;
  const view = new EditorView(mount, {
    state: stateFor(options.initial, plugins),
    attributes: { class: 'input', role: 'textbox', 'aria-multiline': 'true', 'aria-label': options.label },
    nodeViews: { image: (node) => new ImagePillView(node, options, views) },
    dispatchTransaction: (transaction) => {
      view.updateState(view.state.apply(transaction));
      if (transaction.docChanged && !applying) {
        options.changed(docToDraft(view.state.doc));
      }
      options.selectionChanged();
    },
    handleKeyDown: (_view, event) => options.handleKey(event),
    handlePaste: (_view, event) => options.pasteFiles(filesOf(event.clipboardData?.files)),
    handleDrop: (_view, event) => {
      const files = filesOf(event.dataTransfer?.files);
      if (files.length === 0) {
        return false;
      }
      const position = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (position !== null) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position.pos)));
      }
      return options.dropFiles(files);
    },
  });

  return {
    setDraft: (draft) => {
      applying = true;
      try {
        view.updateState(stateFor(draft, plugins));
      } finally {
        applying = false;
      }
      options.selectionChanged();
    },
    fill: (text) => {
      const transaction = view.state.tr.replaceWith(
        0,
        view.state.doc.content.size,
        draftToDoc(draftFromText(text)).content,
      );
      transaction.setSelection(Selection.atEnd(transaction.doc));
      view.dispatch(transaction.scrollIntoView());
    },
    insertImages: (attachmentIds) => {
      if (attachmentIds.length === 0) {
        return;
      }
      const nodes = attachmentIds.map((attachmentId) => promptSchema.node('image', { attachmentId }));
      const { from, to } = view.state.selection;
      view.dispatch(view.state.tr.replaceWith(from, to, nodes).scrollIntoView());
    },
    setPlaceholder: (text) => {
      placeholder = text;
      view.dispatch(view.state.tr);
    },
    firstLineAroundCursor: () => {
      const { selection } = view.state;
      const { $from } = selection;
      if (!selection.empty || $from.depth !== 1 || $from.index(0) !== 0) {
        return null;
      }
      const line = $from.parent;
      return {
        before: line.textBetween(0, $from.parentOffset, undefined, '\ufffc'),
        after: line.textBetween($from.parentOffset, line.content.size, undefined, '\ufffc'),
      };
    },
    replaceStartOfFirstLine: (text, consumedAfterCursor) => {
      const { $from } = view.state.selection;
      const start = $from.start(1);
      const end = Math.min($from.pos + consumedAfterCursor, $from.end(1));
      const transaction = view.state.tr.insertText(text, start, end);
      transaction.setSelection(TextSelection.create(transaction.doc, start + text.length));
      view.dispatch(transaction.scrollIntoView());
    },
    refreshLabels: () => {
      for (const pill of views) {
        pill.refresh();
      }
    },
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus(),
    destroy: () => view.destroy(),
  };
};
