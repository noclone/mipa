import { WebLinksAddon } from '@xterm/addon-web-links';

export type LinkActivation = Pick<MouseEvent, 'ctrlKey'>;

export const openOnCtrlClick =
  (open: (url: string) => void) =>
  (event: LinkActivation, url: string): void => {
    if (event.ctrlKey) {
      open(url);
    }
  };

export const createTerminalLinks = (open: (url: string) => void): WebLinksAddon =>
  new WebLinksAddon(openOnCtrlClick(open));
