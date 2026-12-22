// The `console` module: `Console` defined on the global console as Node defines it, the members the page's console may lack
// (`profile`, `profileEnd`, `timeStamp`, `createTask`, `context`) forwarded when it has them and answered as Node answers
// without an inspector when it does not.

import nodeConsole from 'node:console'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import consoleModule, * as consoleNamespace from '../console.js'
import { Console } from '../console-class.js'
import type { SupportLevel, SupportTable } from '../../support-table.js'

const NODE_MEMBERS = ['log', 'info', 'debug', 'warn', 'error', 'dir', 'time', 'timeEnd', 'timeLog', 'trace', 'assert', 'clear', 'count', 'countReset', 'group', 'groupEnd', 'table', 'dirxml', 'groupCollapsed', 'profile', 'profileEnd', 'timeStamp', 'context', 'createTask']

const supportTable = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable

/** The level of every row of the support table that names a member of the `console` module. */
function levelsOf (member: string): SupportLevel[] {
  const module = supportTable.modules.find((entry) => entry.runtime === 'node' && entry.name === 'console')
  return (module?.rows ?? []).filter((row) => row.members.includes(member)).map((row) => row.level)
}

const CONTEXT_MEMBER_NAMES = ['dir', 'dirXml', 'table', 'groupEnd', 'clear', 'count', 'countReset', 'profile', 'profileEnd', 'debug', 'error', 'info', 'log', 'warn', 'trace', 'group', 'groupCollapsed', 'assert', 'time', 'timeLog', 'timeEnd', 'timeStamp']

const nodeCreateTask = (name: string): unknown => (nodeConsole as unknown as { createTask: (name: string) => unknown }).createTask(name)

afterEach(() => { vi.unstubAllGlobals() })

describe('console.Console', () => {
  it('is defined on the global console as Node defines it on its own: a data property, writable, enumerable and configurable', () => {
    const mine = Object.getOwnPropertyDescriptor(globalThis.console, 'Console')!
    const theirs = Object.getOwnPropertyDescriptor(nodeConsole, 'Console')!
    expect(mine.value).toBe(Console)
    expect({ ...mine, value: undefined }).toEqual({ ...theirs, value: undefined })
    expect(globalThis.console).toBe(consoleModule)
    expect((globalThis.console as unknown as { Console: unknown }).Console).toBe(consoleNamespace.Console)
  })

  it('makes the global console an instance of it, and a Console of its own an instance of nothing else', () => {
    expect(globalThis.console instanceof Console).toBe(true)
    expect(globalThis.console instanceof consoleNamespace.Console).toBe(true)
    expect(Object.create(null) instanceof Console).toBe(false)
  })

  it('writes through the page\'s console to the streams it is given, with the methods of Node\'s class', () => {
    const lines: string[] = []
    const stream = { write: (chunk: string) => { lines.push(chunk) } }
    const own = new (globalThis.console as unknown as { Console: new (stream: object) => { log: (...args: unknown[]) => void, group: (...args: unknown[]) => void, table: (...args: unknown[]) => void } }).Console(stream)
    own.log('%s and %d', 'text', 4)
    own.group('g')
    own.table([{ a: 1 }])
    expect(lines.join('')).toBe('text and 4\ng\n  ┌─────────┬───┐\n  │ (index) │ a │\n  ├─────────┼───┤\n  │ 0       │ 1 │\n  └─────────┴───┘\n')
  })
})

