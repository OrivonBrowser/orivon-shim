// process.emitWarning, the 'warning' event and the line that prints it, held equal to Node 24's: each case runs the same
// body in the page's process (on a throwaway target, stderr captured) and in a Node beside it. The pid in a line is the
// printing process's own, so `(node:PID)` stands for both. emitWarning is full: Node's own function has no
// once-per-code deduplication either, which the 'two of one code' case shows.

import { describe, expect, it } from 'vitest'
import { inNode, inPage, pageProcess } from './support/process-beside-node.js'

const CASES: Record<string, string> = {
  'a string': "process.emitWarning('hello')",
  'two strings, the hint only once': "process.emitWarning('one'); process.emitWarning('two')",
  'an Error': "process.emitWarning(new Error('boom'))",
  'an Error whose name was changed': "const e = new Error('boom'); e.name = 'MyWarning'; process.emitWarning(e)",
  'an Error with a code': "const e = new Error('boom'); e.code = 'X1'; process.emitWarning(e)",
  'an Error and a type, which is ignored': "process.emitWarning(new Error('boom'), 'DeprecationWarning')",
  'an Error with a detail': "const e = new Error('e'); e.detail = 'dd'; process.emitWarning(e)",
  'an Error and options, which are ignored': "const e = new Error('e'); process.emitWarning(e, { code: 'ZZ', type: 'Q' })",
  'a frozen Error': "process.emitWarning(Object.freeze(new Error('fz')))",
  'a type': "process.emitWarning('hello', 'CustomWarning')",
  'a type and a code': "process.emitWarning('hello', 'CustomWarning', 'C001')",
  'an options object': "process.emitWarning('hello', { type: 'T', code: 'C2', detail: 'some detail' })",
  'a detail alone': "process.emitWarning('hello', { detail: 'only detail' })",
  'a code alone': "process.emitWarning('hello', { code: 'ONLY' })",
  'an empty options object': "process.emitWarning('hello', {})",
  'a ctor as the type': "function f () {}; process.emitWarning('hello', f)",
  'a type and a ctor': "function f () {}; process.emitWarning('hello', 'CtorW', f)",
  'a type, a code and a ctor': "function f () {}; process.emitWarning('hello', 'CtorW', 'CODE9', f)",
  'a ctor in the options, which is only the stack': "function f () {}; process.emitWarning('hello', { ctor: f })",
  'a function as the code': "process.emitWarning('x', 'T', () => {})",
  'a type beside an options object that is the third argument': "process.emitWarning('x', { type: 'A' }, 'IGN')",
  'an empty string': "process.emitWarning('')",
  'an empty type': "process.emitWarning('x', '')",
  'a detail that is empty': "process.emitWarning('x', { detail: '' })",
  'a detail that is no string': "process.emitWarning('x', { detail: 5 })",
  'a message of two lines': "process.emitWarning('line1\\nline2')",
  'a detail of two lines': "process.emitWarning('m', { detail: 'd1\\nd2' })",
  'a number': "process.emitWarning(1)",
  'nothing': "process.emitWarning()",
  'undefined': "process.emitWarning(undefined)",
  'an object': "process.emitWarning({})",
  'a type that is a number': "process.emitWarning('x', 5)",
  'a type that is null': "process.emitWarning('x', null)",
  'a code that is a number': "process.emitWarning('x', 'T', 5)",
  'a code that is a number in the options': "process.emitWarning('x', { code: 5 })",
  'a type that is a number in the options': "process.emitWarning('x', { type: 5 })",
  'two of one code, which Node does not deduplicate': "process.emitWarning('a', 'DeprecationWarning', 'D1'); process.emitWarning('a', 'DeprecationWarning', 'D1')",
  'a warning and then a deprecation, the hint once': "process.emitWarning('a'); process.emitWarning('b', 'DeprecationWarning', 'D1'); process.emitWarning('b', 'DeprecationWarning', 'D1')",
  'noDeprecation and a DeprecationWarning': "process.noDeprecation = true; process.emitWarning('x', 'DeprecationWarning')",
  'noDeprecation and a DeprecationWarning with a code': "process.noDeprecation = true; process.emitWarning('x', 'DeprecationWarning', 'DEP1')",
  'noDeprecation and an Error named DeprecationWarning': "process.noDeprecation = true; const e = new Error('x'); e.name = 'DeprecationWarning'; process.emitWarning(e)",
  'noDeprecation and another type': "process.noDeprecation = true; process.emitWarning('x', 'Other')",
  'throwDeprecation, thrown later and not sent to a listener': "process.throwDeprecation = true; process.on('uncaughtException', (e, o) => log('uncaught', e.name, e.message, o)); process.on('warning', (w) => log('warning', w.name)); process.emitWarning('x', 'DeprecationWarning'); log('after')",
  'throwDeprecation and another type': "process.throwDeprecation = true; process.emitWarning('x', 'Other')",
  // From a promise reaction, where Node runs what is chained before the tick; the top level of a script differs between
  // a CommonJS one and an ES module, and the page's is an ES module's (process-ticks.test.ts).
  'the event, its arguments and its tick': "process.on('warning', (...a) => { log('event', a.length, a[0].name, a[0].message, a[0].code, a[0].detail, a[0] instanceof Error) }); Promise.resolve().then(() => { process.emitWarning('m', 'T', 'C'); log('sync-after'); process.nextTick(() => log('tick')); Promise.resolve().then(() => log('micro')); setImmediate(() => log('immediate')) })",
  'the event object': "process.on('warning', (w) => { log(Object.getOwnPropertyNames(w), String(w), w.stack.split('\\n')[0]) }); process.emitWarning('m', 'T', 'C'); process.emitWarning('m2', { type: 'T2', detail: 'dd' })",
  'one default listener, named onWarning': "log(process.listenerCount('warning'), process.listeners('warning').map((f) => f.name))",
  'no listener, nothing printed': "process.removeAllListeners('warning'); process.emitWarning('silent')",
  'a return value': "log(process.emitWarning('x'))",
  'the function taken off the process': "const { emitWarning } = process; emitWarning('x')",
  'the function length and name': "log(process.emitWarning.length, process.emitWarning.name)"
}

