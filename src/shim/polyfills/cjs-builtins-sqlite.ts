// `node:sqlite` for `process.getBuiltinModule`, in a bundle whose code names both (bundler/named-features.ts). As with
// `require('node:sqlite')`, a database opens once the engine has loaded (sqlite/held.ts, or `sqlite-ready`).

/* eslint-disable @typescript-eslint/no-require-imports */
import { registerLazyBuiltin } from './cjs-builtins.js'

registerLazyBuiltin('node:sqlite', () => (require('../sqlite/index.js') as { readonly default: unknown }).default)
