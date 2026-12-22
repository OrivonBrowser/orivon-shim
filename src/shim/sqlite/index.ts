// The `sqlite` module target (module-map.ts, `node:sqlite` only): Node's
// synchronous SQLite over the engine in engine.ts.

import { nodeModule } from '../polyfills/module-proxy.js'
import { backup } from './backup.js'
import { constants } from './constants.js'
import { DatabaseSync } from './database.js'
import { Session } from './session.js'
import { StatementSync } from './statement.js'
import { pinNames } from '../pin-names.js'

export { DatabaseSync, StatementSync, Session, backup, constants }
export { loadSqliteEngine } from './engine.js'
export type { DatabaseSyncOptions } from './database.js'

// A bundler's CommonJS require() reads the namespace, so the members this shim lacks are named there too (generated/).
export * from './generated/sqlite.js'

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('sqlite', { DatabaseSync, StatementSync, Session, constants, backup }), {
  backup: 'backup'
})
