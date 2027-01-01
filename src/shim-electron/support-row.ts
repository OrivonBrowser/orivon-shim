// One support row: its shape, the level it is filed under, and the functions the rows are written with. The rows
// themselves are in `support-rows/<export>.ts`, joined by `support-rows.ts`.
//
// This file imports nothing: the script that writes `support.json` loads the rows as they are, with no bundler.

/** What calling the member does. */
export type SupportBehaviour =
  /** As in Electron. */
  | 'works'
  /** As in Electron for part of its options or arguments; `note` says which part. */
  | 'partial'
  /** Does its job another way, or answers something else; `note` says what. */
  | 'different'
  /** Does nothing and answers `returns`, or reads `returns` where the member is a property; a listener or handler it is given is never called. */
  | 'inert'
  /** Answers a promise that rejects, naming the member. */
  | 'rejects'
  /** Throws, naming the member. */
  | 'throws'

/** How the docs table and the build's report file a row. `security` is a row whose difference protects the person. */
export type SupportLevel = 'full' | 'partial' | 'different' | 'security' | 'unsupported'

/** Why a limit is there: buildable here, needs something new in Orivon, neither the web nor Electron offers a way, refused on purpose, or not looked into. */
export type SupportFix = 'can' | 'core' | 'browser' | 'rule' | 'unknown'

/** A value `support.json` can hold. */
export type SupportValue = null | boolean | number | string | readonly SupportValue[] | { readonly [key: string]: SupportValue }

export interface SupportRow {
  /**
   * The member as code reaches it from the module: `app.getPath`, `session.setProxy`, `BrowserWindow`. The first
   * segment names the export, and so the `electron.<export>` module of `support.json`; the rest is the member
   * there. A name with one segment is the export itself, a member of the module `electron`; where the export is an
   * object and the row says `throws`, the row speaks of every function of it.
   */
  readonly api: string
  /** `static`: read off the export (`app.getPath`, `BrowserWindow.getAllWindows`). `instance`: read off an object of that class (`BrowserWindow.show`). */
  readonly kind: 'static' | 'instance'
  readonly behaviour: SupportBehaviour
  /** Stated only where it is not the one `behaviour` gives (`LEVEL_OF_BEHAVIOUR`). */
  readonly level?: SupportLevel
  /** What an `inert` member answers, a fresh copy at each call. Left out, it answers `undefined`. */
  readonly returns?: SupportValue
  /** For an emitter: the events that do fire. A listener for any other is kept and never called. */
  readonly events?: readonly string[]
  /** The sentence of the docs table, in markdown. */
  readonly note: string
  /** The short line a build prints beside a use of the member. `{0}` stands for the call's first literal argument. */
  readonly report: string
  /** What a developer loses, in one sentence. Every `partial` and `unsupported` row has it, and a `security` row that loses something. */
  readonly limit?: string
  /** Stated with `limit`. */
  readonly fix?: SupportFix
  /** Where Electron offers the member. */
  readonly side: 'main' | 'renderer' | 'both'
  /** The manifest permission a use of the member implies. */
  readonly permission?: string
}

export const LEVEL_OF_BEHAVIOUR: Readonly<Record<SupportBehaviour, SupportLevel>> = {
  works: 'full',
  partial: 'partial',
  different: 'different',
  inert: 'partial',
  rejects: 'unsupported',
  throws: 'unsupported'
}

/** The level a row is filed under. */
export function levelOf (row: Pick<SupportRow, 'behaviour' | 'level'>): SupportLevel {
  return row.level ?? LEVEL_OF_BEHAVIOUR[row.behaviour]
}

type More = Pick<SupportRow, 'level' | 'returns' | 'events' | 'permission' | 'limit' | 'fix'>

/** The rows of one export: `names` are its members, separated by spaces, that share a behaviour, a note and a report line. */
function rowsOf (owner: string, kind: SupportRow['kind'], side: SupportRow['side']) {
  return (behaviour: SupportBehaviour, names: string, note: string, report: string, more: More = {}): SupportRow[] =>
    names.split(' ').map((name) => ({ api: owner === '' ? name : `${owner}.${name}`, kind, behaviour, ...more, note, report, side }))
}
/** Rows of members read off the export `owner`; `''` is the exports themselves. */
export const of = (owner: string, side: SupportRow['side'] = 'main') => rowsOf(owner, 'static', side)
/** Rows of members read off each object of the class or kind `owner`: a window, a `webContents`, a session. */
export const each = (owner: string, side: SupportRow['side'] = 'main') => rowsOf(owner, 'instance', side)

/**
 * A member Electron has, or that does something, on Windows or macOS alone. An app here reads `linux` on every computer, where
 * Electron's answer is the one given; the person on Windows or a Mac still goes without what the app would have had there.
 */
export const ELSEWHERE = {
  level: 'partial',
  limit: 'It works on Windows or macOS only, and an app here is told that it runs on Linux on every computer: nothing happens.',
  fix: 'core'
} as const satisfies More

/** The members every emitter has to add and remove a listener. */
export const LISTEN = 'on once addListener removeListener off removeAllListeners'
