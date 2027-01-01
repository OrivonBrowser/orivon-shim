// A worklet module's text compiled and run by an indirect `eval`, here Node's in place of the worklet's.
import { afterEach, describe, expect, it } from 'vitest'
import { compileModule } from '../evaluate.js'

const scope = globalThis as unknown as Record<string, unknown>
const evaluate = (code: string): unknown => (0, eval)(code)
const run = async (text: string): Promise<void> => { await compileModule(text, 'blob:here', evaluate)() }

afterEach(() => { delete scope['seen'] })

describe('a text with no word of a module', () => {
  it('runs in strict mode with no `this`, and its names are its own', async () => {
    await run('const level = 1\nvar other = 2\nglobalThis.seen = [this === undefined, level + other]')
    expect(scope['seen']).toEqual([true, 3])
    expect(scope['level']).toBeUndefined()
    expect(scope['other']).toBeUndefined()
    await expect(run('undeclared = 1')).rejects.toThrow(ReferenceError)
  })

  it('may end in a comment, and is compiled before any of it runs', async () => {
    await run('globalThis.seen = 1 // the last line')
    expect(scope['seen']).toBe(1)
    expect(() => compileModule('globalThis.seen = 2\nthis is no script', 'blob:here', evaluate)).toThrow(SyntaxError)
    expect(scope['seen']).toBe(1)
  })
})

describe('a text with one', () => {
  it('has its address in import.meta, may export and may wait', async () => {
    await run('export const level = await Promise.resolve(3)\nexport default class {}\nglobalThis.seen = [import.meta.url, level]')
    expect(scope['seen']).toEqual(['blob:here', 3])
  })

  it('is refused an import() as it runs, as a worklet is', async () => {
    await run('globalThis.seen = await import("./other.js").catch((error) => error.name)')
    expect(scope['seen']).toBe('TypeError')
  })

  it('that imports is refused before it runs, and says what to do', () => {
    expect(() => compileModule('import { level } from "./level.js"\nglobalThis.seen = level', 'blob:here', evaluate)).toThrow('it imports "./level.js", and a worklet module made from text can import nothing here: put it in a file of the site')
    expect(scope['seen']).toBeUndefined()
  })

  it('holds the word in a text of its own and is run as it is', async () => {
    await run('globalThis.seen = "no import here"')
    expect(scope['seen']).toBe('no import here')
  })
})
