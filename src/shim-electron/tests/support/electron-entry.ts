// The `electron` module of a page with no boot, composed over the fakes as `index.ts` composes it over the real
// parts: the runtime starts first, then every export name of Electron and the default export follow from it.

import './start-fake-runtime.js'

export * from '../../generated/exports.js'
export { default } from '../../generated/exports.js'
