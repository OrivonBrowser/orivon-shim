import { describe, expect, it } from 'vitest'
import { DatabaseSync, Session, StatementSync, constants, backup } from '../index.js'
import * as namespace from '../index.js'

describe('before the engine has loaded', () => {
  it('a database refuses by name and says what to import', () => {
    expect(() => new DatabaseSync(':memory:')).toThrow(expect.objectContaining({
      name: 'OrivonShimError', reason: 'not-built', message: expect.stringMatching(/sqlite\/ready|loadSqliteEngine/) as string
    }))
  })
})

describe('the module\'s members', () => {
  it('the default export is the module, and a call with a bad argument is refused as Node refuses it', async () => {
    const { default: sqlite } = await import('../index.js')
    expect(sqlite.DatabaseSync).toBe(DatabaseSync)
    expect(sqlite.StatementSync).toBe(StatementSync)
    expect(sqlite.constants).toBe(constants)
    expect(sqlite.Session).toBe(Session)
    expect(sqlite.backup).toBe(backup)
    expect(() => (backup as () => unknown)()).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "sourceDb" argument must be an object.' }))
    expect(() => new (sqlite.Session as new () => unknown)()).toThrow(expect.objectContaining({ code: 'ERR_ILLEGAL_CONSTRUCTOR', message: 'Illegal constructor' }))
  })

  it('the namespace, which a bundled require() reads, names every member Node has', () => {
    for (const name of ['DatabaseSync', 'StatementSync', 'Session', 'backup', 'constants']) expect(name in namespace, name).toBe(true)
  })

  it('constants are Node\'s values', () => {
    expect(constants.SQLITE_CHANGESET_ABORT).toBe(2)
    expect(constants.SQLITE_RECURSIVE).toBe(33)
    expect(Object.keys(constants)).toHaveLength(45)
    expect(Object.isFrozen(constants)).toBe(true)
  })
})
