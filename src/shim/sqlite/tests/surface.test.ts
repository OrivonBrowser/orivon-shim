// The shape of DatabaseSync and StatementSync and the errors of a wrong call, each
// measured on Node's own node:sqlite and on this module: the same property names
// and kinds, and the same outcome for the same bad argument.

import * as nodeSqlite from 'node:sqlite'
import { beforeAll, describe, expect, it } from 'vitest'
import { DatabaseSync } from '../database.js'
import { StatementSync } from '../statement.js'
import { outcome, same } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'

beforeAll(loadTestEngine)

const { DatabaseSync: NodeDatabaseSync, StatementSync: NodeStatementSync } = nodeSqlite
type Loose = Record<string, (...args: unknown[]) => unknown>

/** What kind of property each own key is, sorted: a getter, a method, or a value. */
function kinds (target: object): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of Reflect.ownKeys(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)!
    const name = typeof key === 'symbol' ? key.toString() : key
    out[name] = descriptor.get !== undefined ? 'getter' : typeof descriptor.value === 'function' ? 'function' : typeof descriptor.value
    if (descriptor.enumerable) out[name] += ':enumerable'
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

// Node 24.11.1 has no `enableDefensive`; this module adds it, as later Nodes do.
const WITHOUT_NODE_COUNTERPART = ['enableDefensive']

describe('the shape of the classes', () => {
  it('a database has Node\'s methods on its prototype, all enumerable', () => {
    const mine = kinds(DatabaseSync.prototype)
    for (const name of WITHOUT_NODE_COUNTERPART) delete mine[name]
    expect(mine).toEqual(kinds(NodeDatabaseSync.prototype))
  })
  it('a statement has Node\'s methods on its prototype, all enumerable', () => {
    expect(kinds(StatementSync.prototype)).toEqual(kinds(NodeStatementSync.prototype))
  })
  it('an open database carries its own isOpen and isTransaction, and the sqlite-type marker', () => {
    const mine = kinds(new DatabaseSync(':memory:'))
    const theirs = kinds(new NodeDatabaseSync(':memory:'))
    expect(mine).toEqual(theirs)
    expect(new DatabaseSync(':memory:')[Symbol.for('sqlite-type') as never]).toBe('node:sqlite')
  })
  it('a statement carries its own sourceSQL and expandedSQL', () => {
    expect(kinds(new DatabaseSync(':memory:').prepare('select 1'))).toEqual(kinds(new NodeDatabaseSync(':memory:').prepare('select 1')))
  })
  it('the constructors are the same kind of function', () => {
    // A class in strict code has no own `arguments` or `caller`, which a native constructor carries.
    const withoutLegacy = (table: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(table).filter(([name]) => name !== 'arguments' && name !== 'caller'))
    expect(kinds(DatabaseSync)).toEqual(withoutLegacy(kinds(NodeDatabaseSync)))
    expect(kinds(StatementSync)).toEqual(withoutLegacy(kinds(NodeStatementSync)))
    expect(DatabaseSync.name).toBe('DatabaseSync')
    expect(StatementSync.name).toBe('StatementSync')
  })
  it('the module exports the same names as Node, bar the two classes it adds', async () => {
    const mine = await import('../index.js')
    expect(Object.keys(nodeSqlite).every((name) => name in mine)).toBe(true)
  })
  it('a database serializes and inspects as Node\'s does', () => {
    expect(JSON.stringify(new DatabaseSync(':memory:'))).toBe(JSON.stringify(new NodeDatabaseSync(':memory:')))
    expect(JSON.stringify(new DatabaseSync(':memory:').prepare('select 1'))).toBe(JSON.stringify(new NodeDatabaseSync(':memory:').prepare('select 1')))
  })
  it('a subclass of DatabaseSync is a DatabaseSync', () => {
    class Mine extends DatabaseSync {}
    class Theirs extends NodeDatabaseSync {}
    const [mine, theirs] = [new Mine(':memory:'), new Theirs(':memory:')]
    expect([mine instanceof DatabaseSync, Object.getPrototypeOf(mine) === Mine.prototype]).toEqual([theirs instanceof NodeDatabaseSync, Object.getPrototypeOf(theirs) === Theirs.prototype])
    expect(mine.prepare('select 1 as a').get()).toEqual({ a: 1 })
  })
})

