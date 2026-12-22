// The way out of a program that no handler of its own can stop: calling a function that is one `unreachable`
// instruction. A program's `catch_all` catches a JavaScript exception thrown through it, and never a trap.

/** `(module (func (export "t") unreachable))`. */
const BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00, 0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x74, 0x00, 0x00, 0x0a, 0x05, 0x01, 0x03, 0x00, 0x00, 0x0b
])

export function trapFunction (wasm: typeof WebAssembly): () => never {
  return new wasm.Instance(new wasm.Module(BYTES)).exports.t as () => never
}

/** A trap as a value: a call failed with it unwinds past the program's `catch_all`. */
export function trapValue (wasm: typeof WebAssembly): unknown {
  try { trapFunction(wasm)() } catch (error) { return error }
}
