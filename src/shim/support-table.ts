// The shape of support.json, the one table of what works: every Node module and every `electron` export, member by
// member. The docs table, a build's support report and the test that holds each row to the real module all read
// that file. It is served as `@orivon/shim/support.json`. The Electron modules (`electron`, `electron.*` and
// `@electron/remote/main`) are written from `src/shim-electron/support-rows.ts`, which may not import this folder and
// so declares its row on its own; tests/support-json.test.ts holds the two declarations compatible.

/** How a row is filed. `security` is a row whose difference protects the person. */
export type SupportLevel = 'full' | 'partial' | 'different' | 'security' | 'unsupported'

/** A value the file can hold. */
export type SupportValue = null | boolean | number | string | readonly SupportValue[] | { readonly [key: string]: SupportValue }

export interface SupportTable {
  readonly schema: 1
  /** The Node version the `node` rows are measured against. */
  readonly node: string
  /** The Electron major the `electron` rows are measured against. */
  readonly electron: string
  readonly modules: readonly SupportModule[]
  /**
   * What the package has nothing for. `node`: the modules, and importing one fails the build by name. `electron`: the
   * exports no row names; each can be imported, and throws by name when it is used.
   */
  readonly missing: { readonly node: readonly string[], readonly electron: readonly string[] }
}

export interface SupportModule {
  readonly runtime: 'node' | 'electron'
  /** `fs`, `fs/promises`; for Electron `electron.app`, `electron.session`, `electron` for the exports themselves, and `@electron/remote/main`. */
  readonly name: string
  /** One line on what the module is here. */
  readonly about: string
  readonly rows: readonly SupportTableRow[]
}

export interface SupportTableRow {
  readonly level: SupportLevel
  /** The members the row speaks for. A use is reported as `<module name>.<member>`. */
  readonly members: readonly string[]
  /** The sentence of the docs table, in markdown. */
  readonly note: string
  /** The short line a build prints beside a use. `{0}` stands for the call's first literal argument. */
  readonly report: string
  /** For an `unsupported` row: the member reads `undefined`, where otherwise it is a function that throws by name. */
  readonly absent: boolean
  // The rest are stated by `electron` rows only.
  /** What calling the member does. */
  readonly behaviour?: 'works' | 'partial' | 'different' | 'inert' | 'rejects' | 'throws'
  /** Read off the export, or off an object of that class. */
  readonly kind?: 'static' | 'instance'
  /** What an `inert` member answers. */
  readonly returns?: SupportValue
  /** For an emitter: the events that do fire. A listener for any other is kept and never called. */
  readonly events?: readonly string[]
  /** Where Electron offers the member. */
  readonly side?: 'main' | 'renderer' | 'both'
  /** The manifest permission a use implies. */
  readonly permission?: string
}
