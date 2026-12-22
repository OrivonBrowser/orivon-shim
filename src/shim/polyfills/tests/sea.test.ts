// `node:sea` answers outside a single executable application as Node 24.11.1's own does: `isSea()` is false, and each
// asset function checks its arguments, then throws ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION. Each call is made on
// both, with arguments that pass the checks and arguments that fail them, and the answers are held equal.

import nodeSea from 'node:sea'
import { describe, expect, it } from 'vitest'
import sea, * as seaNamespace from '../sea.js'

type Sea = typeof nodeSea

/** What a call answers or the error it throws, as a value that compares. */
function outcome (fn: () => unknown): unknown {
  try {
    return { returned: fn() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { thrown: name, code, message, kind: (error as object).constructor.name }
  }
}

const own = sea as unknown as Sea

describe('node:sea is the module Node has', () => {
  it('lists the five functions Node lists, in its order, each with its arity', () => {
    expect(Object.keys(sea)).toEqual(Object.keys(nodeSea))
    expect(Object.keys(seaNamespace).filter((name) => name !== 'default').sort()).toEqual([...Object.keys(nodeSea)].sort())
    for (const name of Object.keys(nodeSea) as Array<keyof Sea>) {
      expect([name, own[name].length, own[name].name]).toEqual([name, nodeSea[name].length, nodeSea[name].name])
    }
    expect(Object.getPrototypeOf(sea)).toBe(Object.prototype)
  })

  it('says it is no single executable application', () => {
    expect(own.isSea()).toBe(false)
    expect(own.isSea()).toBe(nodeSea.isSea())
  })
})

describe('node:sea throws what Node throws outside a single executable application', () => {
  const calls: Array<[string, (module: Sea) => unknown]> = [
    ['getAsset with no key', (module) => (module.getAsset as () => unknown)()],
    ['getAsset with a key that is no string', (module) => (module.getAsset as (key: unknown) => unknown)(5)],
    ['getAsset with a key', (module) => module.getAsset('key')],
    ['getAsset with an encoding that is no string', (module) => (module.getAsset as (key: unknown, encoding: unknown) => unknown)('key', 5)],
    ['getAsset with null for its encoding', (module) => (module.getAsset as (key: unknown, encoding: unknown) => unknown)('key', null)],
    ['getAsset with a bad key and a bad encoding: the encoding is named', (module) => (module.getAsset as (key: unknown, encoding: unknown) => unknown)(5, 5)],
    ['getAsset with a key and an encoding', (module) => module.getAsset('key', 'utf8')],
    ['getAsset with a key and an encoding no one knows', (module) => module.getAsset('key', 'no-such-encoding')],
    ['getRawAsset with no key', (module) => (module.getRawAsset as () => unknown)()],
    ['getRawAsset with a key that is no string', (module) => (module.getRawAsset as (key: unknown) => unknown)({})],
    ['getRawAsset with a key', (module) => module.getRawAsset('key')],
    ['getAssetAsBlob with no key', (module) => (module.getAssetAsBlob as () => unknown)()],
    ['getAssetAsBlob with a key that is no string', (module) => (module.getAssetAsBlob as (key: unknown, options: unknown) => unknown)(5, {})],
    ['getAssetAsBlob with a key', (module) => module.getAssetAsBlob('key')],
    ['getAssetAsBlob with a key and options', (module) => module.getAssetAsBlob('key', { type: 'text/plain' })],
    ['getAssetAsBlob with options that are no object', (module) => (module.getAssetAsBlob as (key: unknown, options: unknown) => unknown)('key', 5)],
    ['getAssetKeys', (module) => module.getAssetKeys()],
    ['getAssetKeys with an argument', (module) => (module.getAssetKeys as (extra: unknown) => unknown)(1)]
  ]

  it.each(calls)('%s', (_name, call) => {
    expect(outcome(() => call(own))).toEqual(outcome(() => call(nodeSea)))
  })

  it('names ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION for a call that passes the checks, and ERR_INVALID_ARG_TYPE for one that fails them', () => {
    expect(outcome(() => own.getRawAsset('key'))).toMatchObject({ thrown: 'Error', code: 'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION' })
    expect(outcome(() => own.getAssetKeys())).toMatchObject({ thrown: 'Error', code: 'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION' })
    expect(outcome(() => (own.getRawAsset as (key: unknown) => unknown)(5))).toMatchObject({ thrown: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
  })
})
