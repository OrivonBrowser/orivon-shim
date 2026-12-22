// What a line throws after it returned, on a page: the page raises it as an `error` or `unhandledrejection` event, and
// the REPL prints it as Node's does. The events here are dispatched with what the typed line made.

import { describe, expect, it } from 'vitest'
import { inNode, inShim, withoutFrames, type Context } from './repl-support.js'

interface Fired { error?: unknown, reason?: unknown, filename?: string, preventDefault: () => void, stopImmediatePropagation: () => void }

/** A page's listeners, on the global object for as long as `run` takes. */
async function withEvents<T> (run: (fire: (type: string, fields: Partial<Fired>) => boolean, listening: (type: string) => number) => Promise<T>): Promise<T> {
  const listeners = new Map<string, Set<(event: Fired) => void>>()
  const page = globalThis as unknown as Record<string, unknown>
  const before = { add: page.addEventListener, remove: page.removeEventListener }
  page.addEventListener = (type: string, listener: (event: Fired) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener) }
  page.removeEventListener = (type: string, listener: (event: Fired) => void) => { listeners.get(type)?.delete(listener) }
  try {
    return await run((type, fields) => {
      let prevented = false
      for (const listener of listeners.get(type) ?? []) listener({ ...fields, preventDefault: () => { prevented = true }, stopImmediatePropagation: () => {} })
      return prevented
    }, (type) => listeners.get(type)?.size ?? 0)
  } finally {
    page.addEventListener = before.add
    page.removeEventListener = before.remove
  }
}

describe('a REPL, and what a line throws later', () => {
  it('prints it as Node does, and leaves what is not its own to the page', async () => {
    const lines = ['setTimeout(() => { throw new Error("late") }, 1); 1', 'Promise.reject(new TypeError("unheard")); 2', '3']
    const start = (ctx: Context): { context: Record<string, unknown>, close: () => void } => ctx.repl.start({ input: ctx.input, output: ctx.output, terminal: false, prompt: '> ' }) as unknown as { context: Record<string, unknown>, close: () => void }
    const node = await inNode(async (ctx) => {
      start(ctx)
      for (const line of lines) await ctx.send(line + '\n', 60)
    })
    const shim = await withEvents(async (fire, listening) => await inShim(async (ctx) => {
      const server = start(ctx)
      // The same errors, made by the line and held back, for the events to carry as a page's would.
      await ctx.send('var late = new Error("late"), unheard = new TypeError("unheard"); 1\n')
      const { late, unheard } = server.context
      ctx.output.read()
      expect(fire('error', { error: late })).toBe(true)
      expect(fire('unhandledrejection', { reason: unheard })).toBe(true)
      expect(fire('error', { error: new Error('the page\'s own') })).toBe(false)
      await ctx.send('3\n')
      server.close()
      await ctx.wait(10)
      // `error` keeps the one listener `domain` adds for good.
      expect([listening('unhandledrejection'), listening('error')]).toEqual([0, 1])
      expect(fire('error', { error: late })).toBe(false)
    }))
    const printed = (out: string): string[] => out.split('\n').filter((line) => line.includes('Uncaught'))
    expect(printed(withoutFrames(shim).out)).toEqual(printed(withoutFrames(node).out))
    expect(shim.log).toEqual([])
    expect(shim.out).toContain('> 3\n')
  }, 30000)
})
