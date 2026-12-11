// Where an installed @seald-io/nedb is, for the tests that run its Node storage layer unmodified. It is no
// dependency of this repository: ORIVON_NEDB_DIR names the folder of one (`<project>/node_modules/@seald-io/nedb`),
// and without it those tests skip, visibly.
//
// require.resolve, not the shim's own fs, answers whether it is there: the tests under it are what prove that fs.

import { createRequire } from 'node:module'
import { join } from 'node:path'

const NEDB_DIR = process.env.ORIVON_NEDB_DIR

/** nedb's own entry, `lib/datastore.js`, or undefined when ORIVON_NEDB_DIR names none. */
export const NEDB_DATASTORE = NEDB_DIR === undefined || NEDB_DIR === '' ? undefined : join(NEDB_DIR, 'lib', 'datastore.js')

export function nedbAvailable (): boolean {
  if (NEDB_DATASTORE === undefined) return false
  try {
    createRequire(import.meta.url).resolve(NEDB_DATASTORE)
    return true
  } catch {
    return false
  }
}

export interface NedbDatastore {
  loadDatabaseAsync: () => Promise<void>
  insertAsync: (doc: Record<string, unknown>) => Promise<Record<string, unknown>>
  updateAsync: (query: unknown, update: unknown, opts: unknown) => Promise<unknown>
  compactDatafileAsync: () => Promise<void>
  findAsync: (query: unknown) => PromiseLike<Array<Record<string, unknown>>>
}

export type DatastoreCtor = new (opts: { filename: string, autoload: boolean }) => NedbDatastore
