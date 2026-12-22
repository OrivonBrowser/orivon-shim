// `util.promisify(setTimeout)` and `util.promisify(setImmediate)` give the `timers/promises` functions, as they do in Node,
// because the timer functions carry them under `util.promisify.custom`: an enumerable, non-configurable getter, with no setter,
// on Node's `setTimeout` and `setImmediate` and on no other timer function. The page's own functions (globals.ts) and the
// forwarders of `require('timers')` both carry it. Each case runs Node's module and the page's and compares the answers.

import * as nodeTimers from 'node:timers'
import nodeTimersPromises from 'node:timers/promises'
import nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../globals.js'
import pageTimers from '../timers.js'
import pageTimersPromises from '../timers-promises.js'
import pageUtil from '../util.js'

const CUSTOM = Symbol.for('nodejs.util.promisify.custom')

/** The page's timer functions, as globals.ts installs them on a throwaway object. */
const target: GlobalsTarget = {}
installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)

interface Side {
  util: { promisify: (fn: Function) => (...args: unknown[]) => Promise<unknown> & { custom: symbol } }
  promises: Record<string, unknown>
  /** The functions that `setTimeout` and the others name in a program. */
  global: Record<string, Function>
  /** `require('timers')`'s. */
  module: Record<string, Function>
}

const sides: Array<[string, Side]> = [
  ['node', { util: nodeUtil as unknown as Side['util'], promises: nodeTimersPromises as unknown as Side['promises'], global: globalThis as unknown as Side['global'], module: nodeTimers as unknown as Side['module'] }],
  ['page', { util: pageUtil as unknown as Side['util'], promises: pageTimersPromises as unknown as Side['promises'], global: target as unknown as Side['global'], module: pageTimers as unknown as Side['module'] }]
]

/** The same scenario on both sides; the page's answer must equal Node's. */
async function same (scenario: (side: Side) => Promise<unknown> | unknown): Promise<unknown> {
  const answers: unknown[] = []
  for (const [, side] of sides) answers.push(await scenario(side))
  expect(answers[1]).toEqual(answers[0])
  return answers[0]
}

const describeError = (error: unknown): unknown => {
  const e = error as Error & { code?: string }
  return [e.constructor.name, e.code, e.message]
}

describe('the custom form on the timer functions', () => {
  for (const place of ['global', 'module'] as const) {
    for (const name of ['setTimeout', 'setImmediate'] as const) {
      it(`${place === 'global' ? '' : 'require("timers").'}${name} carries the registry symbol as Node's getter`, async () => {
        await same((side) => {
          const descriptor = Object.getOwnPropertyDescriptor((place === 'global' ? side.global : side.module)[name]!, CUSTOM)!
          return [typeof descriptor.get, descriptor.set, descriptor.enumerable, descriptor.configurable, 'value' in descriptor, descriptor.get?.call(undefined) === side.promises[name]]
        })
      })
    }
    for (const name of ['setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate'] as const) {
      it(`${place === 'global' ? '' : 'require("timers").'}${name} carries none`, async () => {
        await same((side) => Object.getOwnPropertyDescriptor((place === 'global' ? side.global : side.module)[name]!, CUSTOM))
      })
    }
  }

  it('lists the symbol among the own symbols of the function, and no other property', async () => {
    await same((side) => [Object.getOwnPropertySymbols(side.global.setTimeout!).map(String), Object.getOwnPropertySymbols(side.global.setImmediate!).map(String), Object.getOwnPropertyNames(side.global.setTimeout!).includes('prototype')])
  })

  it('cannot be set or deleted on the function, in strict code', async () => {
    await same((side) => {
      'use strict'
      const results: unknown[] = []
      for (const act of [() => { (side.global.setTimeout as unknown as Record<symbol, unknown>)[CUSTOM] = 1 }, () => { delete (side.global.setTimeout as unknown as Record<symbol, unknown>)[CUSTOM] }]) {
        // The message quotes the function's source, which is each side's own; its start says what was refused.
        try { act(); results.push('done') } catch (error) { results.push([...(describeError(error) as string[]).slice(0, 2), (error as Error).message.split(' of function ')[0]]) }
      }
      return results
    })
  })
})

describe('util.promisify of the timer functions', () => {
  for (const place of ['global', 'module'] as const) {
    it(`${place === 'global' ? 'setTimeout' : 'require("timers").setTimeout'} resolves with the value after the delay, and is the timers/promises function`, async () => {
      await same(async (side) => {
        const sleep = side.util.promisify((place === 'global' ? side.global : side.module).setTimeout!)
        const started = Date.now()
        const value = await sleep(20, 'v')
        return [value, Date.now() - started >= 15, sleep === side.promises.setTimeout, sleep.name, sleep.length]
      })
    })
    it(`${place === 'global' ? 'setImmediate' : 'require("timers").setImmediate'} resolves with the value, and is the timers/promises function`, async () => {
      await same(async (side) => {
        const immediate = side.util.promisify((place === 'global' ? side.global : side.module).setImmediate!)
        return [await immediate('w'), immediate === side.promises.setImmediate, immediate.name]
      })
    })
  }

  it('gives the timers/promises function the symbol as its own value, as Node does for a custom form', async () => {
    await same((side) => {
      side.util.promisify(side.global.setTimeout!)
      const descriptor = Object.getOwnPropertyDescriptor(side.promises.setTimeout as object, CUSTOM)
      return descriptor === undefined ? 'none' : [descriptor.value === side.promises.setTimeout, descriptor.enumerable, descriptor.writable, descriptor.configurable]
    })
  })

  it('takes the signal and ref options of the promise form', async () => {
    await same(async (side) => {
      const sleep = side.util.promisify(side.global.setTimeout!)
      const controller = new AbortController()
      const pending = sleep(1000, 'v', { signal: controller.signal })
      controller.abort()
      const aborted = await pending.then(() => 'resolved', (error: unknown) => describeError(error))
      return [aborted, await sleep(1, 'again', { ref: false })]
    })
  })

  it('rejects the promise for a bad argument, as Node does', async () => {
    await same(async (side) => {
      const sleep = side.util.promisify(side.global.setTimeout!)
      return await sleep(1, 'v', 5).then(() => 'resolved', (error: unknown) => describeError(error))
    })
  })

  it('wraps setInterval as any callback function: it returns a function that rejects at once', async () => {
    await same(async (side) => {
      const wrapped = side.util.promisify(side.global.setInterval!)
      return [typeof wrapped, wrapped === side.global.setInterval, await wrapped(1, 'v').then(() => 'resolved', (error: unknown) => describeError(error))]
    })
  })
})

describe('the getter, in a realm that has not loaded timers/promises', () => {
  it('answers undefined, and promisify then wraps the function as it wraps any other', () => {
    const slot = Symbol.for('orivon.timers.promises')
    const held = (globalThis as unknown as Record<symbol, unknown>)[slot]
    delete (globalThis as unknown as Record<symbol, unknown>)[slot]
    try {
      expect((target.setTimeout as unknown as Record<symbol, unknown>)[CUSTOM]).toBeUndefined()
      expect(pageUtil.promisify(target.setTimeout as never)).not.toBe(pageTimersPromises.setTimeout)
    } finally {
      ;(globalThis as unknown as Record<symbol, unknown>)[slot] = held
    }
    expect((target.setTimeout as unknown as Record<symbol, unknown>)[CUSTOM]).toBe(pageTimersPromises.setTimeout)
  })
})
