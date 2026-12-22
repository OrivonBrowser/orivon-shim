// A callback that enters the engine again without end (the plain re-entrant pattern: an authorizer that prepares a
// statement, a function that runs a query that calls it) used to run the engine's C stack past its end into SQLite's static
// memory, after which every database of the realm failed. Each call that enters the engine now checks what is left
// (stack.ts) and throws Node's `RangeError: Maximum call stack size exceeded` while the engine is intact.

import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { beforeAll, describe, expect, it } from 'vitest'
import { DatabaseSync } from '../database.js'
import { sqliteEngine } from '../engine.js'
import { C_STACK_BYTES, C_STACK_RESERVE } from '../stack.js'
import { outcome } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'

beforeAll(loadTestEngine)

type Db = DatabaseSync | NodeDatabaseSync
/** The two implementations' common surface, typed loosely: the callbacks here return what a recursion needs, not what a column holds. */
interface Loose {
  function (name: string, fn: (...args: any[]) => unknown): void
  aggregate (name: string, options: object): void
  setAuthorizer (callback: ((...args: unknown[]) => unknown) | null): void
  prepare (sql: string): { all (...args: unknown[]): unknown[], get (...args: unknown[]): unknown, iterate (): Iterable<unknown> }
  exec (sql: string): void
  createSession (): { changeset (): Uint8Array }
  applyChangeset (changeset: Uint8Array, options: object): unknown
}

const stackPointer = (): number => sqliteEngine().wasm.exports.emscripten_stack_get_current()

/** What a recursion ended with, and whether a database opened afterwards answers. */
function ended (db: Loose, trigger: (db: Loose) => unknown): unknown {
  let thrown: unknown
  try {
    trigger(db)
  } catch (error) {
    const { name, message, code } = error as Record<string, unknown>
    thrown = { name, message, code }
  }
  try { db.setAuthorizer(null) } catch { /* the recursion was not an authorizer's */ }
  const next = new DatabaseSync(':memory:')
  next.exec('create table z (a); insert into z values (1)')
  const answer = next.prepare('select a from z').all()
  next.close()
  return { thrown, answer }
}

const withRows = (db: Db): Loose => {
  db.exec('create table v (x); insert into v values (1),(2)')
  return db as unknown as Loose
}

const recursions: Record<string, (db: Loose) => unknown> = {
  authorizer: (db) => {
    db.setAuthorizer(() => { db.prepare('select 1'); return 0 })
    return db.prepare('select x from v').all()
  },
  'scalar function': (db) => {
    db.function('f', () => (db.prepare('select f() as r').get() as { r: unknown }).r)
    return db.prepare('select f()').get()
  },
  'changeset conflict handler': (db) => {
    db.exec('create table c (k primary key, v)')
    const session = db.createSession()
    db.exec("insert into c values (1, 'a')")
    const changeset = session.changeset()
    const apply = (): unknown => db.applyChangeset(changeset, { onConflict: () => { apply(); return 1 } })
    return apply()
  }
}

describe('the recursion ends as Node\'s does, and the engine is still whole', () => {
  for (const [kind, trigger] of Object.entries(recursions)) {
    it(kind, () => {
      const mine = outcome(() => ended(withRows(new DatabaseSync(':memory:')), trigger))
      const theirs = outcome(() => ended(withRows(new NodeDatabaseSync(':memory:')), trigger))
      expect(mine).toEqual({ value: { thrown: { name: 'RangeError', message: 'Maximum call stack size exceeded' }, answer: [{ a: 1 }] } })
      expect(mine).toEqual(theirs)
    })
  }
})

describe('the callbacks Node does not compare', () => {
  const shimOnly: Record<string, (db: Loose) => unknown> = {
    'aggregate step': (db) => {
      db.aggregate('b', { start: 0, step: (acc: number, _x: unknown) => acc + (db.prepare('select b(x) as r from v').get() as { r: number }).r })
      return db.prepare('select b(x) from v').get()
    },
    'changeset table filter': (db) => {
      db.exec('create table c (k primary key, v)')
      const session = db.createSession()
      db.exec("insert into c values (1, 'a')")
      const changeset = session.changeset()
      const apply = (): unknown => db.applyChangeset(changeset, { filter: () => { apply(); return true } })
      return apply()
    },
    'exec inside a function': (db) => {
      db.function('g', () => { db.exec('select g()'); return 1 })
      return db.prepare('select g()').get()
    },
    'a row iterator inside a function': (db) => {
      db.function('h', () => { for (const row of db.prepare('select h() as r').iterate()) return row; return 1 })
      return db.prepare('select h()').get()
    }
  }
  for (const [kind, trigger] of Object.entries(shimOnly)) {
    it(`${kind} ends in the RangeError and leaves the stack where it was`, () => {
      const before = stackPointer()
      const result = ended(withRows(new DatabaseSync(':memory:')), trigger)
      expect(result).toEqual({ thrown: { name: 'RangeError', message: 'Maximum call stack size exceeded' }, answer: [{ a: 1 }] })
      expect(stackPointer()).toBe(before)
    })
  }
})

describe('how far the engine\'s stack goes', () => {
  /** SQLite's own counters, which a prepare moves, sit in the last KiB below the stack's end: the window between them and the static data below is what an overrun writes over first. */
  const WINDOW = [48 * 1024, 2 * 1024] as const

  it('a recursion with no end stops with the reserve free, and changes none of the static memory below the stack', () => {
    const sqlite3 = sqliteEngine()
    const top = stackPointer()
    const end = top - C_STACK_BYTES
    const [from, to] = [end - WINDOW[0], end - WINDOW[1]]
    const db = new DatabaseSync(':memory:')
    db.exec('create table v (x); insert into v values (1)')
    let lowest = Infinity
    let depth = 0
    db.setAuthorizer(() => {
      lowest = Math.min(lowest, stackPointer())
      depth++
      db.prepare('select 1')
      return 0
    })
    const before = sqlite3.wasm.heap8u().slice(from, to)
    expect(() => db.prepare('select x from v')).toThrow(expect.objectContaining({ name: 'RangeError', message: 'Maximum call stack size exceeded' }) as Error)
    const after = sqlite3.wasm.heap8u().slice(from, to)
    db.setAuthorizer(null)
    db.close()
    // Each level of the recursion holds about 2 KiB; the check stops it with C_STACK_RESERVE left, one level over at most.
    expect(depth).toBeGreaterThan(100)
    expect(lowest - end).toBeGreaterThanOrEqual(C_STACK_RESERVE - 4096)
    expect(Buffer.compare(before, after)).toBe(0)
    expect(stackPointer()).toBe(top)
  })

  it('nesting that fits is not refused: a function that runs a query 100 levels deep', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('create table v (x); insert into v values (1)')
    let depth = 0
    db.function('down', (levels: number) => {
      depth++
      return levels === 0 ? 0 : (db.prepare('select down(?) as r').get(levels - 1) as { r: number }).r + 1
    })
    expect(db.prepare('select down(100) as r').get()).toEqual({ r: 100 })
    expect(depth).toBe(101)
    db.close()
  })
})
