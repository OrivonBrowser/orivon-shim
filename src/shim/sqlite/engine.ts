// The SQLite WebAssembly engine, brought up once and held for the synchronous
// `node:sqlite` surface. The engine's own start-up is asynchronous, so it is
// awaited here (ready.ts) before any app code runs; README.md says why.

import init from '@sqlite.org/sqlite-wasm'
import { refuseShim } from '../errors.js'
import { prepareRealm } from './realm-presence.js'
import type { Sqlite3 } from './engine-types.js'
import { recordCStack } from './stack.js'
import { noteWaits } from '../worker/page-wait.js'

export type { Sqlite3 }

export interface LoadSqliteEngineOptions {
  /** The engine's `sqlite3.wasm`. Left out, the package fetches it from beside the module that imports it. */
  readonly wasmBinary?: Uint8Array | ArrayBuffer
}

/** Every storage backend the package would otherwise try to install, all of which need browser features an Orivon app does not use here. */
const DISABLED_PACKAGE_VFS = { opfs: true, 'opfs-vfs': true, 'opfs-sahpool': true, 'opfs-wl': true, kvvfs: true }

let engine: Sqlite3 | undefined
let loading: Promise<Sqlite3> | undefined

/** The loaded engine. Throws by name when nothing awaited `loadSqliteEngine()` first: `DatabaseSync` is synchronous, so it cannot wait for it. */
export function sqliteEngine (): Sqlite3 {
  if (engine === undefined) {
    throw refuseShim('sqlite.DatabaseSync', 'not-built',
      'the SQLite engine has not finished loading. It starts asynchronously, so a bundle must import ' +
      "the shim's sqlite/ready module (or await loadSqliteEngine()) before the code that opens a database runs")
  }
  return engine
}

export function isSqliteEngineLoaded (): boolean {
  return engine !== undefined
}

/** Loads the engine once; later calls return the same promise. */
export function loadSqliteEngine (options: LoadSqliteEngineOptions = {}): Promise<Sqlite3> {
  loading ??= (async () => {
    // A page that finds a database locked waits, for its own threads too: they are started where the wait does not hold them.
    noteWaits()
    const holder = globalThis as unknown as { sqlite3ApiConfig?: unknown }
    // The package reads this global once while it bootstraps, then deletes it.
    holder.sqlite3ApiConfig = { disable: { vfs: DISABLED_PACKAGE_VFS } }
    const moduleArg = options.wasmBinary === undefined ? {} : { wasmBinary: options.wasmBinary }
    // What another realm left locked is judged by what this one learns meanwhile.
    const [loaded] = await Promise.all([(init as unknown as (arg: object) => Promise<Sqlite3>)(moduleArg), prepareRealm()])
    // Nothing is running in the engine yet, so its C stack is empty: the point to measure the stack's room from.
    recordCStack(loaded)
    engine = loaded
    return loaded
  })()
  return loading
}
