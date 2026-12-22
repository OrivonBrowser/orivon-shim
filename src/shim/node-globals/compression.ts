// The `CompressionStream` and `DecompressionStream` a file that names `brotli` gets in place of the page's
// (bundler/global-bindings.ts): the page's own classes are not touched.
import { compressionStreamWithBrotli, decompressionStreamWithBrotli } from '../polyfills/stream-web-additions.js'

export const CompressionStream = typeof globalThis.CompressionStream === 'function' ? compressionStreamWithBrotli(globalThis.CompressionStream) : globalThis.CompressionStream
export const DecompressionStream = typeof globalThis.DecompressionStream === 'function' ? decompressionStreamWithBrotli(globalThis.DecompressionStream) : globalThis.DecompressionStream