describe('the members of the console module', () => {
  it('has every member of Node\'s console, each a function that answers when called', () => {
    const named = consoleNamespace as unknown as Record<string, unknown>
    for (const member of NODE_MEMBERS) expect(typeof named[member], member).toBe('function')
    expect(Object.keys(nodeConsole).filter((key) => key !== 'Console').sort()).toEqual([...NODE_MEMBERS].sort())
  })

  it('forwards profile, profileEnd, timeStamp, createTask and context to the page\'s console, with it as this, when it has them', () => {
    const calls: Array<[string, unknown, unknown[]]> = []
    const page: Record<string, unknown> = {}
    for (const member of ['profile', 'profileEnd', 'timeStamp', 'createTask', 'context']) {
      page[member] = function (this: unknown, ...args: unknown[]) { calls.push([member, this, args]); return `${member} answered` }
    }
    vi.stubGlobal('console', page)
    expect(consoleNamespace.profile('p')).toBe('profile answered')
    expect(consoleNamespace.profileEnd('p')).toBe('profileEnd answered')
    expect(consoleNamespace.timeStamp('label')).toBe('timeStamp answered')
    expect(consoleNamespace.createTask('task')).toBe('createTask answered')
    expect(consoleNamespace.context('ctx')).toBe('context answered')
    expect(calls).toEqual([
      ['profile', page, ['p']], ['profileEnd', page, ['p']], ['timeStamp', page, ['label']], ['createTask', page, ['task']], ['context', page, ['ctx']]
    ])
  })

  it('answers as Node does without an inspector when the page\'s console lacks them: nothing from the three profile calls, a task that runs its function', () => {
    vi.stubGlobal('console', {})
    expect(consoleNamespace.profile('p')).toBeUndefined()
    expect(consoleNamespace.profileEnd('p')).toBeUndefined()
    expect(consoleNamespace.timeStamp('label')).toBeUndefined()
    const task = consoleNamespace.createTask('task') as { run: (fn: () => unknown) => unknown }
    const real = nodeCreateTask('task') as unknown as { run: (fn: () => unknown) => unknown }
    expect(Object.keys(task)).toEqual(Object.keys(real))
    expect(Object.getPrototypeOf(task)).toBe(Object.prototype)
    expect(task.run(() => 42)).toBe(real.run(() => 42))
    expect(task.run.length).toBe(real.run.length)
    expect(() => consoleNamespace.createTask()).toThrow('First argument must be a non-empty string.')
    const refusal = (build: () => unknown): string => { try { build() } catch (error) { return `${(error as Error).name}: ${(error as Error).message}` } return 'no error' }
    expect(refusal(() => consoleNamespace.createTask())).toBe(refusal(() => nodeCreateTask(undefined as never)))
    expect(refusal(() => consoleNamespace.createTask(''))).toBe(refusal(() => nodeCreateTask('')))
  })

  it('answers a page console\'s own task as it is: an object of the engine\'s own class where Node\'s task is a plain object, with a run that calls its function as Node\'s does', () => {
    // Chromium's task: an object whose class has no name, so `constructor !== Object`; Node's is `{ run }` over `Object.prototype`.
    const engineTask = new (class { run (fn: () => unknown): unknown { return fn() } })()
    vi.stubGlobal('console', { createTask: () => engineTask })
    const task = consoleNamespace.createTask('n') as { run: (fn: () => unknown) => unknown }
    expect(task).toBe(engineTask)
    expect(Object.getPrototypeOf(task)).not.toBe(Object.prototype)
    expect(Object.getPrototypeOf(nodeCreateTask('n'))).toBe(Object.prototype)
    expect(task.run(() => 42)).toBe((nodeCreateTask('n') as { run: (fn: () => unknown) => unknown }).run(() => 42))
  })

  it('is filed as different: the page console\'s task is not a plain object, where Node\'s is, and the row says so', () => {
    expect(levelsOf('createTask')).toEqual(['different'])
    const module = supportTable.modules.find((entry) => entry.runtime === 'node' && entry.name === 'console')
    const row = module?.rows.find((candidate) => candidate.members.includes('createTask'))
    expect(row?.members).toEqual(['createTask'])
    expect(row?.note).toMatch(/plain object/)
    expect(row?.note).toMatch(/class/)
  })

  it('makes a console context over the global console when the page has none: V8\'s 22 members, each answering through the page\'s console', () => {
    const seen: unknown[][] = []
    const page: Record<string, (...args: unknown[]) => void> = {}
    for (const member of ['dir', 'dirxml', 'table', 'groupEnd', 'clear', 'count', 'countReset', 'profile', 'profileEnd', 'debug', 'error', 'info', 'log', 'warn', 'trace', 'group', 'groupCollapsed', 'assert', 'time', 'timeLog', 'timeEnd', 'timeStamp']) {
      page[member] = (...args) => { seen.push([member, ...args]) }
    }
    vi.stubGlobal('console', page)
    const made = consoleNamespace.context('name') as Record<string, (...args: unknown[]) => void> & { log: (...args: unknown[]) => void, dirXml: (...args: unknown[]) => void, timeStamp: (...args: unknown[]) => void }
    const real = (nodeConsole as unknown as { context: (name: string) => unknown }).context('name') as Record<string, unknown>
    expect(Object.keys(made)).toEqual(Object.keys(real))
    expect(Object.keys(made)).toHaveLength(22)
    // V8's context has a prototype of its own, empty, over `Object.prototype`.
    expect(Object.getPrototypeOf(real)).not.toBe(Object.prototype)
    expect(Object.getPrototypeOf(made)).not.toBe(Object.prototype)
    expect(Object.getPrototypeOf(Object.getPrototypeOf(made))).toBe(Object.prototype)
    for (const key of Object.keys(real)) expect([key, (made[key] as unknown as { name: string, length: number }).name, (made[key] as unknown as { length: number }).length]).toEqual([key, (real[key] as { name: string }).name, (real[key] as { length: number }).length])
    made.log('a', 1)
    made.dirXml('x')
    made.timeStamp('s')
    expect(seen).toEqual([['log', 'a', 1], ['dirxml', 'x'], ['timeStamp', 's']])
  })

  it('makes that context as V8 makes one: an own empty prototype, and members that are methods of length 1 with no prototype, spelled `dirXml`', () => {
    vi.stubGlobal('console', {})
    const made = consoleNamespace.context('name') as Record<string, unknown>
    const real = (nodeConsole as unknown as { context: (name: string) => Record<string, unknown> }).context('name')
    const shapeOf = (context: Record<string, unknown>): unknown => {
      const proto = Object.getPrototypeOf(context) as object
      return [
        Reflect.ownKeys(context), Reflect.ownKeys(proto), Object.getPrototypeOf(proto) === Object.prototype, proto === Object.prototype, Object.isExtensible(context),
        Reflect.ownKeys(context).map((key) => {
          const method = context[key as string] as Function
          const descriptor = Object.getOwnPropertyDescriptor(context, key)!
          return [key, method.name, method.length, Object.prototype.hasOwnProperty.call(method, 'prototype'), descriptor.writable, descriptor.enumerable, descriptor.configurable]
        })
      ]
    }
    expect(shapeOf(made)).toEqual(shapeOf(real))
    expect(Reflect.ownKeys(made)).toEqual(CONTEXT_MEMBER_NAMES)
    expect('dirxml' in made).toBe(false)
  })

  it('forwards every argument a member of that context is given, and none when it is given none', () => {
    const seen: unknown[][] = []
    vi.stubGlobal('console', { log: (...args: unknown[]) => { seen.push(args) }, dirxml: (...args: unknown[]) => { seen.push(['dirxml', ...args]) } })
    const made = consoleNamespace.context('name') as Record<string, (...args: unknown[]) => unknown>
    made.log!()
    made.log!('a', 'b', 'c')
    made.dirXml!(1, 2)
    expect(seen).toEqual([[], ['a', 'b', 'c'], ['dirxml', 1, 2]])
  })

  it('answers a page console\'s own context as it is, and that context has Node\'s 22 members in Node\'s order, each of Node\'s name and length, as Chromium\'s does', () => {
    const real = (nodeConsole as unknown as { context: (name: string) => Record<string, unknown> }).context('n')
    const answered: unknown[] = []
    // A page console that answers `context` as Chromium's does: V8's own object, which Node's context is.
    vi.stubGlobal('console', { context: (name: string) => { const made = (nodeConsole as unknown as { context: (name: string) => object }).context(name); answered.push(made); return made } })
    const made = consoleNamespace.context('n') as Record<string, unknown>
    expect(made).toBe(answered[0])
    expect(Reflect.ownKeys(made)).toEqual(CONTEXT_MEMBER_NAMES)
    expect(Reflect.ownKeys(real)).toEqual(CONTEXT_MEMBER_NAMES)
    for (const key of CONTEXT_MEMBER_NAMES) {
      const method = made[key] as { name: string, length: number }
      expect([key, method.name, method.length]).toEqual([key, key, 1])
      expect(Object.getOwnPropertyDescriptor(made, key), key).toMatchObject({ writable: true, enumerable: true, configurable: true })
    }
  })

  it('is filed as full: the page console\'s own context is Node\'s 22 members, and no row of the table calls it different', () => {
    expect(levelsOf('context')).toEqual(['full'])
  })

  it('forwards the members it always had to the page\'s console when they are called, so a console patched since answers', () => {
    const spy = vi.spyOn(globalThis.console, 'log').mockImplementation(() => {})
    consoleNamespace.log('a', 1)
    expect(spy).toHaveBeenCalledWith('a', 1)
  })
})
