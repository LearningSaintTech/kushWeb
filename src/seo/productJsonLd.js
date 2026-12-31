import { SITE_NAME, SITE_URL } from './sharePages.js'
import { getProductPath } from '../utils/constants.js'
import { getMediaTypeFromEntry } from '../utils/mediaUrl.js'
import { isSizeInStock } from '../utils/productStock.js'

/**
 * The product as Google and other shopping sites read it: one entry per size, with the same SKU and
 * prices as the product feeds. Without it Google guesses the price from the page, where the
 * suggested products show other prices.
 */
export function productJsonLd(item) {
  const url = `${SITE_URL}${getProductPath(item._id, item.name)}`
  const mrp = Number(item.price)
  const sale = Number(item.discountedPrice)
  const onSale = sale > 0 && sale < mrp

  const hasVariant = (item.variants || []).flatMap((variant) => {
    const image = [...(variant.images || [])]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .filter((m) => m?.url && getMediaTypeFromEntry(m) === 'image')
      .map((m) => m.url)
    return (variant.sizes || [])
      .filter((size) => size.sku)
      .map((size) => ({
        '@type': 'Product',
        name: [item.name, variant.color?.name, size.size].filter(Boolean).join(' - '),
        sku: size.sku,
        size: size.size,
        color: variant.color?.name,
        image: image.length ? image : item.thumbnail,
        offers: {
          '@type': 'Offer',
          url: `${url}?sku=${encodeURIComponent(size.sku)}`,
          priceCurrency: 'INR',
          price: onSale ? sale : mrp,
          ...(onSale && {
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              priceType: 'https://schema.org/StrikethroughPrice',
              priceCurrency: 'INR',
              price: mrp,
            },
          }),
          itemCondition: 'https://schema.org/NewCondition',
          availability: `https://schema.org/${isSizeInStock(size) ? 'InStock' : 'OutOfStock'}`,
        },
      }))
  })

  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'ProductGroup',
    productGroupID: item._id,
    name: item.name,
    description: item.shortDescription || item.longDescription || item.name,
    url,
    brand: { '@type': 'Brand', name: SITE_NAME },
    variesBy: ['https://schema.org/size', 'https://schema.org/color'],
    hasVariant,
  }).replace(/</g, '\\u003c')
}
