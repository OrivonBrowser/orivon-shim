// What the plugin puts before a page's program that names a database (bundler/sync-agent.ts), so it imports nothing for
// it: the engine is loaded before the first line. A build that lacks `sqlite3.wasm` still starts, and `DatabaseSync`
// then says the engine has not loaded.
import { loadSqliteEngine } from './engine.js'

export const engine = async (): Promise<unknown> => await loadSqliteEngine().catch(() => {})
