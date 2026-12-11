import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Helmet } from 'react-helmet-async'
import SearchPage from '../search/SearchPage'
import { categoriesService } from '../../services/categories.service.js'
import { extractCategories, findGenderCategory } from '../../utils/genderCategory.js'
import { debugError } from '../../utils/debugLog.js'
import { SHARE_PAGES, shareMetaTags, breadcrumbJsonLd } from '../../seo/sharePages.js'

const PAGE_LABELS = {
  men: 'Men',
  women: 'Women',
  all: 'All Products',
}

/** SEO meta for /men, /women and /products. */
const PAGE_SEO = {
  all: {
    url: 'https://khushpehno.com/products',
    title: 'Shop Fashion Clothing Online for Men & Women | Khush Pehno',
    description:
      'Explore the latest fashion clothing at Khush Pehno. Shop stylish outfits for men and women with affordable prices, free delivery and easy COD.',
  },
  women: {
    url: 'https://khushpehno.com/women',
    title: "Buy Women's Clothing Online at Best Prices | Khush Pehno",
    description:
      "Shop women's clothing online at Khush Pehno. Explore stylish dresses, tops, co-ord sets and bottom wear at affordable prices with free delivery.",
  },
  men: {
    url: 'https://khushpehno.com/men',
    title: "Buy Men's Clothing Online at Best Prices | Khush Pehno",
    description:
      "Shop men's clothing online at Khush Pehno. Discover stylish t-shirts, casual wear and everyday fashion at affordable prices with free delivery.",
  },
}

/** Resolve the backend category id for "men" / "women" by name. */
async function resolveCategoryId(gender) {
  const navRes = await categoriesService.getNavbar({ limit: 50 })
  let match = findGenderCategory(extractCategories(navRes), gender)
  if (!match) {
    const allRes = await categoriesService.getAll({ limit: 100 })
    match = findGenderCategory(extractCategories(allRes), gender)
  }
  return match ? String(match._id ?? match.id) : ''
}

/**
 * Category landing pages: /men, /women and /products (all products).
 * Reuses the search listing (filters, sort, infinite scroll) scoped to a category.
 */
export default function ShopCategoryPage({ gender = 'all' }) {
  const label = PAGE_LABELS[gender] ?? PAGE_LABELS.all
  const [searchParams, setSearchParams] = useSearchParams()
  const [categoryId, setCategoryId] = useState('')
  const [ready, setReady] = useState(gender === 'all')

  useEffect(() => {
    if (gender === 'all') {
      setReady(true)
      return
    }
    let cancelled = false
    setReady(false)
    resolveCategoryId(gender)
      .then((id) => {
        if (cancelled) return
        setCategoryId(id)
        // Scope the listing to this category unless the user already picked one.
        if (id && !searchParams.get('categoryId') && !searchParams.get('category')) {
          const next = new URLSearchParams(searchParams)
          next.set('categoryId', id)
          setSearchParams(next, { replace: true })
        }
      })
      .catch((err) => debugError('[ShopCategoryPage] category lookup failed', gender, err?.message))
      .finally(() => {
        if (!cancelled) setReady(true)
      })
    return () => {
      cancelled = true
    }
    // Resolve once per page; later URL changes come from the listing's own filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gender])

  const seo = PAGE_SEO[gender] ?? PAGE_SEO.all

  return (
    <>
      <Helmet>
        <title>{seo.title}</title>
        <meta name="description" content={seo.description} />
        <link rel="canonical" href={seo.url} />
        {/* Helmet ignores fragments, so both branches render a flat list of <meta>. */}
        {(SHARE_PAGES[gender]
          ? shareMetaTags(SHARE_PAGES[gender])
          : [
              ['property', 'og:type', 'website'],
              ['property', 'og:title', seo.title],
              ['property', 'og:description', seo.description],
              ['property', 'og:url', seo.url],
            ]
        ).map(([attr, key, content]) => (
          <meta key={key} {...{ [attr]: key }} content={content} />
        ))}
        {breadcrumbJsonLd(SHARE_PAGES[gender]) && (
          <script type="application/ld+json">{JSON.stringify(breadcrumbJsonLd(SHARE_PAGES[gender]))}</script>
        )}
      </Helmet>
      {ready ? (
        <SearchPage key={gender} pageLabel={label} pageCategoryId={categoryId} />
      ) : (
        <div className="min-h-screen bg-white" aria-busy="true" />
      )}
    </>
  )
}