describe('a call on something that is not a database or a statement', () => {
  const databaseMethods = ['open', 'close', 'prepare', 'exec', 'function', 'location', 'enableLoadExtension', 'loadExtension'] as const
  const statementMethods = ['iterate', 'all', 'get', 'run', 'columns', 'setAllowBareNamedParameters', 'setAllowUnknownNamedParameters', 'setReadBigInts', 'setReturnArrays'] as const
  it.each(databaseMethods)('DatabaseSync#%s', (name) => {
    const mine = outcome(() => (DatabaseSync.prototype as unknown as Loose)[name]!.call({}, 'x'))
    const theirs = outcome(() => (NodeDatabaseSync.prototype as unknown as Loose)[name]!.call({}, 'x'))
    expect(mine).toEqual(theirs)
  })
  it.each(statementMethods)('StatementSync#%s', (name) => {
    const mine = outcome(() => (StatementSync.prototype as unknown as Loose)[name]!.call({}))
    const theirs = outcome(() => (NodeStatementSync.prototype as unknown as Loose)[name]!.call({}))
    expect(mine).toEqual(theirs)
  })
  it('Symbol.dispose', () => {
    const call = (prototype: object) => () => (prototype as Record<symbol, (this: unknown) => unknown>)[Symbol.dispose]!.call({}) ?? null
    expect(outcome(call(DatabaseSync.prototype))).toEqual(outcome(call(NodeDatabaseSync.prototype)))
  })
  it('calling a class without new is a TypeError, though not with Node\'s code and text', () => {
    expect(() => (DatabaseSync as unknown as (path: string) => unknown)(':memory:')).toThrow(TypeError)
    expect(() => (NodeDatabaseSync as unknown as (path: string) => unknown)(':memory:')).toThrow(expect.objectContaining({ code: 'ERR_CONSTRUCT_CALL_REQUIRED' }))
  })
})

describe('the constructor\'s arguments', () => {
  const paths: Array<[string, unknown]> = [['none', undefined], ['a number', 5], ['null', null], ['an object', {}], ['an array', []], ['a nul', 'a\0b'], ['a nul in bytes', new Uint8Array([97, 0, 98])], ['an http URL', new URL('http://example.com/x')]]
  it.each(paths)('a path that is %s', (_label, path) => {
    expect(outcome(() => new DatabaseSync(path as never))).toEqual(outcome(() => new NodeDatabaseSync(path as never)))
  })
  const options: Array<[string, unknown]> = [
    ['null', null], ['a number', 5], ['a string', 'x'], ['an array', []],
    ['open: 1', { open: 1 }], ['readOnly: 1', { readOnly: 1 }], ['enableForeignKeyConstraints: 1', { enableForeignKeyConstraints: 1 }],
    ['enableDoubleQuotedStringLiterals: 1', { enableDoubleQuotedStringLiterals: 1 }], ['allowExtension: 1', { allowExtension: 1 }],
    ['timeout: "1"', { timeout: '1' }], ['timeout: 1.5', { timeout: 1.5 }], ['timeout: -1', { timeout: -1 }], ['timeout: 2^31', { timeout: 2 ** 31 }],
    ['readBigInts: 1', { readBigInts: 1 }], ['returnArrays: 1', { returnArrays: 1 }], ['allowBareNamedParameters: 1', { allowBareNamedParameters: 1 }],
    ['allowUnknownNamedParameters: 1', { allowUnknownNamedParameters: 1 }], ['undefined values', { open: undefined, readOnly: undefined, timeout: undefined }]
  ]
  it.each(options)('options that are %s', (_label, value) => {
    expect(outcome(() => new DatabaseSync(':memory:', value as never))).toEqual(outcome(() => new NodeDatabaseSync(':memory:', value as never)))
  })
  it('a bad option at open: false is reported by new, not by open', () => {
    expect(outcome(() => new DatabaseSync(':memory:', { open: false, readOnly: 1 as never }))).toEqual(outcome(() => new NodeDatabaseSync(':memory:', { open: false, readOnly: 1 as never })))
  })
})

