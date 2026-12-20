// What the tests of Node's two `path` flavours share: what a call throws, a reproducible generator of inputs, the
// values that are no path, and the comparison of the shim with Node's own flavour on this machine.

export type Flavour = Record<string, (...args: unknown[]) => unknown>

/** What a call throws, as the pieces an app tells apart. */
export function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try { call() } catch (error) {
    const { name, code, message } = error as { name: string, code: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

/** A small deterministic generator, so a failing path can be run again. */
export function generator (seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

/** A path made of up to six of `pieces`. */
export function generatedPath (pieces: readonly string[], next: () => number): string {
  const count = Math.floor(next() * 7)
  let out = ''
  for (let at = 0; at < count; at++) out += pieces[Math.floor(next() * pieces.length)] ?? ''
  return out
}

/** Every kind of value that is no string, and the strings whose quoting Node's error message decides. */
export const NO_PATHS: readonly unknown[] = [
  true, false, 7, null, {}, undefined, [], Number.NaN, 10n, -0, Symbol('s'), () => {}, new (class Foo {})(),
  'a long string abcdefghijklmnopqrstuvwxyz', 'it\'s a long string with quotes in it', 'it\'s "x"', "a'\\b", 'a\'\nb',
  'abcdefghijklmnopqrstuvwxy\'ABC', 'twenty-eight characters long!!', 'twenty-nine characters long!!!!'
]

/** The first inputs on which `shim` and `node` answer differently to `fn`, as the JSON they make. */
export function disagreements (shim: Flavour, node: Flavour, inputs: ReadonlyArray<readonly unknown[]>, fn: string): unknown[] {
  const out: unknown[] = []
  for (const input of inputs) {
    const shimAnswer = JSON.stringify(shim[fn]?.(...input))
    const nodeAnswer = JSON.stringify(node[fn]?.(...input))
    if (shimAnswer !== nodeAnswer) out.push({ input, shim: shimAnswer, node: nodeAnswer })
    if (out.length === 5) break
  }
  return out
}
