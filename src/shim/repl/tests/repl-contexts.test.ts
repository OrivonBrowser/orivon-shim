// What a session does with its context, held to Node 24.11.1: each is typed into Node's REPL and into the page's, and the
// two transcripts must be equal. Where the page differs, support-claims.test.ts pins the difference.

import { describe, expect, it } from 'vitest'
import { inNode, inShim, withoutFrames, type Context } from './repl-support.js'

type Session = (ctx: Context) => Promise<void>
type Options = Record<string, unknown> | ((ctx: Context) => Record<string, unknown>)

const typed = (lines: string[], options: Options = {}): Session => async (ctx) => {
  ctx.repl.start({ input: ctx.input, output: ctx.output, terminal: false, prompt: '> ', ...(typeof options === 'function' ? options(ctx) : options) })
  for (const line of lines) await ctx.send(line + '\n')
}

const strict: Options = ({ repl }) => ({ replMode: repl.REPL_MODE_STRICT })

const SESSIONS: Record<string, Session> = {
  'declarations across inputs, one across two lines, and .clear': typed(['let a = 1', 'const b = 2', 'class C {}', '[a, b, typeof C]', 'let a = 3', 'b = 5', 'let m = 1,', 'n = 2', 'm + n', '.clear', 'typeof a', 'let a = 9', 'a']),
  'strict mode across inputs': typed(['let s = 1', 's', 'undeclaredInStrict = 2', 'globalThis === this', '.clear', 's'], strict),
  'a var and a function declaration in strict mode print nothing, over a name the context holds too': typed(['var a = 1', 'var x', 'var { p } = { p: 2 }', 'p', 'function process () {}', 'typeof process', 'function f () {}', 'function f () {}', 'name = 2', 'function name () {}', 'for (var i = 0; i < 2; i++) i'], strict),
  'the console and what is in scope': typed(['console.log("to the output", { a: 1 })', 'globalThis === this', 'global === globalThis', 'typeof require', 'require("path").posix.join("a", "b")', 'typeof module', '[] instanceof Array', '1', '_']),
  'a completion on a global and on a property': async (ctx) => {
    const server = ctx.repl.start({ input: ctx.input, output: ctx.output, terminal: false, prompt: '> ' }) as unknown as { complete: (line: string, callback: (error: unknown, result: unknown) => void) => void }
    await ctx.send('var completed = { alpha: 1, beta: 2 }\n')
    for (const line of ['completed.', 'completed.al', 'setTime']) {
      await new Promise<void>((resolve) => { server.complete(line, (error, result) => { ctx.log(line, String(error), result); resolve() }) })
    }
  },
  'context, shared with the caller': async (ctx) => {
    const server = ctx.repl.start({ input: ctx.input, output: ctx.output, terminal: false, prompt: '> ' })
    const context = server.context as Record<string, unknown>
    context.fromOutside = 41
    for (const line of ['fromOutside + 1', 'var madeInside = 1', 'assignedInside = 2']) await ctx.send(line + '\n')
    ctx.log(context.madeInside, context.assignedInside, context === globalThis, 'assignedInside' in globalThis)
  },
  '.editor evaluates what was typed, and a later line sees it': async (ctx) => {
    ctx.repl.start({ input: ctx.input, output: ctx.output, terminal: true, prompt: '> ' })
    for (const text of ['.editor\n', 'let edited = 1\n', 'edited + 1\n']) await ctx.send(text)
    await ctx.send('\x04', 40)
    await ctx.send('edited\n')
  }
}

describe('a REPL\'s context, beside Node 24.11.1', () => {
  it.each(Object.entries(SESSIONS))('%s', async (_name, session) => {
    const node = await inNode(session)
    const shim = await inShim(session)
    expect(withoutFrames(shim)).toEqual(withoutFrames(node))
    expect(node.out.length + node.log.length).toBeGreaterThan(0)
  }, 30000)
})

describe('a REPL with useGlobal, beside Node 24.11.1', () => {
  it('keeps a let, const and class for the next line and refuses to declare one again', async () => {
    // Both sides run in this one realm, whose global scope keeps what Node's side declares: each has names of its own.
    const lines = ['let _a = 1', '_a', 'let _a = 2', 'const _b = 2', 'const _b = 3', 'var _a = 3', 'class _C {}', 'class _C {}', 'typeof _C', 'var _v = 1', 'let _v = 2', '_a = 7', '_a']
    const out = async (side: typeof inNode, tag: string): Promise<string> => withoutFrames(await side(typed(lines.map((line) => line.replace(/_([abCv])\b/g, `${tag}$1`)), { useGlobal: true }))).out.replaceAll(tag, '_')
    expect(await out(inShim, 'shimRepl')).toBe(await out(inNode, 'nodeRepl'))
  }, 30000)
})
