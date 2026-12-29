/**
 * New Arrival order: products come from the API newest first in blocks of NEWEST_BLOCK,
 * and each block is mixed. The mix changes on every page load and stays put while browsing.
 */
export const NEWEST_BLOCK = 12

const visitSeed = Math.random().toString(36).slice(2)

/** Repeatable number for one product in one mix (FNV-1a with a final scramble). */
function mixRank(id, seed) {
  let hash = 0x811c9dc5
  for (const char of `${seed}:${id}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193)
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return (hash ^ (hash >>> 16)) >>> 0
}

/** Mixes API items block by block; sold-out items stay at the end of their block. */
export function mixNewest(items, seed = visitSeed) {
  const rank = (item) => mixRank(item._id ?? item.id, seed)
  const soldOut = (item) => Number(item.inStock === false)
  const mixed = []
  for (let start = 0; start < items.length; start += NEWEST_BLOCK) {
    mixed.push(...items.slice(start, start + NEWEST_BLOCK).sort((a, b) => soldOut(a) - soldOut(b) || rank(a) - rank(b)))
  }
  return mixed
}
