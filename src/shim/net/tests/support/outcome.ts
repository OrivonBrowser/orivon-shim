// What a call did, in a form two implementations can be compared in: its value, or the error it threw (name, code and
// message). A test runs the shim's class and Node's own `net` class with the same arguments and expects the same outcome.

export type Outcome = { readonly value: unknown } | { readonly threw: readonly [string | undefined, string | undefined, string | undefined] }

/** `read` turns a returned value into plain data (a SocketAddress into its JSON), so two classes' instances compare. */
export function outcome (call: () => unknown, read: (value: unknown) => unknown = (value) => value): Outcome {
  try {
    return { value: read(call()) }
  } catch (error) {
    const thrown = error as { name?: string, code?: string, message?: string }
    return { threw: [thrown.name, thrown.code, thrown.message] }
  }
}

/** A small deterministic generator (mulberry32), so a failing case of a generated comparison reruns the same. */
export function random (seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
