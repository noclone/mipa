import { z } from 'zod';

export const RelativePath = z
  .string()
  .refine(
    (value) =>
      value === '' || value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
    'must be a path inside the project, relative to its root',
  );
export type RelativePath = z.infer<typeof RelativePath>;

export const FileKind = z.enum(['directory', 'file']);
export type FileKind = z.infer<typeof FileKind>;

export const FileEntry = z.object({
  name: z.string().min(1),
  kind: FileKind,
  ignored: z.boolean(),
});
export type FileEntry = z.infer<typeof FileEntry>;

export const FileMatch = z.object({
  path: RelativePath,
  kind: FileKind,
});
export type FileMatch = z.infer<typeof FileMatch>;

export const FILE_SEARCH_LIMIT = 500;

export const MAX_FILE_TEXT_BYTES = 4 * 1024 * 1024;

export const MAX_FILE_IMAGE_BYTES = 8 * 1024 * 1024;

export const FileVersion = z.string().min(1).brand<'FileVersion'>();
export type FileVersion = z.infer<typeof FileVersion>;

export const FileContent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string(), version: FileVersion }),
  z.object({ kind: z.literal('image'), mediaType: z.string().min(1), data: z.string() }),
  z.object({ kind: z.literal('binary') }),
  z.object({ kind: z.literal('tooLarge'), size: z.number().int().nonnegative() }),
]);
export type FileContent = z.infer<typeof FileContent>;

export const FileWriteOutcome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saved'), version: FileVersion }),
  z.object({ kind: z.literal('changedOnDisk') }),
]);
export type FileWriteOutcome = z.infer<typeof FileWriteOutcome>;

export const joinRelativePath = (directory: RelativePath, name: string): RelativePath =>
  directory === '' ? name : `${directory}/${name}`;

export const parentRelativePath = (path: RelativePath): RelativePath => {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
};
