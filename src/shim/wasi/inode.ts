// The number of a file, made of its path: the kernel's and that of a thread that looks by itself (../wasix/guest/local/shipped.ts) are the same.

/**
 * orivon.fs has no inodes, so one is derived from the confined path: stable
 * for as long as the file keeps its name, which is what a program comparing
 * `stat` against `fstat` needs. FNV-1a, folded to 53 bits: a program that keeps
 * it signed (libarchive takes a negative one for none) or as a JavaScript
 * number gets it whole, as with the small numbers of a Linux file system.
 */
export function inodeFor (path: string): bigint {
  // The hash's two halves: times 0x100000001b3 is times 0x1b3, and 40 bits up.
  let [low, high] = [0x84222325, 0xcbf29ce4]
  for (let i = 0; i < path.length; i++) {
    const least = (low ^ path.charCodeAt(i)) >>> 0
    const product = least * 0x1b3
    high = (Math.imul(high, 0x1b3) + Math.floor(product / 0x100000000) + (least << 8)) >>> 0
    low = product % 0x100000000
  }
  return (BigInt(high & 0x1fffff) << 32n) | BigInt((low ^ (high >>> 21)) >>> 0)
}
