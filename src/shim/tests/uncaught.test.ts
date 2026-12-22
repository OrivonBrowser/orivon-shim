// The one way the shim hands the process what a callback of the app threw (../uncaught.ts): through the realm's
// `process.nextTick`, whose throws the page's process reports to an 'uncaughtException' listener or else to the
// page's own error handling, and Node's to its own.

import { EventEmitter } from 'events'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import { fromEventLoop, queueFromEventLoop, throwUncaught } from '../uncaught.js'
import { captureUncaught, expectUncaught } from './support/uncaught-capture.js'

const PATHS = { root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }

/** A realm as the page holds one: the shim's process on its global, and the page's own `reportError`. */
function pageRealm (): GlobalsTarget & { reportError: Mock<(error: unknown) => void> } {
  const target: GlobalsTarget & { reportError: Mock<(error: unknown) => void> } = { reportError: vi.fn<(error: unknown) => void>() }
  installGlobals(PATHS, target)
  return target
}

const turn = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('throwUncaught in a page', () => {
  it('reaches the app\'s process.on(\'uncaughtException\') listener, as Node delivers an uncaught exception', async () => {
    const realm = pageRealm()
    const heard: unknown[] = []
    realm.process?.on('uncaughtException', (error, origin) => { heard.push([error, origin]) })
    const thrown = new Error('listener threw')
    throwUncaught(thrown, realm)
    expect(heard).toEqual([])
    await turn()
    expect(heard).toEqual([[thrown, 'uncaughtException']])
    expect(realm.reportError).not.toHaveBeenCalled()
  })

  it('reaches the page\'s own error handling when the app set no process listener', async () => {
    const realm = pageRealm()
    const thrown = new Error('no listener')
    throwUncaught(thrown, realm)
    await turn()
    expect(realm.reportError).toHaveBeenCalledWith(thrown)
  })

  it('is thrown from a task of its own in a realm with no process', async () => {
    const capture = captureUncaught()
    try {
      const thrown = new Error('no process here')
      throwUncaught(thrown, {})
      await capture.settle()
      expect(capture.uncaught).toEqual([thrown])
      expect(capture.rejected).toEqual([])
    } finally {
      capture.dispose()
    }
  })
})

describe('fromEventLoop', () => {
  it('runs at once, so what it does keeps its order', () => {
    const order: string[] = []
    order.push('before')
    fromEventLoop(() => { order.push('run') })
    order.push('after')
    expect(order).toEqual(['before', 'run', 'after'])
  })

  it('makes an \'error\' emitted with no listener inside a promise callback the process\'s uncaught exception, never a rejection', async () => {
    const capture = captureUncaught()
    try {
      const emitter = new EventEmitter()
      const error = new Error('nobody listens')
      await Promise.resolve().then(() => { fromEventLoop(() => { emitter.emit('error', error) }) })
      await capture.settle()
      expect(capture.uncaught).toEqual([error])
      expect(capture.rejected).toEqual([])
    } finally {
      capture.dispose()
    }
  })

  it('stops what it runs at the throw, as a callback of Node\'s event loop stops', async () => {
    const capture = captureUncaught()
    try {
      const after = vi.fn()
      const listener = (): void => { throw new Error('first') }
      fromEventLoop(() => { listener(); after() })
      await capture.settle()
      expect(after).not.toHaveBeenCalled()
      expect(capture.uncaught).toHaveLength(1)
    } finally {
      capture.dispose()
    }
  })
})

describe('queueFromEventLoop', () => {
  it('runs on a tick, after what is running now and the reactions chained, in the order it was queued in', async () => {
    const order: string[] = []
    queueFromEventLoop(() => { order.push('first') })
    queueMicrotask(() => { order.push('second') })
    queueFromEventLoop(() => { order.push('third') })
    order.push('now')
    await new Promise((resolve) => { process.nextTick(resolve) })
    expect(order).toEqual(['now', 'second', 'first', 'third'])
  })

  it('makes what it throws the process\'s uncaught exception through `process.nextTick`, which a bare microtask\'s throw does not', async () => {
    const capture = captureUncaught()
    try {
      queueFromEventLoop(() => { throw new Error('routed') })
      queueMicrotask(() => { throw new Error('bare') })
      await capture.settle()
      expect((capture.uncaught as Error[]).map((error) => error.message).sort()).toEqual(['bare', 'routed'])
      expect((capture.windowOnly as Error[]).map((error) => error.message)).toEqual(['bare'])
    } finally {
      capture.dispose()
    }
  })

  it('keeps the next queued run going after one threw', async () => {
    const capture = captureUncaught()
    try {
      const after = vi.fn()
      queueFromEventLoop(() => { throw new Error('first') })
      queueFromEventLoop(after)
      await capture.settle()
      expect(after).toHaveBeenCalledOnce()
      expectUncaught(capture, ['first'])
    } finally {
      capture.dispose()
    }
  })
})

describe('process.stdout.write in a page', () => {
  it('a callback that throws reaches the app\'s process.on(\'uncaughtException\') listener, as Node\'s does', async () => {
    const realm = pageRealm()
    const heard: unknown[] = []
    realm.process?.on('uncaughtException', (error) => { heard.push(error) })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const capture = captureUncaught()
    try {
      const thrown = new Error('write callback threw')
      realm.process?.stdout.write('line\n', () => { throw thrown })
      await capture.settle()
      expect(heard).toEqual([thrown])
      expect(capture.uncaught).toEqual([])
      expect(realm.reportError).not.toHaveBeenCalled()
    } finally {
      capture.dispose()
      vi.restoreAllMocks()
    }
  })

  it('with no listener reaches the page\'s own error handling', async () => {
    const realm = pageRealm()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const capture = captureUncaught()
    try {
      const thrown = new Error('write callback threw')
      realm.process?.stderr.write('line\n', () => { throw thrown })
      await capture.settle()
      expect(realm.reportError).toHaveBeenCalledWith(thrown)
      expect(capture.uncaught).toEqual([])
    } finally {
      capture.dispose()
      vi.restoreAllMocks()
    }
  })
})
