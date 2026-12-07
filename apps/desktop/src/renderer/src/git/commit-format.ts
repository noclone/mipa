const DATE_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'long' };

export const formatCommitDate = (milliseconds: number): string =>
  new Date(milliseconds).toLocaleString('en-US', DATE_FORMAT);

export const messageBody = (subject: string, message: string): string =>
  message.startsWith(subject) ? message.slice(subject.length).trim() : message;
