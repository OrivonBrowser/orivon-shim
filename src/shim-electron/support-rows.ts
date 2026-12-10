// What each member of `electron` does in an Orivon tab, as data: one row per member that is not simply the real
// thing. The rows are the one source for what must agree: the stand-ins that do nothing, the `electron.*` modules
// of the package's `support.json`, and through that file the docs table and a build's support report.

/** What calling the member does. */
export type SupportBehaviour =
  /** As in Electron. */
  | 'works'
  /** As in Electron for part of its options or arguments; `note` says which part. */
  | 'partial'
  /** Does its job another way, or answers something else; `note` says what. */
  | 'different'
  /** Does nothing and answers `returns`; a listener it is given is kept and never called, but for `events`. */
  | 'inert'
  /** Answers a promise that rejects, naming the member. */
  | 'rejects'
  /** Throws, naming the member. */
  | 'throws'

/** How the docs table and the build's report file a row. `security` is a row whose difference protects the person. */
export type SupportLevel = 'full' | 'partial' | 'different' | 'security' | 'unsupported'

/** A value `support.json` can hold. */
export type SupportValue = null | boolean | number | string | readonly SupportValue[] | { readonly [key: string]: SupportValue }

export interface SupportRow {
  /**
   * The member as code reaches it from the module: `app.getPath`, `session.setProxy`, `BrowserWindow`. The first
   * segment names the export, and so the `electron.<export>` module of `support.json`; the rest is the member
   * there. A name with one segment is the export itself, a member of the module `electron`.
   */
  readonly api: string
  /** `static`: read off the export (`app.getPath`, `BrowserWindow.getAllWindows`). `instance`: read off an object of that class (`BrowserWindow.show`). */
  readonly kind: 'static' | 'instance'
  readonly behaviour: SupportBehaviour
  /** Stated only where it is not the one `behaviour` gives (`LEVEL_OF_BEHAVIOUR`). */
  readonly level?: SupportLevel
  /** What an `inert` member answers. Left out, it answers `undefined`. */
  readonly returns?: SupportValue
  /** For an emitter: the events that do fire. A listener for any other is kept and never called. */
  readonly events?: readonly string[]
  /** The sentence of the docs table, in markdown. */
  readonly note: string
  /** The short line a build prints beside a use of the member. `{0}` stands for the call's first literal argument. */
  readonly report: string
  /** Where Electron offers the member. */
  readonly side: 'main' | 'renderer' | 'both'
  /** The manifest permission a use of the member implies. */
  readonly permission?: string
}

export const LEVEL_OF_BEHAVIOUR: Readonly<Record<SupportBehaviour, SupportLevel>> = {
  works: 'full',
  partial: 'partial',
  different: 'different',
  inert: 'different',
  rejects: 'unsupported',
  throws: 'unsupported'
}

/** The level a row is filed under. */
export function levelOf (row: Pick<SupportRow, 'behaviour' | 'level'>): SupportLevel {
  return row.level ?? LEVEL_OF_BEHAVIOUR[row.behaviour]
}

export const SUPPORT_ROWS: readonly SupportRow[] = []
