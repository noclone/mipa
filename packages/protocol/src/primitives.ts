import { z } from 'zod';

export const Name = z.string().trim().min(1).max(200);

export const AbsolutePath = z.string().startsWith('/', { message: 'must be an absolute path' });

export const Index = z.number().int().nonnegative();

export const ImageMediaType = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export type ImageMediaType = z.infer<typeof ImageMediaType>;
