// Types for the polyfill packages' own files, which ship none. Each borrows
// Node's declaration of the module it stands in for, narrowed to what the
// package really exports.

declare module 'os-browserify/browser.js' {
  import type * as os from 'node:os'
  const browserOs: Pick<typeof os,
    'EOL' | 'arch' | 'cpus' | 'endianness' | 'freemem' | 'homedir' | 'hostname' | 'loadavg' |
    'networkInterfaces' | 'platform' | 'release' | 'tmpdir' | 'totalmem' | 'type' | 'uptime'>
  export default browserOs
}

declare module 'util/util.js' {
  import type * as util from 'node:util'
  const utilPackage: Pick<typeof util,
    'callbackify' | 'debuglog' | 'deprecate' | 'format' | 'inherits' | 'inspect' | 'promisify' | 'types' | 'isArray'> & {
    /** Node's real `util._extend`, predating `Object.assign`; `@types/node` does not declare it. */
    _extend: (target: object, source: object) => object
  }
  export default utilPackage
}

declare module 'crypto-browserify' {
  import type * as crypto from 'node:crypto'
  const cryptoBrowserify: Pick<typeof crypto,
    'createHash' | 'createHmac' | 'getHashes' | 'pbkdf2' | 'pbkdf2Sync' | 'randomBytes' | 'randomFill' | 'randomFillSync' |
    'createCipheriv' | 'createDecipheriv' | 'getCiphers' | 'createDiffieHellman' | 'createDiffieHellmanGroup' |
    'getDiffieHellman' | 'createECDH' | 'createSign' | 'createVerify' | 'publicEncrypt' | 'privateEncrypt' |
    'publicDecrypt' | 'privateDecrypt' | 'constants' | 'Hash' | 'Hmac' | 'Cipheriv' | 'Decipheriv' | 'DiffieHellman' |
    'DiffieHellmanGroup' | 'Sign' | 'Verify'>
  export default cryptoBrowserify
}

declare module 'browserify-zlib' {
  import type * as zlib from 'node:zlib'
  const browserifyZlib: Pick<typeof zlib,
    'createDeflate' | 'createInflate' | 'createDeflateRaw' | 'createInflateRaw' | 'createGzip' |
    'createGunzip' | 'createUnzip' | 'deflate' | 'deflateSync' | 'gzip' | 'gzipSync' | 'deflateRaw' | 'deflateRawSync' |
    'unzip' | 'unzipSync' | 'inflate' | 'inflateSync' | 'gunzip' | 'gunzipSync' | 'inflateRaw' | 'inflateRawSync' |
    'Deflate' | 'Inflate' | 'Gzip' | 'Gunzip' | 'DeflateRaw' | 'InflateRaw' | 'Unzip'>
  export default browserifyZlib
}

declare module 'readable-stream/lib/internal/streams/destroy.js' {
  /** The package's own error path: destroys the stream with `error`, or emits it when the stream does not destroy itself. */
  export function errorOrDestroy (stream: unknown, error: Error, sync?: boolean): void
}

declare module 'readable-stream/lib/stream.js' {
  import stream = require('node:stream')
  /** Node's module object: what @types/node leaves off it is added here. */
  const streams: typeof stream & {
    compose: (...streams: unknown[]) => stream.Duplex
    destroy: (stream: unknown, error?: Error | null) => void
    isDestroyed: (stream: unknown) => boolean
    isDisturbed: (stream: unknown) => boolean
    _isArrayBufferView: typeof ArrayBuffer.isView
    _isUint8Array: (value: unknown) => boolean
    _uint8ArrayToBuffer: (chunk: Uint8Array) => Buffer
  }
  export = streams
}
