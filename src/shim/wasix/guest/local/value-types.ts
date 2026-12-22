// wasm_value_type_t: the order the C library numbers the kinds of a value in.

import type { ScalarKind } from '../wasm-writer.js'

export const VALUE_TYPES: readonly ScalarKind[] = ['i32', 'i64', 'f32', 'f64', 'v128']
