// Which functions of another type a call through a pointer may meet, the likeliest first, and which of those are said:
// call-casts.ts writes a branch for each, so a module of thousands of types keeps only the nearest.

import type { Known } from './casts-stubs.js'
import { integer, unlike } from './casts-stubs.js'
import type { FunctionType } from './module-info.js'

/** The most types one call may mean. A module of 1,000 types would else hold a million branches. */
const MOST_CANDIDATES = 24
/**
 * And the most that need a number converted, counted apart: in a module of many types the others fill the list, and such a
 * callee (GTK connects a handler of (window, event, double, double) where (window, event, controller) is called) would trap.
 */
const MOST_CONVERTED = 24
/**
 * And for those that take fewer arguments, counted apart too: a large module has dozens of types one argument longer than a
 * call, and a `do_nothing (void)` given as a virtual function of two arguments would not be among what is tried.
 */
const MOST_SHORTER = 24
/** Types of another kind of number somewhere, kept besides those: the likely ones must not push them all out. */
const MOST_MISMATCHED = 8
/** How many leading parameters of the same kind make such a type a likely callback: an instance and its argument. */
const SHARED_PREFIX = 2

const prefix = (has: FunctionType, wants: FunctionType): number => {
  let at = 0
  while (at < has.parameters.length && has.parameters[at] === wants.parameters[at]) at++
  return at
}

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
  // A callee that takes fewer arguments, the call's first ones, is everyday C: a swapped signal handler that takes its
  // object alone, void (void) or an int do_nothing as a class's method. There are only a few such types, so they rank right
  // after the callees of the call's own parameters, or the many longer types of a large module crowd them out.
  if (has.parameters.length < wants.parameters.length && has.parameters.every((kind, at) => wants.parameters[at] === kind) &&
      (wants.results[0] === undefined || has.results[0] === wants.results[0])) return 2
  // A function of no parameters is C's usual stand-in (do_nothing as a class's method, whatever it returns), met at calls of
  // any length: it ranks right after the callees of the call's own parameters, or the many longer types of a large module
  // crowd it out. One left out is still called, made by the host at the first call (casts-late.ts).
  if (has.parameters.length === 0 && !mismatched(has, wants)) return has.results.length === 0 ? 2 : 3
  return (mismatched(has, wants) ? 1 << 24 : 0) + changed * (1 << 14) +
    Math.abs(has.parameters.length - wants.parameters.length) * 4 + (has.results[0] === wants.results[0] ? 0 : 1)
}

/** What of `known` can stand where `wanted` is called; a v128 is never converted. */
export function candidates (known: readonly Choice[], wanted: Choice): Choice[] {
  const plain: Ranked[] = []
  const shorter: Ranked[] = []
  const converted: Ranked[] = []
  const anyVector = vectors(wanted.type)
  for (const other of known) {
    if (other.number === wanted.number || ((anyVector || vectors(other.type)) && mismatched(other.type, wanted.type))) continue
    if (mismatched(other.type, wanted.type)) rank(converted, { score: score(other.type, wanted.type), other }, MOST_CONVERTED)
    else if (other.type.parameters.length < wanted.type.parameters.length) rank(shorter, { score: score(other.type, wanted.type), other }, MOST_SHORTER)
    else rank(plain, { score: score(other.type, wanted.type), other }, MOST_CANDIDATES)
  }
  // The likeliest first, whichever list it came from.
  const chosen = [...[...plain, ...shorter].sort((a, b) => a.score - b.score), ...converted].map((entry) => entry.other)
  // A callback whose first parameters are the call's is the likeliest of those that need a number converted, however many
  // others score better.
  const likely = known
    .filter((other) => !anyVector && !vectors(other.type) && !chosen.includes(other) && other.number !== wanted.number && mismatched(other.type, wanted.type) && prefix(other.type, wanted.type) >= SHARED_PREFIX)
    .sort((a, b) => score(a.type, wanted.type) - score(b.type, wanted.type))
  return [...chosen, ...likely.slice(0, MOST_MISMATCHED)]
}

interface Ranked { readonly score: number, readonly other: Choice }

/** `entry` in its place among the `most` likeliest. */
function rank (kept: Ranked[], entry: Ranked, most: number): void {
  let at = kept.length
  if (at === most && entry.score >= (kept[at - 1] as Ranked).score) return
  while (at > 0 && (kept[at - 1] as Ranked).score > entry.score) at--
  kept.splice(at, 0, entry)
  if (kept.length > most) kept.pop()
}

/**
 * A call that takes an integer for a floating-point number, or the other way round. One that only gives more arguments or fewer behaves as it does on Linux: they stay
 * where the function does not look. A variadic function reached so is the exception, and its type does not say it is one.
 */
export const worthSaying = (has: FunctionType, wants: FunctionType): boolean =>
  has.parameters.some((kind, at) => wants.parameters[at] !== undefined && integer(kind) !== integer(wants.parameters[at])) ||
  (has.results[0] !== undefined && wants.results[0] !== undefined && integer(has.results[0]) !== integer(wants.results[0]))

const spelled = (type: FunctionType): string => `(${type.parameters.join(', ')}) -> ${type.results[0] ?? 'void'}`

export const castLine = (has: FunctionType, wants: FunctionType): string =>
  `a function of type ${spelled(has)} was called as ${spelled(wants)}: an integer is read as a floating-point number, or the other way round, as Linux would misread it`
