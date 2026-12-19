// Helpers for the tests that run one scenario on Node's own `fs` and on the shim's, over a real directory each, and hold the
// two outcomes equal: what a call returns, or the name, code and message of what it throws.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What a call came to: its value, or the error as an app reads it. */
export type Outcome = { readonly value: unknown } | { readonly error: { readonly name: unknown, readonly code: unknown, readonly message: unknown } }

export function errorShape (error: unknown): { readonly name: unknown, readonly code: unknown, readonly message: unknown } {
  const { name, code, message } = error as { name?: unknown, code?: unknown, message?: unknown }
  return { name, code, message }
}

/** The outcome of a synchronous call. */
export function outcomeOf (run: () => unknown): Outcome {
  try {
    return { value: run() }
  } catch (error) {
    return { error: errorShape(error) }
  }
}

/** The outcome of a promise-returning call. */
export async function outcomeOfAsync (run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await run() }
  } catch (error) {
    return { error: errorShape(error) }
  }
}

/** The outcome of a callback call: `(error, ...values)` becomes the error, or the list of values; a throw before the callback is an error too. */
export async function outcomeOfCallback (run: (done: (error: unknown, ...values: unknown[]) => void) => void): Promise<Outcome> {
  return await new Promise((resolve) => {
    try {
      run((error, ...values) => { resolve(error === null || error === undefined ? { value: values } : { error: errorShape(error) }) })
    } catch (error) {
      resolve({ error: errorShape(error) })
    }
  })
}

/** The bytes a view covers, as hex: what a test compares of a buffer. */
export function hexOf (view: ArrayBufferView): string {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('hex')
}

/** A fresh directory on the real disk for Node's side of a comparison, and its removal. */
export function nodeScratch (): { readonly dir: string, readonly cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-shim-beside-node-'))
  return { dir, cleanup: () => { rmSync(dir, { recursive: true, force: true }) } }
}
