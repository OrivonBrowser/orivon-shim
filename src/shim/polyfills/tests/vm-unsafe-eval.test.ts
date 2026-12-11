// `vm.runInThisContext` and `vm.Script` run code the way an indirect `eval` does, in the page's own context, so they
// need the site's content security policy to allow `'unsafe-eval'`. Under a policy that does not, the engine's own
// EvalError reaches the caller: the shim neither catches it nor falls back to anything else. `Script` holds only
// `runInThisContext`; a context of its own is refused by name. A page under such a policy is stood in for by an `eval`
// that throws what the engine throws there.

import { afterEach, describe, expect, it, vi } from 'vitest'

/** What an engine throws for `eval(string)` under a policy without 'unsafe-eval' (Chromium's wording). */
function evalRefusedByPolicy (): EvalError {
  return new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: \"script-src 'self'\".")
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
    const vm = await loadWithEval((code: string) => new Function(`return (${code})`)())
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

describe('Script', () => {
  it('holds only runInThisContext: the others refuse by name, whatever the policy', async () => {
    const vm = await loadWithEval(() => 1)
    const script = new vm.Script('1')
    expect(() => script.runInContext()).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'vm.Script.runInContext' }))
    expect(() => script.runInNewContext()).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'vm.Script.runInNewContext' }))
    expect(() => script.createCachedData()).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'vm.Script.createCachedData' }))
  })
})
