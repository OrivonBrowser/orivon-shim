// The two constructors and the extension members, beside Node's own, and the
// names both keep in a bundle built through the plugin.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync, StatementSync as NodeStatementSync } from 'node:sqlite'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import { DatabaseSync } from '../database.js'
import { StatementSync } from '../statement.js'
import { outcome, same } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'

beforeAll(loadTestEngine)

type Call = (...args: unknown[]) => unknown

describe('the constructors, as Node', () => {
  it('a call without new, and a statement built by hand', () => {
    expect(outcome(() => (DatabaseSync as unknown as Call)(':memory:'))).toEqual(outcome(() => (NodeDatabaseSync as unknown as Call)(':memory:')))
    expect(outcome(() => (StatementSync as unknown as Call)())).toEqual(outcome(() => (NodeStatementSync as unknown as Call)()))
    expect(outcome(() => new (StatementSync as unknown as new () => object)())).toEqual(outcome(() => new (NodeStatementSync as unknown as new () => object)()))
  })

  it('their names, lengths and writable prototypes', () => {
    for (const [mine, theirs] of [[DatabaseSync, NodeDatabaseSync], [StatementSync, NodeStatementSync]] as const) {
      expect([mine.name, mine.prototype.constructor === mine, Object.getOwnPropertyDescriptor(mine, 'prototype')?.writable])
        .toEqual([theirs.name, true, Object.getOwnPropertyDescriptor(theirs, 'prototype')?.writable])
    }
    expect(DatabaseSync.length).toBe(NodeDatabaseSync.length)
  })

  it('a subclass is a DatabaseSync', () => {
    class Store extends DatabaseSync {
      size (): number { return 1 }
    }
    const store = new Store(':memory:')
    expect([store instanceof Store, store instanceof DatabaseSync, store.size(), store.prepare('select 1 as x').get()]).toEqual([true, true, 1, { x: 1 }])
    store.close()
  })
})

describe('allowExtension, as Node', () => {
  for (const [label, options] of [['left out', {}], ['set', { allowExtension: true }]] as const) {
    same(`${label}: enabling, disabling and the argument checks`, (db) => {
      const load = db.loadExtension.bind(db) as Call
      const enable = db.enableLoadExtension.bind(db) as Call
      // The shim words a library that cannot be opened as Linux's loader does; macOS's names another file.
      const open = (path: string): unknown[] => process.platform === 'darwin' && 'allowExtension' in options ? [] : [outcome(() => load(path))]
      return [
        ...open('/nope.so'), outcome(() => enable(true)), outcome(() => enable(1)), outcome(() => load(1)),
        outcome(() => enable(false)), ...open('/nope')
      ]
    }, options)
  }

  describe.skipIf(process.platform === 'darwin')('in the words of Linux\'s loader', () => {
    same('a library that cannot be opened', (db) => (db.loadExtension as Call).call(db, '/nope.so'), { allowExtension: true })
  })

  it('a closed database says so', () => {
    // Node's enableLoadExtension on a closed database crashes the process, so only loadExtension is compared.
    const run = (db: { close: () => void, loadExtension: unknown }): unknown => {
      db.close()
      return outcome(() => (db.loadExtension as Call).call(db, '/x'))
    }
    expect(run(new DatabaseSync(':memory:', { allowExtension: true }))).toEqual(run(new NodeDatabaseSync(':memory:', { allowExtension: true })))
  })
})

describe('in a bundle built through the plugin', () => {
  it('both constructors keep their names', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-sqlite-names-'))
    try {
      const entry = join(dir, 'app.js')
      writeFileSync(entry, "import { DatabaseSync, StatementSync } from 'node:sqlite'\nclass DatabaseSync2 {}\nexport const names = [DatabaseSync.name, StatementSync.name, DatabaseSync2.name]\n")
      const built = await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
      const module = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0]?.text ?? '').toString('base64')}`) as { names: string[] }
      expect(module.names.slice(0, 2)).toEqual(['DatabaseSync', 'StatementSync'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
