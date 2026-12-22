// What a bundle that names `ReadableStream.from` loads (bundler/named-features.ts).
import { addReadableStreamFrom } from '../polyfills/stream-web-additions.js'

if (typeof globalThis.ReadableStream === 'function') addReadableStreamFrom(globalThis.ReadableStream)
