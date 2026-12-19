import { createRequire } from 'node:module'
export const pageStream = createRequire(import.meta.url)('readable-stream/lib/stream.js') as typeof import('node:stream')
