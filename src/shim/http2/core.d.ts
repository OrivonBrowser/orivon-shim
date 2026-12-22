// Types for core.js, what polyfills/http2.ts takes from it: Node's own.

import type * as http2 from 'node:http2'

export const connect: typeof http2.connect
export const createServer: typeof http2.createServer
export const createSecureServer: typeof http2.createSecureServer
export const performServerHandshake: typeof http2.performServerHandshake
export const Http2ServerRequest: typeof http2.Http2ServerRequest
export const Http2ServerResponse: typeof http2.Http2ServerResponse
