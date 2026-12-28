// The arena: one shared memory for a family of programs, seen by each at the same addresses. A rewritten module
// imports it as its second memory, and an ordinary memory then stops where the arena begins.

/** The first address of the arena. A program's own memory never reaches it. */
export const ARENA = 0xc000_0000
export const PAGE = 65_536
/** The most the arena holds: from `ARENA` to the end of the address space. */
export const ARENA_PAGES = (2 ** 32 - ARENA) / PAGE
/** The most pages of a program's own memory when it has the arena. */
export const OWN_PAGES = ARENA / PAGE
export const ARENA_IMPORT = { module: 'env', name: '__orivon_arena' } as const
/** What a program that shares memory exports, so that it is rewritten before it starts. */
export const ARENA_MARKER = '__orivon_shared'
/** What a program built with fork exports instead: it takes the arena when it first shares, by unwinding its stack. */
export const ARENA_LATER = '__orivon_shared_later'
/** A function a program defines and exports itself when it shares by shared mappings alone and has no fork. */
export const ARENA_ALWAYS = '__orivon_shared_always'
