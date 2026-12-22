// Reads the `import()` calls of some code whose address is known only when the call runs, and the marks written inside
// each. A bundler follows an `import()` it can read; given an address it cannot, Vite warns, webpack warns ("Critical
// dependency") and Turbopack stops the build. One comment per bundler leaves the call to the browser. The source test and
// the test of dist/ both hold the code to them.

import { transform } from 'esbuild'

/** The comment each bundler reads in an `import()` to leave it alone: Vite, webpack, Turbopack. */
export const IGNORE_MARKS = ['@vite-ignore', 'webpackIgnore: true', 'turbopackIgnore: true'] as const

export interface RunTimeImport {
  /** What the call is given, as written. */
  readonly address: string
  /** The marks of `IGNORE_MARKS` the call does not carry. */
  readonly missing: readonly string[]
}

/** The text of each block comment that opens `text`, and what follows the last one. */
function leadingComments (text: string): { comments: string[], rest: string } {
  const comments: string[] = []
  let rest = text.trimStart()
  while (rest.startsWith('/*')) {
    const end = rest.indexOf('*/')
    if (end === -1) break
    comments.push(rest.slice(2, end))
    rest = rest.slice(end + 2).trimStart()
  }
  return { comments, rest }
}

/** Is `rest`, which starts at the address of an `import()`, one string a bundler reads: quoted, or a template with nothing to fill in? */
function isLiteral (rest: string): boolean {
  if (rest.startsWith('\'') || rest.startsWith('"')) return true
  if (!rest.startsWith('`')) return false
  const end = rest.indexOf('`', 1)
  return end !== -1 && !rest.slice(1, end).includes('${')
}

/** What a call is given: the text up to the parenthesis that closes it, on one line. */
function argumentOf (rest: string): string {
  let depth = 1
  for (let at = 0; at < rest.length; at += 1) {
    if (rest[at] === '(') depth += 1
    else if (rest[at] === ')' && (depth -= 1) === 0) return rest.slice(0, at).replace(/\s+/g, ' ').trim()
  }
  return rest.replace(/\s+/g, ' ').trim()
}

/**
 * Every `import()` of `code` whose address is not a string literal, with the marks it lacks. `code` is plain
 * JavaScript, where the only comments left inside a call are the ones the call was written with; use `runTimeImportsOf`
 * for TypeScript.
 */
export function runTimeImports (code: string): RunTimeImport[] {
  const found: RunTimeImport[] = []
  for (const call of code.matchAll(/(?<![\w$])(?<!(?<!\.\.)\.)import\s*\(/g)) {
    const { comments, rest } = leadingComments(code.slice(call.index + call[0].length))
    // `import()` with nothing in it is prose, not a call.
    if (rest.startsWith(')') || isLiteral(rest)) continue
    const marks = comments.map((comment) => comment.trim())
    found.push({ address: argumentOf(rest), missing: IGNORE_MARKS.filter((mark) => !marks.includes(mark)) })
  }
  return found
}

/**
 * The same for TypeScript source: esbuild writes it out first, which drops every comment but those inside an `import()`,
 * so a call quoted in a comment is not read.
 */
export async function runTimeImportsOf (source: string): Promise<RunTimeImport[]> {
  const { code } = await transform(source, { loader: 'ts', target: 'esnext', format: 'esm', legalComments: 'none' })
  return runTimeImports(code)
}

export interface ModuleImport extends RunTimeImport {
  /** The package's own module the call is in, as the bundle names it (`src/shim-electron/page-hold.ts`). */
  readonly module: string
}

/**
 * The same for a bundle esbuild wrote, read module by module (each opens with a `// <path>` comment): only the TypeScript
 * modules of the package's own src/. A dependency's code is not the package's to mark, and a generated JSON module such
 * as the Worker runtime holds minified code in a string, which no bundler reads.
 */
export function ownRunTimeImports (bundle: string): ModuleImport[] {
  const headers = [...bundle.matchAll(/^[ \t]*\/\/ (\S+\.(?:[cm]?[jt]s|json))$/gm)]
  return headers.flatMap((header, at) => {
    const module = header[1]!
    if (!module.startsWith('src/') || !module.endsWith('.ts')) return []
    const end = headers[at + 1]?.index ?? bundle.length
    return runTimeImports(bundle.slice(header.index + header[0].length, end)).map((call) => ({ ...call, module }))
  })
}
