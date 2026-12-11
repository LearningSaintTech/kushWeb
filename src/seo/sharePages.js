/**
 * Link-preview (Open Graph) and structured-data text for the pages that have their own share image.
 *
 * Used in two places so they never drift apart:
 *  - the build (vite.config.js → seoSharePagesPlugin) writes these tags into index.html and into
 *    women.html / men.html, because WhatsApp, Facebook and Instagram read the raw HTML and do not run JS;
 *  - the pages themselves (HomePage, ShopCategoryPage) set the same tags with react-helmet-async.
 *
 * Images live in public/og/ (1200×630 JPG).
 */

export const SITE_URL = 'https://khushpehno.com'
export const SITE_NAME = 'Khush Pehno'

export const SHARE_PAGES = {
  home: {
    path: '/',
    url: `${SITE_URL}/`,
    title: 'Buy Online Fashion Clothing for Women & Men | Khush Pehno',
    description:
      'Looking for Online Shopping Site for Fashion Clothing. We bring you the finest Collection of Women, Men. Shop today on khushpehno with Free delivery, Online Payment, COD.',
    image: `${SITE_URL}/og/home.jpg`,
    imageAlt: 'Khush Pehno - Fashion for Men & Women',
  },
  women: {
    path: '/women',
    url: `${SITE_URL}/women`,
    title: "Buy Women's Clothing Online at Best Prices | Khush Pehno",
    description:
      "Shop women's clothing online at Khush Pehno. Explore stylish dresses, tops, co-ord sets and bottom wear at affordable prices with free delivery.",
    image: `${SITE_URL}/og/women.jpg`,
    imageAlt: "Khush Pehno - Women's Collection",
    breadcrumb: 'Women',
  },
  men: {
    path: '/men',
    url: `${SITE_URL}/men`,
    title: "Buy Men's Clothing Online at Best Prices | Khush Pehno",
    description:
      "Shop men's clothing online at Khush Pehno. Discover stylish t-shirts, casual wear and everyday fashion at affordable prices with free delivery.",
    image: `${SITE_URL}/og/men.jpg`,
    imageAlt: "Khush Pehno - Men's Collection",
    breadcrumb: 'Men',
  },
}

export const OG_IMAGE_WIDTH = 1200
export const OG_IMAGE_HEIGHT = 630

/** Business + website details (true on every page). */
export const ORGANIZATION_JSONLD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'OnlineStore',
      '@id': `${SITE_URL}/#organization`,
      name: SITE_NAME,
      legalName: 'Khush Lifestyle Private Limited',
      url: `${SITE_URL}/`,
      description:
        'Khush Pehno is an online fashion and lifestyle store offering curated clothing and accessories for men and women, with a focus on quality, style and a smooth shopping experience.',
      email: 'support@khushpehno.com',
      address: {
        '@type': 'PostalAddress',
        streetAddress: 'B-127, B Block, Sector 69',
        addressLocality: 'Noida',
        addressRegion: 'Uttar Pradesh',
        postalCode: '201309',
        addressCountry: 'IN',
      },
      areaServed: { '@type': 'Country', name: 'India' },
    },
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      url: `${SITE_URL}/`,
      name: SITE_NAME,
      publisher: { '@id': `${SITE_URL}/#organization` },
      inLanguage: 'en-IN',
    },
  ],
}

/** The homepage itself (homepage only). */
export const HOME_WEBPAGE_JSONLD = {
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  '@id': `${SITE_URL}/#webpage`,
  url: `${SITE_URL}/`,
  name: 'Khush Pehno | Online Fashion Clothing for Women & Men',
  description:
    'Explore trendy fashion for men and women at Khush Pehno. Discover stylish clothing, quality collections and convenient online shopping.',
  isPartOf: { '@id': `${SITE_URL}/#website` },
  about: { '@id': `${SITE_URL}/#organization` },
  mainEntity: { '@id': `${SITE_URL}/#organization` },
  inLanguage: 'en-IN',
}

/** BreadcrumbList (Home > page) for pages that have `breadcrumb`, else null. */
export function breadcrumbJsonLd(page) {
  if (!page?.breadcrumb) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
      { '@type': 'ListItem', position: 2, name: page.breadcrumb, item: page.url },
    ],
  }
}

/** Open Graph + Twitter meta tags for one page, as [attr, key, content] triples. */
export function shareMetaTags(page) {
  return [
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', SITE_NAME],
    ['property', 'og:url', page.url],
    ['property', 'og:title', page.title],
    ['property', 'og:description', page.description],
    ['property', 'og:image', page.image],
    ['property', 'og:image:secure_url', page.image],
    ['property', 'og:image:type', 'image/jpeg'],
    ['property', 'og:image:width', String(OG_IMAGE_WIDTH)],
    ['property', 'og:image:height', String(OG_IMAGE_HEIGHT)],
    ['property', 'og:image:alt', page.imageAlt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', page.title],
    ['name', 'twitter:description', page.description],
    ['name', 'twitter:image', page.image],
  ]
}
