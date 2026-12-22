// The `sqlite` module target (module-map.ts, `node:sqlite` only): Node's
// synchronous SQLite over the engine in engine.ts.

import { nodeModule } from '../polyfills/module-proxy.js'
import { backup } from './backup.js'
import { constants } from './constants.js'
import { DatabaseSync } from './database.js'
import { Session } from './session.js'
import { StatementSync } from './statement.js'

export { DatabaseSync, StatementSync, Session, backup, constants }
export { loadSqliteEngine } from './engine.js'
export type { DatabaseSyncOptions } from './database.js'

// A bundler's CommonJS require() reads the namespace, so the members this shim lacks are named there too (generated/).
export * from './generated/sqlite.js'

export default nodeModule('sqlite', { DatabaseSync, StatementSync, Session, constants, backup })
