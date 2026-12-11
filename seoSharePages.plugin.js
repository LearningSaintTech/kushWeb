/**
 * Puts link-preview tags into the HTML the server sends, so WhatsApp / Facebook / Instagram
 * (which do not run JavaScript) show the right title and image.
 *
 *  - index.html gets the homepage tags + business JSON-LD. It is served for every route, so
 *    pages without their own HTML fall back to the homepage preview.
 *  - women.html and men.html are copies of index.html with their own title and tags.
 *    The CloudFront router (khush-frontend-router) serves them for /women and /men.
 *
 * Tags carry data-rh="true" so react-helmet-async replaces them once the app runs —
 * each page's own <Helmet> tags win in the browser and for Google, with no duplicates.
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { SHARE_PAGES, ORGANIZATION_JSONLD, shareMetaTags, breadcrumbJsonLd } from './src/seo/sharePages.js'

const START = '<!-- share-tags:start -->'
const END = '<!-- share-tags:end -->'

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function tagsBlock(page) {
  const lines = [
    `<meta name="description" content="${esc(page.description)}" data-rh="true" />`,
    ...shareMetaTags(page).map(([attr, key, content]) => `<meta ${attr}="${key}" content="${esc(content)}" data-rh="true" />`),
  ]
  const crumbs = breadcrumbJsonLd(page)
  if (crumbs) lines.push(`<script type="application/ld+json" data-rh="true">${JSON.stringify(crumbs).replace(/</g, '\\u003c')}</script>`)
  return `${START}\n  ${lines.join('\n  ')}\n  ${END}`
}

function withPage(html, page) {
  const titled = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(page.title)}</title>`)
  const s = titled.indexOf(START)
  const e = titled.indexOf(END)
  if (s === -1 || e === -1) throw new Error('[seo-share-pages] share-tags markers missing in index.html')
  return titled.slice(0, s) + tagsBlock(page) + titled.slice(e + END.length)
}

export default function seoSharePagesPlugin() {
  let outDir = 'dist'
  return {
    name: 'seo-share-pages',
    configResolved(config) {
      outDir = config.build.outDir
    },
    transformIndexHtml(html) {
      const jsonLd = `<script type="application/ld+json">${JSON.stringify(ORGANIZATION_JSONLD).replace(/</g, '\\u003c')}</script>`
      const block = `${tagsBlock(SHARE_PAGES.home)}\n  ${jsonLd}\n`
      return withPage(html.replace('</head>', `  ${block}</head>`), SHARE_PAGES.home)
    },
    writeBundle() {
      const indexPath = join(outDir, 'index.html')
      if (!existsSync(indexPath)) return
      const html = readFileSync(indexPath, 'utf8')
      for (const key of ['women', 'men']) {
        writeFileSync(join(outDir, `${key}.html`), withPage(html, SHARE_PAGES[key]))
      }
    },
  }
}
