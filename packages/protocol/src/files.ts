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

export const joinRelativePath = (directory: RelativePath, name: string): RelativePath =>
  directory === '' ? name : `${directory}/${name}`;

export const parentRelativePath = (path: RelativePath): RelativePath => {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
};
