/**
 * Men / Women category matching shared by the header, homepage spotlight and
 * the /men, /women shop pages. Backend categories are matched by name.
 */

export const GENDER_CATEGORY_PATTERNS = {
  men: ['men', 'man', 'mens', "men's"],
  women: ['women', 'woman', 'womens', "women's", 'ladies'],
  unisex: ['unisex'],
}

export function normalizeCategoryName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function matchesCategoryPatterns(cat, patterns) {
  const n = normalizeCategoryName(cat?.name)
  return patterns.some((p) => n === p || n.startsWith(`${p} `) || n.includes(` ${p}`))
}

/** 'men' | 'women' | null — which gender page a category name belongs to. */
export function getGenderKeyForCategoryName(name) {
  const n = normalizeCategoryName(name)
  // Check women first: "womens" must not resolve to men.
  if (GENDER_CATEGORY_PATTERNS.women.some((p) => n === p)) return 'women'
  if (GENDER_CATEGORY_PATTERNS.men.some((p) => n === p)) return 'men'
  return null
}

/** Find the backend category for a gender key in a category list. */
export function findGenderCategory(categories, key) {
  const patterns = GENDER_CATEGORY_PATTERNS[key]
  if (!patterns || !Array.isArray(categories)) return null
  return categories.find((cat) => matchesCategoryPatterns(cat, patterns)) ?? null
}

/** Unwrap `{ data: { categories } }` / `{ data: [...] }` API shapes. */
export function extractCategories(res) {
  const data = res?.data?.data ?? res?.data
  if (Array.isArray(data?.categories)) return data.categories
  if (Array.isArray(data)) return data
  return []
}