describe('a wrong argument to a database method', () => {
  same('exec with nothing', (db) => (db as unknown as Loose).exec!())
  same('prepare with nothing', (db) => (db as unknown as Loose).prepare!())
  same('prepare with a number', (db) => (db as unknown as Loose).prepare!(5))
  same('location with a number', (db) => (db as unknown as Loose).location!(5))
  same('location of a name that does not exist', (db) => (db as unknown as Loose).location!('nope'))
  same('location of temp', (db) => (db as unknown as Loose).location!('temp'))
  same('function with nothing', (db) => (db as unknown as Loose).function!())
  same('function with a name only', (db) => (db as unknown as Loose).function!('f'))
  same('function with a number name', (db) => (db as unknown as Loose).function!(5, () => 1))
  same('function with options that are not an object', (db) => (db as unknown as Loose).function!('f', 5, () => 1))
  same('function with null options', (db) => (db as unknown as Loose).function!('f', null, () => 1))
  same('function with bad option types', (db) => (db as unknown as Loose).function!('f', { deterministic: 1 }, () => 1))
  same('function with bad varargs', (db) => (db as unknown as Loose).function!('f', { varargs: 1 }, () => 1))
  same('function with bad directOnly', (db) => (db as unknown as Loose).function!('f', { directOnly: 1 }, () => 1))
  same('function with bad useBigIntArguments', (db) => (db as unknown as Loose).function!('f', { useBigIntArguments: 1 }, () => 1))
  same('function with a non-function last', (db) => (db as unknown as Loose).function!('f', {}, 5))
  same('close with an argument', (db) => (db as unknown as Loose).close!(5))
  same('open with an argument on an open database', (db) => (db as unknown as Loose).open!(5))
  same('prepare while closed', (db) => { db.close(); return (db as unknown as Loose).prepare!('select 1') })
  same('function while closed', (db) => { db.close(); return (db as unknown as Loose).function!('f', () => 1) })
  same('location while closed', (db) => { db.close(); return (db as unknown as Loose).location!() })
  same('isTransaction while closed', (db) => { db.close(); return db.isTransaction })
  same('a database closed by dispose is closed', (db) => { (db as unknown as Record<symbol, () => void>)[Symbol.dispose]!(); return db.isOpen })
  same('dispose of a closed database', (db) => { db.close(); (db as unknown as Record<symbol, () => void>)[Symbol.dispose]!(); return db.isOpen })
})

describe('a statement after its database closed, and a wrong argument to a statement', () => {
  const afterClose = (member: string) => (db: unknown): unknown => {
    const database = db as { prepare (sql: string): Record<string, (...args: unknown[]) => unknown>, close (): void }
    const statement = database.prepare('select 1 as a')
    database.close()
    const value = (statement as unknown as Record<string, unknown>)[member]
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).call(statement, true) : value
  }
  for (const member of ['run', 'get', 'all', 'iterate', 'columns', 'setReadBigInts', 'setReturnArrays', 'setAllowBareNamedParameters', 'setAllowUnknownNamedParameters', 'sourceSQL', 'expandedSQL']) {
    same(`${member} after the database closed`, afterClose(member))
  }
  const withArgument = (member: string, ...args: unknown[]) => (db: unknown): unknown => {
    const statement = (db as { prepare (sql: string): Record<string, (...args: unknown[]) => unknown> }).prepare('select ? as a')
    return statement[member]!(...args)
  }
  for (const member of ['setReadBigInts', 'setReturnArrays', 'setAllowBareNamedParameters', 'setAllowUnknownNamedParameters']) {
    same(`${member} with nothing`, withArgument(member))
    same(`${member} with a string`, withArgument(member, 'true'))
    same(`${member} with true`, withArgument(member, true))
  }
  same('run with a named parameter of the wrong kind', withArgument('run', { a: Symbol('x') }))
  same('all with an object value', withArgument('all', {}))
  same('get with a bad bind in the second position', withArgument('get', 1, {}))
  same('iterate bad bind', withArgument('iterate', Symbol('x')))
  same('a statement reports its source after a parse of several statements', (db) => (db as unknown as { prepare (sql: string): { sourceSQL: string } }).prepare('select 1; select 2').sourceSQL)
  same('columns of a statement that returns nothing', (db) => {
    ;(db as unknown as Loose).exec!('create table q (x)')
    return (db as unknown as { prepare (sql: string): { columns (): unknown } }).prepare('insert into q values (1)').columns()
  })
  same('columns with an alias, a function and a join', (db) => {
    ;(db as unknown as Loose).exec!('create table q (x integer, y text); create table r (z)')
    return (db as unknown as { prepare (sql: string): { columns (): unknown } }).prepare('select q.x as a, y, abs(x), z, 1 from q join r').columns()
  })
})
