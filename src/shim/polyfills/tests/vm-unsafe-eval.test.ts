// `vm.runInThisContext`, `vm.Script` and `vm.compileFunction` run code the way an indirect `eval` does, in the page's own
// context, and a context runs it as a direct `eval` inside a scope, so each needs the site's content security policy to
// allow `'unsafe-eval'`. Under a policy that does not, the engine's own EvalError reaches the caller: the shim neither
// catches it nor falls back to anything else. Making a script or a context runs nothing, so it never raises it. A page
// under such a policy is stood in for by an `eval` and a `Function` that throw what the engine throws there.

import { afterEach, describe, expect, it, vi } from 'vitest'

/** What an engine throws for `eval(string)` under a policy without 'unsafe-eval' (Chromium's wording). */
function evalRefusedByPolicy (): EvalError {
  return new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: \"script-src 'self'\".")
}

/** The programs a page that allows `'unsafe-eval'` is asked to run, by their text: the page's `eval` answers each as the engine would, and no string is compiled here. */
const PROGRAMS: Record<string, () => unknown> = { '6 * 7': () => 6 * 7 }

/** An `eval` that runs the programs above, and refuses any other text. */
function evalOfNamedPrograms (code: string): unknown {
  const program = PROGRAMS[code]
  if (program === undefined) throw new Error(`no program is named ${JSON.stringify(code)}`)
  return program()
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** The module as it loads on a page whose `eval` is `evaluate`: it reads the page's `eval` once, as it loads. */
async function loadWithEval (evaluate: (code: string) => unknown): Promise<typeof import('../vm.js')> {
  vi.resetModules()
  vi.stubGlobal('eval', evaluate)
  return await import('../vm.js')
}

describe('vm on a page that allows \'unsafe-eval\'', () => {
  it('runs a string in the page\'s own context, through runInThisContext and through Script', async () => {
    const vm = await loadWithEval(evalOfNamedPrograms)
    expect(vm.runInThisContext('6 * 7')).toBe(42)
    expect(new vm.Script('6 * 7').runInThisContext()).toBe(42)
  })
})

describe('vm on a page whose policy lacks \'unsafe-eval\'', () => {
  it('lets the engine\'s EvalError out of runInThisContext, and out of Script#runInThisContext', async () => {
    const vm = await loadWithEval(() => { throw evalRefusedByPolicy() })
    expect(() => vm.runInThisContext('1 + 1')).toThrow(EvalError)
    expect(() => vm.runInThisContext('1 + 1')).toThrow(/unsafe-eval/)
    expect(() => new vm.Script('1 + 1').runInThisContext()).toThrow(EvalError)
    expect(() => vm.default.runInThisContext('1 + 1')).toThrow(/unsafe-eval/)
  })

  it('makes a Script without running anything, so the refusal comes at runInThisContext and not at new Script', async () => {
    const seen: string[] = []
    const vm = await loadWithEval((code) => { seen.push(code); throw evalRefusedByPolicy() })
    const script = new vm.Script('1 + 1')
    expect(seen).toEqual([])
    expect(() => script.runInThisContext()).toThrow(EvalError)
    expect(seen).toEqual(['1 + 1'])
  })
})

describe('vm contexts on a page whose policy lacks \'unsafe-eval\'', () => {
  /** The module as it loads on such a page: `eval` and `Function` both refuse, as the engine's do. */
  async function loadRefusing (): Promise<typeof import('../vm.js')> {
    vi.resetModules()
    vi.stubGlobal('eval', () => { throw evalRefusedByPolicy() })
    vi.stubGlobal('Function', function Function () { throw evalRefusedByPolicy() })
    return await import('../vm.js')
  }

  it('makes a context and a Script without raising it, and lets the engine\'s EvalError out of every call that runs code in one', async () => {
    const vm = await loadRefusing()
    const sandbox = vm.createContext({})
    const script = new vm.Script('1 + 1')
    expect(vm.isContext(sandbox)).toBe(true)
    expect(() => vm.runInContext('1 + 1', sandbox)).toThrow(EvalError)
    expect(() => vm.runInNewContext('1 + 1')).toThrow(/unsafe-eval/)
    expect(() => script.runInContext(sandbox)).toThrow(EvalError)
    expect(() => script.runInNewContext()).toThrow(EvalError)
    expect(() => vm.default.runInContext('1 + 1', sandbox)).toThrow(/unsafe-eval/)
  })

  it('runs code in a context where the page allows it, through the same entry points', async () => {
    vi.resetModules()
    const vm = await import('../vm.js')
    const sandbox = vm.createContext({ n: 41 })
    expect(vm.runInContext('n + 1', sandbox)).toBe(42)
    expect(new vm.Script('n + 2').runInContext(sandbox)).toBe(43)
    expect(vm.default.runInNewContext('n * 2', { n: 21 })).toBe(42)
  })
})

describe('Script', () => {
  it('holds runInThisContext, runInContext, runInNewContext and createCachedData, and a syntax error is raised by the constructor', async () => {
    const vm = await loadWithEval(() => 1)
    const script = new vm.Script('1')
    expect(script.runInThisContext()).toBe(1)
    expect(Buffer.from(script.createCachedData()).length).toBeGreaterThan(0)
    expect(typeof script.runInContext).toBe('function')
    expect(typeof script.runInNewContext).toBe('function')
    expect(() => new vm.Script('var ;')).toThrow(SyntaxError)
  })
})

describe('vm.compileFunction on a page whose policy lacks \'unsafe-eval\'', () => {
  /** The module as it loads on such a page: `eval` refuses, and so does `Function` where `functionRefuses` says. */
  async function loadRefusing (functionRefuses: boolean): Promise<typeof import('../vm.js')> {
    vi.resetModules()
    vi.stubGlobal('eval', () => { throw evalRefusedByPolicy() })
    if (functionRefuses) vi.stubGlobal('Function', function Function () { throw evalRefusedByPolicy() })
    return await import('../vm.js')
  }

  it('lets the engine\'s EvalError out, whether the engine refuses `Function` or only `eval`', async () => {
    for (const functionRefuses of [false, true]) {
      const vm = await loadRefusing(functionRefuses)
      expect(() => vm.compileFunction('return 1')).toThrow(EvalError)
      expect(() => vm.default.compileFunction('return 1', ['a'])).toThrow(/unsafe-eval/)
      expect(() => vm.compileFunction('return x', [], { contextExtensions: [{ x: 1 }] })).toThrow(EvalError)
      expect(() => vm.compileFunction('return k', [], { parsingContext: vm.createContext({ k: 1 }) })).toThrow(EvalError)
    }
  })

  it('checks its arguments first, so a wrong one is Node\'s TypeError and never the EvalError', async () => {
    const vm = await loadRefusing(true)
    expect(() => vm.compileFunction(1 as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => vm.compileFunction('', [], { filename: 1 as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('makes a function where the page allows it, through the same entry points', async () => {
    vi.resetModules()
    const vm = await import('../vm.js')
    expect(vm.compileFunction('return a * b', ['a', 'b'])(6, 7)).toBe(42)
    expect(vm.default.compileFunction('return n + m', [], { parsingContext: vm.createContext({ n: 40 }), contextExtensions: [{ m: 2 }] })()).toBe(42)
  })
})
