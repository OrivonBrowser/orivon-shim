// The usages a new key may ask for. Node refuses one the algorithm does not have with a `SyntaxError`.

import { syntaxError } from './errors.js'

/** The usages, each once, or a `SyntaxError` naming the kind of key when one is not in `allowed`. */
export function checkUsages (usages: readonly KeyUsage[], allowed: readonly string[], message: string): KeyUsage[] {
  const unique = [...new Set(usages)]
  if (unique.some((usage) => !allowed.includes(usage))) throw syntaxError(message)
  return unique
}
