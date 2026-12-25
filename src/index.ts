import { Hono } from 'hono'
import { marked } from 'marked'
import { posts } from './posts-data'
import { LOCALES, LOCALE_SET, detectLocale, type Locale } from './locales'
import { CATEGORY_SLUGS, CATEGORY_SLUG_SET, getCategory } from './categories'
import { countTags, tagPath } from './tags'
import { renderHome, renderCategory, renderTags, renderTag, renderPost, renderAbout, render404, gtmSnippet, type GiscusConfig } from './template'

const SITE_URL = 'https://someblackmagic.com'

type Bindings = {
  GISCUS_REPO?: string
  GISCUS_REPO_ID?: string
  GISCUS_CATEGORY?: string
  GISCUS_CATEGORY_ID?: string
  GTM_CONTAINER_ID?: string
}

function giscusConfig(env: Bindings): GiscusConfig | null {
  const { GISCUS_REPO, GISCUS_REPO_ID, GISCUS_CATEGORY, GISCUS_CATEGORY_ID } = env
  if (!GISCUS_REPO || !GISCUS_REPO_ID || !GISCUS_CATEGORY || !GISCUS_CATEGORY_ID) return null
  return { repo: GISCUS_REPO, repoId: GISCUS_REPO_ID, category: GISCUS_CATEGORY, categoryId: GISCUS_CATEGORY_ID }
}

const app = new Hono<{ Bindings: Bindings }>()

// Google Tag Manager on every HTML page, including 404s. Off unless a valid container id is configured.
app.use('*', async (c, next) => {
  await next()
  const id = c.env.GTM_CONTAINER_ID
  if (!id || !/^GTM-[A-Z0-9]+$/.test(id)) return
  if (!c.res.headers.get('Content-Type')?.startsWith('text/html')) return
  c.res = new HTMLRewriter()
    .on('head', { element: (head) => { head.append(gtmSnippet(id), { html: true }) } })
    .transform(c.res)
})

// Root: detect locale and redirect
app.get('/', (c) => {
  const locale = detectLocale(c.req.header('Accept-Language') ?? null)
  return c.redirect(`/${locale}`, 302)
})

function parseLocale(raw: string): Locale | null {
  return LOCALE_SET.has(raw) ? (raw as Locale) : null
}

// Sitemap
app.get('/sitemap.xml', (c) => {
  const urls: string[] = []

  for (const locale of LOCALES) {
    urls.push(`${SITE_URL}/${locale}`)
    urls.push(`${SITE_URL}/${locale}/about`)
    for (const cat of CATEGORY_SLUGS) {
      urls.push(`${SITE_URL}/${locale}/${cat}`)
    }
    urls.push(`${SITE_URL}/${locale}/tags`)
    for (const { tag } of countTags(posts.filter(p => p.locale === locale))) {
      urls.push(`${SITE_URL}${tagPath(locale, tag)}`)
    }
  }

  for (const post of posts) {
    urls.push(`${SITE_URL}/${post.locale}/${post.category}/${post.slug}`)
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.map(url => `  <url>
    <loc>${url}</loc>
  </url>`).join('\n')}
</urlset>`

  return c.body(xml, 200, { 'Content-Type': 'application/xml; charset=utf-8' })
})

app.get('/:locale', (c) => {
  const locale = parseLocale(c.req.param('locale'))
  if (!locale) return c.html(render404('en'), 404)
  const localePosts = posts.filter(p => p.locale === locale)
  return c.html(renderHome(locale, localePosts))
})

app.get('/:locale/about', (c) => {
  const locale = parseLocale(c.req.param('locale'))
  if (!locale) return c.html(render404('en'), 404)
  return c.html(renderAbout(locale, c.req.path))
})

// Tag routes must stay above the category routes, which would otherwise match "tags"
app.get('/:locale/tags', (c) => {
  const locale = parseLocale(c.req.param('locale'))
  if (!locale) return c.html(render404('en'), 404)
  return c.html(renderTags(locale, countTags(posts.filter(p => p.locale === locale))))
})

app.get('/:locale/tags/:tag', (c) => {
  const locale = parseLocale(c.req.param('locale'))
  if (!locale) return c.html(render404('en'), 404)
  const tag = c.req.param('tag')
  const tagged = posts.filter(p => p.tags.includes(tag))
  const tagPosts = tagged.filter(p => p.locale === locale)
  if (tagPosts.length === 0) return c.html(render404(locale), 404)
  const other = LOCALES.find(l => l !== locale && tagged.some(p => p.locale === l))
  return c.html(renderTag(locale, tag, tagPosts, other ? tagPath(other, tag) : null))
})

app.get('/:locale/:category', (c) => {
  const locale = parseLocale(c.req.param('locale'))
  if (!locale) return c.html(render404('en'), 404)
  const categorySlug = c.req.param('category')
  if (!CATEGORY_SLUG_SET.has(categorySlug)) return c.html(render404(locale), 404)
  const cat = getCategory(categorySlug, locale)!
  const catPosts = posts.filter(p => p.locale === locale && p.category === categorySlug)
  return c.html(renderCategory(locale, cat, catPosts, c.req.path))
})

app.get('/:locale/:category/:slug', async (c) => {
  const locale = parseLocale(c.req.param('locale'))
  if (!locale) return c.html(render404('en'), 404)
  const categorySlug = c.req.param('category')
  const postSlug = c.req.param('slug')
  if (!CATEGORY_SLUG_SET.has(categorySlug)) return c.html(render404(locale), 404)
  const post = posts.find(p => p.locale === locale && p.category === categorySlug && p.slug === postSlug)
  if (!post) return c.html(render404(locale), 404)
  const cat = getCategory(categorySlug, locale)!
  const bodyHtml = await marked.parse(post.content)
  const translation = posts.find(p => p.locale !== locale && p.translationKey === post.translationKey)
  const altPath = translation ? `/${translation.locale}/${translation.category}/${translation.slug}` : null
  return c.html(renderPost(locale, post, cat, bodyHtml, c.req.path, altPath, giscusConfig(c.env)))
})

app.notFound((c) => {
  const locale = parseLocale(c.req.path.split('/')[1]) ?? 'en'
  return c.html(render404(locale), 404)
})

export default app
