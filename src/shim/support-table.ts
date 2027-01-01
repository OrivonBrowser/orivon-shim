// The shape of support.json, the one table of what works: every Node module and every `electron` export, member by
// member. The docs table, a build's support report and the test that holds each row to the real module all read
// that file. It is served as `orivon-shim/support.json`. The Electron modules (`electron`, `electron.*`, `webview` and
// `@electron/remote/main`) are written from `src/shim-electron/support-rows.ts`, which may not import this folder and
// so declares its row on its own; tests/support-json.test.ts holds the two declarations compatible.

/**
 * How a row is filed. `different` does the whole job another way. `partial`, shown as Limited, loses something.
 * `security` is a row whose difference protects the person.
 */
export type SupportLevel = 'full' | 'partial' | 'different' | 'security' | 'unsupported'

/**
 * What would lift a limit. `can`: this package or the SDK, as they are. `core`: a new function of the browser Orivon. `browser`: nothing,
 * since neither the web engine nor Electron offers a way. `rule`: nothing, since Orivon refuses it to protect the person. `unknown`: not settled.
 */
export type SupportFix = 'can' | 'core' | 'browser' | 'rule' | 'unknown'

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
  /** `fs`, `fs/promises`; for Electron `electron.app`, `electron.session`, `electron` for the exports themselves, `@electron/remote/main`, and `webview` for the element. */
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
  /** One sentence saying what is missing: on a `partial` or `unsupported` row, and on a `security` row that loses something. */
  readonly limit?: string
  /** Stated with `limit`. */
  readonly fix?: SupportFix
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

/**
 * The table of WASIX, `wasi/support.json`, served as `orivon-shim/wasi/support.json`: every function a WASIX program
 * can import, the ones of WASI preview 1 it builds on included. `wasi/wasix-functions.json` lists them by the module
 * they are imported from, and `wasi/tests/support.test.ts` holds this table to that list and to the host.
 */
export interface WasixSupportTable {
  readonly schema: 1
  /** The import module of the WASIX version the rows are measured against. */
  readonly wasix: string
  readonly groups: readonly WasixSupportGroup[]
}

export interface WasixSupportGroup {
  /** The topic: `Files`, `Sockets`. */
  readonly name: string
  readonly about: string
  readonly rows: readonly WasixSupportRow[]
}

/**
 * `absent` on an `unsupported` row: the host has no such function, and a program that imports it does not start.
 * Otherwise the function is there, and answers the error the note names.
 */
export type WasixSupportRow = Pick<SupportTableRow, 'level' | 'members' | 'note' | 'report' | 'absent'> & {
  /** For a `partial` or `unsupported` row, and a `security` row that loses something: one sentence, what a program cannot do. */
  readonly limit?: string
  /** With `limit`: `can` it is not built yet, `browser` a page cannot do it, `rule` Orivon refuses it, `unknown`. */
  readonly fix?: 'can' | 'core' | 'browser' | 'rule' | 'unknown'
}
