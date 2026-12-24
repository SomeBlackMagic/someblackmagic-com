import type { Post } from './posts-data'
import type { Locale } from './locales'

export interface TagCount {
  tag: string
  count: number
}

export function tagPath(locale: Locale, tag: string): string {
  return `/${locale}/tags/${encodeURIComponent(tag)}`
}

/** Tags used in the given posts, most used first, then alphabetically */
export function countTags(posts: Post[]): TagCount[] {
  const counts = new Map<string, number>()
  for (const post of posts) {
    for (const tag of new Set(post.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}