describe('process.emitWarning and the line it prints, beside Node 24', () => {
  it.each(Object.entries(CASES))('%s', async (_name, body) => {
    const node = inNode(body)
    const page = await inPage(body)
    expect(page).toEqual(node)
  })

  it('with traceDeprecation, a DeprecationWarning prints its stack and no hint, as Node does', async () => {
    const body = "process.traceDeprecation = true; process.emitWarning('x', 'DeprecationWarning', 'DEP2')"
    const node = inNode(body)
    const page = await inPage(body)
    const lines = (text: string): string[] => text.split('\n')
    expect(lines(page.stderr)[0]).toBe(lines(node.stderr)[0])
    expect(lines(page.stderr)[0]).toBe('(node:PID) [DEP2] DeprecationWarning: x')
    expect(lines(page.stderr)[1]).toMatch(/^ {4}at /)
    expect(page.stderr).not.toContain('--trace')
  })

  it('with traceDeprecation, another type still prints its line and the hint', async () => {
    const body = "process.traceDeprecation = true; process.emitWarning('x', 'Other')"
    expect(await inPage(body)).toEqual(inNode(body))
  })

  it('writes the whole line, hint included, with one stderr.write', async () => {
    const { process, chunks } = pageProcess()
    process.emitWarning('first', 'Custom', 'C1')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(chunks).toEqual([`(node:${process.pid}) [C1] Custom: first\n(Use \`node --trace-warnings ...\` to show where the warning was created)\n`])
  })

  it('prints the pid of the page process, and names the hint after the deprecation when the first warning is one', async () => {
    const { process, chunks } = pageProcess()
    process.emitWarning('old', 'DeprecationWarning')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(chunks).toEqual([`(node:${process.pid}) DeprecationWarning: old\n(Use \`node --trace-deprecation ...\` to show where the warning was created)\n`])
  })

  it('looks stderr.write up as each warning prints, so a patched one hears it, and a console.error does not', async () => {
    const { process, chunks } = pageProcess()
    const later: string[] = []
    process.stderr.write = (chunk: unknown): boolean => { later.push(String(chunk)); return true }
    process.emitWarning('late')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(chunks).toEqual([])
    expect(later).toHaveLength(1)
  })

  it('hands the warning to the host reporter when one is given, in place of stderr, and leaves other listeners their event', async () => {
    const { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } = await import('../globals.js')
    const seen: unknown[] = []
    const target: Parameters<typeof installGlobals>[1] = {}
    installGlobals({ reportError: (error, origin) => { seen.push([String((error as Error).message), origin]) }, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const heard: string[] = []
    target.process?.on('warning', (warning: Error) => { heard.push(warning.message) })
    target.process?.emitWarning('to the host')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(seen).toEqual([['to the host', 'warning']])
    expect(heard).toEqual(['to the host'])
  })
})
