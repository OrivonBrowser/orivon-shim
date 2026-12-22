// browserify-zlib ships no types: it has `zlib`'s own shape, which is what ./engine.ts calls.
declare module 'browserify-zlib' {
  import type * as zlib from 'node:zlib'
  const browserifyZlib: typeof zlib
  export default browserifyZlib
}
