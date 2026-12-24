import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const SERVICE_CATEGORIES = ['graffiti', 'heritage', 'fire-damage', 'industrial', 'paint-removal', 'surface-preparation'] as const;

// Projects may also be tagged 'general' for photos that don't fit a specific service page —
// shown on /work/ and /work/general/ but has no matching /services/general/ page.
const PROJECT_CATEGORIES = [...SERVICE_CATEGORIES, 'general'] as const;

const projects = defineCollection({
  loader: glob({ pattern: '**/*.json', base: './src/content/projects' }),
  schema: ({ image }) =>
    z
      .object({
        title: z.string(),
        category: z.enum(PROJECT_CATEGORIES),
        caption: z.string().optional(),
        image: image().optional(),
        imageCaption: z.string().optional(),
        before: image().optional(),
        beforeCaption: z.string().optional(),
        after: image().optional(),
        afterCaption: z.string().optional(),
        videoUrl: z.string().url().optional(),
        thumbnail: image().optional(),
      })
      .refine(
        (d) => !(d.image && (d.before || d.after)),
        { message: 'A project cannot have both "image" and "before"/"after" fields.' }
      )
      .refine(
        (d) => (d.before == null) === (d.after == null),
        { message: '"before" and "after" must both be set or both be absent.' }
      ),
});

const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      description: z.string(),
      publishDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(),
      author: z.string().default('Pro City Laser Removal'),
      category: z.enum(SERVICE_CATEGORIES),
      coverImage: image().optional(),
      featured: z.boolean().default(false),
      draft: z.boolean().default(false),
    }),
});

export const collections = { projects, blog };
