// Which functions of another type a call through a pointer may meet, the likeliest first, and which of those are said:
// call-casts.ts writes a branch for each, so a module of thousands of types keeps only the nearest.

import type { Known } from './casts-stubs.js'
import { unlike } from './casts-stubs.js'
import type { FunctionType } from './module-info.js'

/** The most types one call may mean. A module of 1,000 types would else hold a million branches. */
const MOST_CANDIDATES = 24

/** A type and its number among those the stubs know. */
export interface Choice extends Known {
  readonly number: number
}

/** Whether a value of one of the two is a value of the other after a conversion. */
export const mismatched = (has: FunctionType, wants: FunctionType): boolean =>
  has.parameters.some((kind, at) => wants.parameters[at] !== undefined && unlike(wants.parameters[at], kind)) ||
  (has.results[0] !== undefined && wants.results[0] !== undefined && unlike(has.results[0], wants.results[0]))

const vectors = (type: FunctionType): boolean => type.parameters.includes('v128') || type.results.includes('v128')

/** Lower is likelier: numbers of one kind, then as few arguments changed, added or dropped as can be. */
function score (has: FunctionType, wants: FunctionType): number {
  let changed = 0
  const shared = Math.min(has.parameters.length, wants.parameters.length)
  for (let at = 0; at < shared; at++) if (has.parameters[at] !== wants.parameters[at]) changed++
  return (mismatched(has, wants) ? 1 << 24 : 0) + changed * (1 << 14) +
    Math.abs(has.parameters.length - wants.parameters.length) * 4 + (has.results[0] === wants.results[0] ? 0 : 1)
}

/** What of `known` can stand where `wanted` is called; a v128 is never converted. */
export function candidates (known: readonly Choice[], wanted: Choice): Choice[] {
  const kept: Array<{ readonly score: number, readonly other: Choice }> = []
  const anyVector = vectors(wanted.type)
  for (const other of known) {
    if (other.number === wanted.number || ((anyVector || vectors(other.type)) && mismatched(other.type, wanted.type))) continue
    const value = score(other.type, wanted.type)
    let at = kept.length
    if (at === MOST_CANDIDATES && value >= (kept[at - 1] as { score: number }).score) continue
    while (at > 0 && (kept[at - 1] as { score: number }).score > value) at--
    kept.splice(at, 0, { score: value, other })
    if (kept.length > MOST_CANDIDATES) kept.pop()
  }
  return kept.map((entry) => entry.other)
}

/** A call that gives other numbers, or another count of them, than the function takes: what a variadic one is too. */
export const worthSaying = (has: FunctionType, wants: FunctionType): boolean =>
  mismatched(has, wants) || has.parameters.length !== wants.parameters.length

const spelled = (type: FunctionType): string => `(${type.parameters.join(', ')}) -> ${type.results[0] ?? 'void'}`

export function castLine (has: FunctionType, wants: FunctionType): string {
  const what = mismatched(has, wants)
    ? 'the numbers are converted, where Linux would pass what another register holds'
    : 'the arguments are matched by position, where Linux would pass a variadic function its list'
  return `a function of type ${spelled(has)} was called as ${spelled(wants)}: ${what}`
}
