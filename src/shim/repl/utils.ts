// What the REPL shares between its server and its completion, as Node 24.11.1's `lib/internal/repl/utils.js` and the
// completion half of `lib/repl.js` write it: the two evaluation modes, the check that tells an unfinished input from a
// wrong one (`isRecoverableError`, an acorn parser that notes where the input ended), `isValidSyntax`, the reverse search
// of a terminal, and the tab completion of commands, `require` and `import` paths, file names and expressions.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// What differs, and why:
//  - The inspector is not there. The preview of what an input would evaluate to and the names of the global lexical
//    scope come from it, and Node leaves both out where it is missing: `setupPreview` here is that case, and the global
//    lexical names are an empty list. Completion of a property reads the object itself, as Node does, and takes no
//    proxy for what it is (`util.types.isProxy` cannot tell one in a page), so a getter behind a proxy can still run.
//  - `.load` and `.save`, the history file and the file names completed are read through the app's own `fs`.

import * as acorn from 'acorn'
import { Parser as AcornParser, parse as acornParse, tokTypes as tt } from 'acorn'
import * as acornWalk from 'acorn-walk'
import { isProxy } from 'util/types'
import { extname, basename, dirname, resolve as resolvePath } from 'path/posix'
import { readdirSync } from 'fs'
import { clearScreenDown, cursorTo, moveCursor } from '../polyfills/readline-callbacks.js'
import { kSetLine } from '../polyfills/readline-interface.js'
import { commonPrefix, kSubstringSearch } from '../polyfills/readline-utils.js'
import { listedKeys } from '../polyfills/listed-keys.js'

// The two tests of an identifier's code points are in the package but not in its types.
const { isIdentifierChar, isIdentifierStart } = acorn as unknown as { isIdentifierChar: (code: number) => boolean, isIdentifierStart: (code: number) => boolean }

// Node writes the dynamic parts of a few of these as `any` too: a REPL is an object that grows members as it is built.
type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

export const REPL_MODE_SLOPPY = Symbol('repl-sloppy')
export const REPL_MODE_STRICT = Symbol('repl-strict')
export const kStandaloneREPL = Symbol('kStandaloneREPL')
export const kBufferedCommandSymbol = Symbol('bufferedCommand')
export const kContextId = Symbol('contextId')
export const kLoadingSymbol = Symbol('loading')

/** The builtin names the REPL completes `require('` and `import('` with, and the ones `repl.builtinModules` reads and sets. */
export const libs: { builtin: string[], scheme: string[] } = { builtin: [], scheme: [] }

/** The names a fresh context has of its own. Empty where the page cannot make a context. */
export const globalBuiltins = new Set<string>()

/**
 * What a custom `eval` hands its callback to say the input is unfinished and more is wanted: a `SyntaxError` that holds the
 * error it stands for. It is a function, as Node's is, and no `Error`: it has no stack of its own.
 */
function Recoverable (this: { err: unknown }, err: unknown): void {
  this.err = err
}
// The names Node's functions have: a bundler renames a binding that collides with another module's and a minifier renames
// every one, but neither touches the value of a property.
Object.defineProperty(Recoverable, 'name', { value: 'Recoverable', configurable: true })
Object.setPrototypeOf(Recoverable.prototype, SyntaxError.prototype)
Object.setPrototypeOf(Recoverable, SyntaxError)
const RecoverableClass = Recoverable as unknown as new (err: unknown) => SyntaxError & { err: unknown }
export { RecoverableClass as Recoverable }

let nextREPLResourceNumber = 1
/** The file name each evaluation is given: `REPL1`, `REPL2` and so on. */
export function getREPLResourceName (): string {
  return `REPL${nextREPLResourceNumber++}`
}

// If the error is that we've unexpectedly ended the input, then let the user try to recover by adding more input.
// Note: `e` (the original exception) is not used by the current implementation, but may be needed in the future.
export function isRecoverableError (e: unknown, code: string): boolean {
  // For similar reasons as `defaultEval`, wrap expressions starting with a curly brace with parenthesis. Note: only the open
  // parenthesis is added here as the point is to test for potentially valid but incomplete expressions.
  if (/^\s*\{/.exec(code) !== null && isRecoverableError(e, `(${code}`)) return true

  let recoverable = false

  // Determine if the point of any error raised is at the end of the input. There are two cases to consider:
  //
  //   1.  Any error raised after we have encountered the 'eof' token. This prevents us from declaring partial tokens (like
  //       '2e') as recoverable.
  //
  //   2.  Three cases where tokens can legally span lines. This is template, comment, and strings with a backslash at the
  //       end of the line, indicating a continuation. Note that we need to look for the specific errors of 'unterminated'
  //       kind (not, for example, a syntax error in a ${} expression in a template), and the only way to do that currently
  //       is to look at the message. Should Acorn change these messages in the future, this will lead to a test failure,
  //       indicating that this code needs to be updated.
  const RecoverableParser = (AcornParser as Any).extend((Parser: Any) => {
    return class extends Parser {
      nextToken (): void {
        super.nextToken()
        if (this.type === tt.eof) recoverable = true
      }

      raise (pos: number, message: string): void {
        switch (message) {
          case 'Unterminated template':
          case 'Unterminated comment':
            recoverable = true
            break

          case 'Unterminated string constant': {
            const token = String(this.input).slice(this.lastTokStart, this.pos)
            // See https://www.ecma-international.org/ecma-262/#sec-line-terminators
            if (/\\(?:\r\n?|\n|\u2028|\u2029)$/.exec(token) !== null) recoverable = true
          }
        }
        super.raise(pos, message)
      }
    }
  })

  // Try to parse the code with acorn. If the parse fails, ignore the acorn error and return the recoverable status.
  try {
    RecoverableParser.parse(code, { ecmaVersion: 'latest' })

    // Odd case: the underlying JS engine rejected this input but Acorn detected no issue. Presume that additional text won't
    // address this issue.
    return false
  } catch {
    return recoverable
  }
}

/** The preview of what an input evaluates to needs the inspector, which a page has not: Node's own answer without one. */
export function setupPreview (_repl: Any, _contextSymbol: symbol, _bufferSymbol: symbol, _active: boolean): { showPreview: (showCompletion?: boolean) => void, clearPreview: (key?: Any) => void } {
  return { showPreview () {}, clearPreview () {} }
}

export function setupReverseSearch (repl: Any): { reverseSearch: (string: string, key: Any) => boolean } {
  // Simple terminals can't use reverse search.
  if (process.env.TERM === 'dumb') {
    return { reverseSearch () { return false } }
  }

  const alreadyMatched = new Set<string>()
  const labels: Record<string, string> = {
    r: 'bck-i-search: ',
    s: 'fwd-i-search: '
  }
  let isInReverseSearch = false
  let historyIndex = -1
  let input = ''
  let cursor = -1
  let dir = 'r'
  let lastMatch = -1
  let lastCursor = -1
  let promptPos: Any

  function checkAndSetDirectionKey (keyName: string): boolean {
    if (!labels[keyName]) {
      return false
    }
    if (dir !== keyName) {
      // Reset the already matched set in case the direction is changed. That way it's possible to find those entries again.
      alreadyMatched.clear()
      dir = keyName
    }
    return true
  }

  function goToNextHistoryIndex (): void {
    // Ignore this entry for further searches and continue to the next history entry.
    alreadyMatched.add(repl.history[historyIndex])
    historyIndex += dir === 'r' ? 1 : -1
    cursor = -1
  }

  function search (): void {
    // Just print an empty line in case the user removed the search parameter.
    if (input === '') {
      print(repl.line, `${labels[dir]}_`)
      return
    }
    // Fix the bounds in case the direction has changed in the meanwhile.
    if (dir === 'r') {
      if (historyIndex < 0) {
        historyIndex = 0
      }
    } else if (historyIndex >= repl.history.length) {
      historyIndex = repl.history.length - 1
    }
    // Check the history entries until a match is found.
    while (historyIndex >= 0 && historyIndex < repl.history.length) {
      let entry = repl.history[historyIndex]
      // Visualize all potential matches only once.
      if (alreadyMatched.has(entry)) {
        historyIndex += dir === 'r' ? 1 : -1
        continue
      }
      // Match the next entry either from the start or from the end, depending on the current direction.
      if (dir === 'r') {
        // Update the cursor in case it's necessary.
        if (cursor === -1) {
          cursor = entry.length
        }
        cursor = entry.lastIndexOf(input, cursor - 1)
      } else {
        cursor = entry.indexOf(input, cursor + 1)
      }
      // Match not found.
      if (cursor === -1) {
        goToNextHistoryIndex()
      // Match found.
      } else {
        if (repl.useColors) {
          const start = entry.slice(0, cursor)
          const end = entry.slice(cursor + input.length)
          entry = `${start}\x1B[4m${input}\x1B[24m${end}`
        }
        print(entry, `${labels[dir]}${input}_`, cursor)
        lastMatch = historyIndex
        lastCursor = cursor
        // Explicitly go to the next history item in case no further matches are possible with the current entry.
        if ((dir === 'r' && cursor === 0) || (dir === 's' && entry.length === cursor + input.length)) {
          goToNextHistoryIndex()
        }
        return
      }
    }
    print(repl.line, `failed-${labels[dir]}${input}_`)
  }

  function print (outputLine: string, inputLine: string, cursor: number = repl.cursor): void {
    let rows = 0
    if (lastMatch !== -1) {
      const line = repl.history[lastMatch].slice(0, lastCursor)
      rows = repl._getDisplayPos(`${repl.getPrompt()}${line}`).rows
      cursorTo(repl.output, promptPos.cols)
    } else if (isInReverseSearch && repl.line !== '') {
      rows = repl.getCursorPos().rows
      cursorTo(repl.output, promptPos.cols)
    }
    if (rows !== 0) moveCursor(repl.output, 0, -rows)

    if (isInReverseSearch) {
      clearScreenDown(repl.output)
      repl.output.write(`${outputLine}\n${inputLine}`)
    } else {
      repl.output.write(`\n${inputLine}`)
    }

    lastMatch = -1

    // To know exactly how many rows we have to move the cursor back we need the cursor rows, the output rows and the input rows.
    const prompt = repl.getPrompt()
    const cursorLine = prompt + outputLine.slice(0, cursor)
    const cursorPos = repl._getDisplayPos(cursorLine)
    const outputPos = repl._getDisplayPos(`${prompt}${outputLine}`)
    const inputPos = repl._getDisplayPos(inputLine)
    const inputRows = inputPos.rows - (inputPos.cols === 0 ? 1 : 0)

    rows = -1 - inputRows - (outputPos.rows - cursorPos.rows)

    moveCursor(repl.output, 0, rows)
    cursorTo(repl.output, cursorPos.cols)
  }

  function reset (string?: string): void {
    isInReverseSearch = string !== undefined

    // In case the reverse search ends and a history entry is found, reset the line to the found entry.
    if (!isInReverseSearch) {
      if (lastMatch !== -1) {
        repl[kSetLine](repl.history[lastMatch])
        repl.cursor = lastCursor
        repl.historyIndex = lastMatch
      }

      lastMatch = -1

      // Clear screen and write the current repl.line before exiting.
      cursorTo(repl.output, promptPos.cols)
      moveCursor(repl.output, 0, promptPos.rows)
      clearScreenDown(repl.output)
      if (repl.line !== '') {
        repl.output.write(repl.line)
        if (repl.line.length !== repl.cursor) {
          const { cols, rows } = repl.getCursorPos()
          cursorTo(repl.output, cols)
          moveCursor(repl.output, 0, rows)
        }
      }
    }

    input = string || ''
    cursor = -1
    historyIndex = repl.historyIndex
    alreadyMatched.clear()
  }

  function reverseSearch (string: string, key: Any): boolean {
    if (!isInReverseSearch) {
      if (key.ctrl && checkAndSetDirectionKey(key.name)) {
        historyIndex = repl.historyIndex
        promptPos = repl._getDisplayPos(`${repl.getPrompt()}`)
        print(repl.line, `${labels[dir]}_`)
        isInReverseSearch = true
      }
    } else if (key.ctrl && checkAndSetDirectionKey(key.name)) {
      search()
    } else if (key.name === 'backspace' || (key.ctrl && (key.name === 'h' || key.name === 'w'))) {
      reset(input.slice(0, input.length - 1))
      search()
      // Special handle <ctrl> + c and escape. Those should only cancel the reverse search. The original line is visible
      // afterwards again.
    } else if ((key.ctrl && key.name === 'c') || key.name === 'escape') {
      lastMatch = -1
      reset()
      return true
      // End search in case either enter is pressed or if any non-reverse-search key (combination) is pressed.
    } else if (key.ctrl || key.meta || key.name === 'return' || key.name === 'enter' || typeof string !== 'string' || string === '') {
      reset()
      repl[kSubstringSearch] = ''
    } else {
      reset(`${input}${string}`)
      search()
    }
    return isInReverseSearch
  }

  return { reverseSearch }
}

const startsWithBraceRegExp = /^\s*{/
const endsWithSemicolonRegExp = /;\s*$/
export function isValidSyntax (input: string): boolean {
  try {
    AcornParser.parse(input, {
      ecmaVersion: 'latest',
      allowAwaitOutsideFunction: true
    })
    return true
  } catch {
    try {
      AcornParser.parse(`_=${input}`, {
        ecmaVersion: 'latest',
        allowAwaitOutsideFunction: true
      })
      return true
    } catch {
      return false
    }
  }
}
Object.defineProperty(isValidSyntax, 'name', { value: 'isValidSyntax', configurable: true })

/**
 * Checks if some provided code represents an object literal. This is helpful to prevent confusing repl code evaluations
 * where strings such as `{ a : 1 }` would get interpreted as block statements rather than object literals.
 */
export function isObjectLiteral (code: string): boolean {
  return startsWithBraceRegExp.exec(code) !== null && endsWithSemicolonRegExp.exec(code) === null
}

// ---------------------------------------------------------------------------------------------------------------
// Completion

const importRE = /\bimport\s*\(\s*['"`](([\w@./:-]+\/)?(?:[\w@./:-]*))(?![^'"`])$/
const requireRE = /\brequire\s*\(\s*['"`](([\w@./:-]+\/)?(?:[\w@./:-]*))(?![^'"`])$/
const fsAutoCompleteRE = /fs(?:\.promises)?\.\s*[a-z][a-zA-Z]+\(\s*["'](.*)/
const versionedFileNamesRe = /-\d+\.\d+/

function isIdentifier (str: string): boolean {
  if (str === '') {
    return false
  }
  const first = str.codePointAt(0) as number
  if (!isIdentifierStart(first)) {
    return false
  }
  const firstLen = first > 0xffff ? 2 : 1
  for (let i = firstLen; i < str.length; i += 1) {
    const cp = str.codePointAt(i) as number
    if (!isIdentifierChar(cp)) {
      return false
    }
    if (cp > 0xffff) {
      i += 1
    }
  }
  return true
}

function isNotLegacyObjectPrototypeMethod (str: string): boolean {
  return isIdentifier(str) &&
    str !== '__defineGetter__' &&
    str !== '__defineSetter__' &&
    str !== '__lookupGetter__' &&
    str !== '__lookupSetter__'
}

/** The own string-keyed names of `obj`, enumerable or not, with no array index: what the engine's `GetOwnNonIndexProperties` answers. */
function getOwnNonIndexProperties (obj: object): string[] {
  return listedKeys(obj).filter((name): name is string => typeof name === 'string' && !(/^(?:0|[1-9]\d*)$/.test(name) && Number(name) < 2 ** 32 - 1))
}

function filteredOwnPropertyNames (obj: Any): string[] {
  if (!obj) return []
  // `Object.prototype` is the only non-contrived object that fulfills
  // `Object.getPrototypeOf(X) === null && Object.getPrototypeOf(Object.getPrototypeOf(X.constructor)) === X`.
  let isObjectPrototype = false
  if (Object.getPrototypeOf(obj) === null) {
    const ctorDescriptor = Object.getOwnPropertyDescriptor(obj, 'constructor')
    if (ctorDescriptor?.value) {
      const ctorProto = Object.getPrototypeOf(ctorDescriptor.value)
      isObjectPrototype = ctorProto && Object.getPrototypeOf(ctorProto) === obj
    }
  }
  return getOwnNonIndexProperties(obj).filter(isObjectPrototype ? isNotLegacyObjectPrototypeMethod : isIdentifier)
}

/** The names of the global lexical scope: the inspector's answer, and without an inspector, none. */
function getGlobalLexicalScopeNames (_contextId: unknown): string[] {
  return []
}

function gracefulReaddir (...args: Any[]): Any {
  try {
    return (readdirSync as Any)(...args)
  } catch {
    // Continue regardless of error.
  }
}

function completeFSFunctions (match: RegExpExecArray): [string[][], string] {
  let baseName = ''
  let filePath = match[1] as string
  let fileList = gracefulReaddir(filePath, { withFileTypes: true })

  if (!fileList) {
    baseName = basename(filePath)
    filePath = dirname(filePath)
    fileList = gracefulReaddir(filePath, { withFileTypes: true }) || []
  }

  const completions = (fileList as Any[])
    .filter((dirent) => dirent.name.startsWith(baseName))
    .map((d) => d.name as string)

  return [[completions], baseName]
}

/** What `complete` reads of the extension table and of the lookup paths of the module the REPL's `require` belongs to. */
export interface CompletionHost {
  extensions: string[]
  globalPaths: string[]
  paths: string[]
  /** The extensions an `import()` may name. */
  importExtensions: string[]
}

/** Set once by repl-server.ts, which owns the module the REPL requires from. */
export const completionHost: CompletionHost = { extensions: [], globalPaths: [], paths: [], importExtensions: [] }

/**
 * Provides a list of completions for the given leading text. This is given to the readline interface for handling tab
 * completion.
 *
 * Warning: This evals code like "foo.bar.baz", so it could run property getter code. To avoid potential triggering
 * side-effects with getters the completion logic is skipped when getters or proxies are involved in the expression.
 */
export function complete (this: Any, line: string, callback: (error: unknown, result: [string[], string | undefined]) => void): void {
  // List of completion lists, one for each inheritance "level"
  let completionGroups: string[][] = []
  let completeOn: string | undefined
  let group: string[]
  const host = completionHost

  // Ignore right whitespace. It could change the outcome.
  line = line.trimStart()

  let filter = ''

  let match: RegExpExecArray | null
  // REPL commands (e.g. ".break").
  if ((match = /^\s*\.(\w*)$/.exec(line)) !== null) {
    completionGroups.push(Object.keys(this.commands))
    completeOn = match[1] as string
    if (completeOn.length) {
      filter = completeOn
    }
  } else if ((match = requireRE.exec(line)) !== null) {
    // require('...<Tab>')
    completeOn = match[1] as string
    filter = completeOn
    if (this.allowBlockingCompletions) {
      const subdir = match[2] || ''
      const extensions = host.extensions
      const indexes = extensions.map((extension) => `index${extension}`)
      indexes.push('package.json', 'index')

      group = []
      let paths: string[] = []

      if (completeOn === '.') {
        group = ['./', '../']
      } else if (completeOn === '..') {
        group = ['../']
      } else if (/^\.\.?\//.exec(completeOn) !== null) {
        paths = [process.cwd()]
      } else {
        paths = []
        paths.push(...host.paths)
        paths.push(...host.globalPaths)
      }

      paths.forEach((dir) => {
        dir = resolvePath(dir, subdir)
        const dirents = gracefulReaddir(dir, { withFileTypes: true }) || []
        dirents.forEach((dirent: Any) => {
          if (versionedFileNamesRe.exec(dirent.name) !== null || dirent.name === '.npm') {
            // Exclude versioned names that 'npm' installs.
            return
          }
          const extension = extname(dirent.name)
          const base = dirent.name.slice(0, -extension.length)
          if (!dirent.isDirectory()) {
            if (extensions.includes(extension) && (!subdir || base !== 'index')) {
              group.push(`${subdir}${base}`)
            }
            return
          }
          group.push(`${subdir}${dirent.name}/`)
          const absolute = resolvePath(dir, dirent.name)
          if ((gracefulReaddir(absolute) || []).some((subfile: string) => indexes.includes(subfile))) {
            group.push(`${subdir}${dirent.name}`)
          }
        })
      })
      if (group.length) {
        completionGroups.push(group)
      }
    }

    completionGroups.push(libs.builtin, libs.scheme)
  } else if ((match = importRE.exec(line)) !== null) {
    // import('...<Tab>')
    completeOn = match[1] as string
    filter = completeOn
    if (this.allowBlockingCompletions) {
      const subdir = match[2] || ''
      // File extensions that can be imported:
      const extensions = host.importExtensions

      // Only used when loading bare module specifiers from `node_modules`:
      const indexes = extensions.map((ext) => `index${ext}`)
      indexes.push('package.json')

      group = []
      let paths: string[] = []
      if (completeOn === '.') {
        group = ['./', '../']
      } else if (completeOn === '..') {
        group = ['../']
      } else if (/^\.\.?\//.exec(completeOn) !== null) {
        paths = [process.cwd()]
      } else {
        paths = host.paths.slice()
      }

      paths.forEach((dir) => {
        dir = resolvePath(dir, subdir)
        const isInNodeModules = basename(dir) === 'node_modules'
        const dirents = gracefulReaddir(dir, { withFileTypes: true }) || []
        dirents.forEach((dirent: Any) => {
          const { name } = dirent
          if (versionedFileNamesRe.exec(name) !== null || name === '.npm') {
            // Exclude versioned names that 'npm' installs.
            return
          }

          if (!dirent.isDirectory()) {
            const extension = extname(name)
            if (extensions.includes(extension)) {
              group.push(`${subdir}${name}`)
            }
            return
          }

          group.push(`${subdir}${name}/`)
          if (!subdir && isInNodeModules) {
            const absolute = resolvePath(dir, name)
            const subfiles = gracefulReaddir(absolute) || []
            if (subfiles.some((subfile: string) => indexes.includes(subfile))) {
              group.push(`${subdir}${name}`)
            }
          }
        })
      })

      if (group.length) {
        completionGroups.push(group)
      }
    }

    completionGroups.push(libs.builtin, libs.scheme)
  } else if ((match = fsAutoCompleteRE.exec(line)) !== null && this.allowBlockingCompletions) {
    ;({ 0: completionGroups, 1: completeOn } = completeFSFunctions(match))
  } else if (line.length === 0 || /\w|\.|\$/.exec(line[line.length - 1] as string) !== null) {
    const completeTarget = line.length === 0 ? line : findExpressionCompleteTarget(line)

    if (line.length !== 0 && !completeTarget) {
      completionGroupsLoaded()
      return
    }
    let expr = ''
    completeOn = completeTarget as string
    if (line.endsWith('.')) {
      expr = (completeTarget as string).slice(0, -1)
    } else if (line.length !== 0) {
      const bits = (completeTarget as string).split('.')
      filter = bits.pop() as string
      expr = bits.join('.')
    }

    // Resolve expr and get its completions.
    if (!expr) {
      // Get global vars synchronously
      completionGroups.push(getGlobalLexicalScopeNames(this.kContextId))
      let contextProto = this.context
      while ((contextProto = Object.getPrototypeOf(contextProto)) !== null) {
        completionGroups.push(filteredOwnPropertyNames(contextProto))
      }
      const contextOwnNames = filteredOwnPropertyNames(this.context)
      if (!this.useGlobal) {
        // When the context is not `global`, builtins are not own properties of it.
        contextOwnNames.push(...globalBuiltins)
      }
      completionGroups.push(contextOwnNames)
      if (filter !== '') addCommonWords(completionGroups)
      completionGroupsLoaded()
      return
    }

    // If the target ends with a dot (e.g. `obj.foo.`) such code won't be valid for AST parsing so in order to make it correct
    // we add an identifier to its end (e.g. `obj.foo.x`)
    const parsableCompleteTarget = (completeTarget as string).endsWith('.') ? `${completeTarget as string}x` : completeTarget as string

    let completeTargetAst: Any
    try {
      completeTargetAst = acornParse(parsableCompleteTarget, { sourceType: 'module', ecmaVersion: 'latest' })
    } catch { /* No need to specifically handle parse errors */ }

    if (!completeTargetAst) {
      return completionGroupsLoaded()
    }

    includesProxiesOrGetters(
      completeTargetAst.body[0].expression,
      parsableCompleteTarget,
      this.eval,
      this.context,
      (includes: boolean) => {
        if (includes) {
          // The expression involves proxies or getters, meaning that it can trigger side-effectful behaviors, so bail out
          return completionGroupsLoaded()
        }

        let chaining = '.'
        if (expr.endsWith('?')) {
          expr = expr.slice(0, -1)
          chaining = '?.'
        }

        const memberGroups: string[][] = []
        const evalExpr = `try { ${expr} } catch {}`
        this.eval(evalExpr, this.context, getREPLResourceName(), (_e: unknown, obj: Any) => {
          try {
            let p
            if ((typeof obj === 'object' && obj !== null) || typeof obj === 'function') {
              memberGroups.push(filteredOwnPropertyNames(obj))
              p = Object.getPrototypeOf(obj)
            } else {
              p = obj.constructor ? obj.constructor.prototype : null
            }
            // Circular refs possible? Let's guard against that.
            let sentinel = 5
            while (p !== null && sentinel-- !== 0) {
              memberGroups.push(filteredOwnPropertyNames(p))
              p = Object.getPrototypeOf(p)
            }
          } catch {
            // Maybe a Proxy object without `getOwnPropertyNames` trap. We simply ignore it here, as we don't want to break
            // the autocompletion.
          }

          if (memberGroups.length) {
            expr += chaining
            memberGroups.forEach((group) => {
              completionGroups.push(group.map((member) => `${expr}${member}`))
            })
            filter &&= `${expr}${filter}`
          }

          completionGroupsLoaded()
        })
      })
    return
  }

  return completionGroupsLoaded()

  // Will be called when all completionGroups are in place. Useful for async autocompletion
  function completionGroupsLoaded (): void {
    // Filter, sort (within each group), uniq and merge the completion groups.
    if (completionGroups.length && filter) {
      const newCompletionGroups: string[][] = []
      const lowerCaseFilter = filter.toLocaleLowerCase()
      completionGroups.forEach((group) => {
        const filteredGroup = group.filter((str) => {
          // Filter is always case-insensitive following chromium autocomplete behavior.
          return str.toLocaleLowerCase().startsWith(lowerCaseFilter)
        })
        if (filteredGroup.length) {
          newCompletionGroups.push(filteredGroup)
        }
      })
      completionGroups = newCompletionGroups
    }

    const completions: string[] = []
    // Unique completions across all groups.
    const uniqueSet = new Set<string>()
    uniqueSet.add('')
    // Completion group 0 is the "closest" (least far up the inheritance chain) so we put its completions last: to be closest
    // in the REPL.
    completionGroups.forEach((group) => {
      group.sort((a, b) => (b > a ? 1 : -1))
      const setSize = uniqueSet.size
      group.forEach((entry) => {
        if (!uniqueSet.has(entry)) {
          completions.unshift(entry)
          uniqueSet.add(entry)
        }
      })
      // Add a separator between groups.
      if (uniqueSet.size !== setSize) {
        completions.unshift('')
      }
    })

    // Remove obsolete group entry, if present.
    if (completions[0] === '') {
      completions.shift()
    }

    callback(null, [completions, completeOn])
  }
}

/**
 * This function tries to extract a target for tab completion from code representing an expression.
 *
 * Such target is basically the last piece of the expression that can be evaluated for the potential tab completion.
 */
export function findExpressionCompleteTarget (code: string): string | null {
  if (!code) {
    return null
  }

  if (code.at(-1) === '.') {
    if (code.at(-2) === '?') {
      // The code ends with the optional chaining operator (`?.`), such code can't generate a valid AST so we need to strip
      // the suffix, run this function's logic and add back the optional chaining operator to the result if present
      const result = findExpressionCompleteTarget(code.slice(0, -2))
      return !result ? result : `${result}?.`
    }

    // The code ends with a dot, such code can't generate a valid AST so we need to strip the suffix, run this function's logic
    // and add back the dot to the result if present
    const result = findExpressionCompleteTarget(code.slice(0, -1))
    return !result ? result : `${result}.`
  }

  let ast: Any
  try {
    ast = acornParse(code, { sourceType: 'module', ecmaVersion: 'latest' })
  } catch {
    const keywords = code.split(' ')

    if (keywords.length > 1) {
      // Something went wrong with the parsing, however this can be due to incomplete code (that is for example missing a
      // closing bracket, as for example `{ a: obj.te`), in this case we take the last code keyword and try again
      return findExpressionCompleteTarget(keywords.at(-1) as string)
    }

    // The ast parsing has legitimately failed so we return null
    return null
  }

  const lastBodyStatement = ast.body[ast.body.length - 1]

  if (!lastBodyStatement) {
    return null
  }

  // If the last statement is a block we know there is not going to be a potential completion target (e.g. in `{ a: true }`
  // there is no completion to be done)
  if (lastBodyStatement.type === 'BlockStatement') {
    return null
  }

  // If the last statement is an expression and it has a right side, that's what we want to potentially complete on, so let's
  // re-run the function's logic on that
  if (lastBodyStatement.type === 'ExpressionStatement' && lastBodyStatement.expression.right) {
    const exprRight = lastBodyStatement.expression.right
    const exprRightCode = code.slice(exprRight.start, exprRight.end)
    return findExpressionCompleteTarget(exprRightCode)
  }

  // If the last statement is a variable declaration statement the last declaration is what we can potentially complete on, so
  // let's re-run the function's logic on that
  if (lastBodyStatement.type === 'VariableDeclaration') {
    const lastDeclarationInit = lastBodyStatement.declarations.at(-1).init
    if (!lastDeclarationInit) {
      // If there is no initialization we can simply return
      return null
    }
    const lastDeclarationInitCode = code.slice(lastDeclarationInit.start, lastDeclarationInit.end)
    return findExpressionCompleteTarget(lastDeclarationInitCode)
  }

  // If the last statement is an expression statement with a unary operator (delete, typeof, etc.) we want to extract the
  // argument for completion (e.g. for `delete obj.prop` we want `obj.prop`)
  if (lastBodyStatement.type === 'ExpressionStatement' &&
      lastBodyStatement.expression.type === 'UnaryExpression' &&
      lastBodyStatement.expression.argument) {
    const argument = lastBodyStatement.expression.argument
    const argumentCode = code.slice(argument.start, argument.end)
    return findExpressionCompleteTarget(argumentCode)
  }

  // Walk the AST for the current block of code, and check whether it contains any statement or expression type that would
  // potentially have side effects if evaluated.
  let isAllowed = true
  const disallow = (): void => { isAllowed = false }
  acornWalk.simple(lastBodyStatement, {
    ForInStatement: disallow,
    ForOfStatement: disallow,
    CallExpression: disallow,
    AssignmentExpression: disallow,
    UpdateExpression: disallow
  })
  if (!isAllowed) {
    return null
  }

  // If any of the above early returns haven't activated then it means that the potential complete target is the full code
  // (e.g. the code represents a simple partial identifier, a member expression, etc...)
  return code.slice(lastBodyStatement.start, lastBodyStatement.end)
}

type EvalFn = (code: string, ctx: unknown, resourceName: string, cb: (error: unknown, evaled?: Any) => void) => void

/**
 * Utility used to determine if an expression includes object getters or proxies.
 *
 * Example: given `obj.foo`, the function lets you know if `foo` has a getter function associated to it, or if `obj` is a proxy.
 */
function includesProxiesOrGetters (expr: Any, exprStr: string, evalFn: EvalFn, ctx: unknown, callback: (includes: boolean, evaled?: Any) => void): void {
  if (expr?.type !== 'MemberExpression') {
    // If the expression is not a member one for obvious reasons no getters are involved
    return callback(false)
  }

  if (expr.object.type === 'MemberExpression') {
    // The object itself is a member expression, so we need to recurse (e.g. the expression is `obj.foo.bar`)
    return includesProxiesOrGetters(
      expr.object,
      exprStr.slice(0, expr.object.end),
      evalFn,
      ctx,
      (includes, lastEvaledObj) => {
        if (includes) {
          // If the recurred call found a getter we can also terminate
          return callback(includes)
        }

        if (isProxy(lastEvaledObj)) {
          return callback(true)
        }

        // If a getter/proxy hasn't been found by the recursion call we need to check if maybe a getter/proxy is present here
        // (e.g. in `obj.foo.bar` we found that `obj.foo` doesn't involve any getters so we now need to check if `bar` on
        // `obj.foo` (i.e. `lastEvaledObj`) has a getter or if `obj.foo.bar` is a proxy)
        return hasGetterOrIsProxy(lastEvaledObj, expr.property, (doesHaveGetterOrIsProxy) => {
          return callback(doesHaveGetterOrIsProxy)
        })
      }
    )
  }

  // This is the base of the recursion we have an identifier for the object and an identifier or literal for the property
  // (e.g. we have `obj.foo` or `obj['foo']`, `obj` is the object identifier and `foo` is the property identifier/literal)
  if (expr.object.type === 'Identifier') {
    return evalFn(`try { ${expr.object.name as string} } catch {}`, ctx, getREPLResourceName(), (err, obj) => {
      if (err) {
        return callback(false)
      }

      if (isProxy(obj)) {
        return callback(true)
      }

      return hasGetterOrIsProxy(obj, expr.property, (doesHaveGetterOrIsProxy) => {
        if (doesHaveGetterOrIsProxy) {
          return callback(true)
        }

        return evalFn(`try { ${exprStr} } catch {} `, ctx, getREPLResourceName(), (err, obj) => {
          if (err) {
            return callback(false)
          }
          return callback(false, obj)
        })
      })
    })
  }

  /** Utility to see if a property has a getter associated to it or if the property itself is a proxy object. */
  function hasGetterOrIsProxy (obj: Any, astProp: Any, cb: (answer: boolean) => void): void {
    if (!obj || !astProp) {
      return cb(false)
    }

    if (astProp.type === 'Literal') {
      // We have something like `obj['foo'].x` where `x` is the literal

      if (safeIsProxyAccess(obj, astProp.value)) {
        return cb(true)
      }

      const propDescriptor = Object.getOwnPropertyDescriptor(obj, `${astProp.value as string}`)
      const propHasGetter = typeof propDescriptor?.get === 'function'
      return cb(propHasGetter)
    }

    if (astProp.type === 'Identifier' && exprStr.at(astProp.start - 1) === '.') {
      // We have something like `obj.foo.x` where `foo` is the identifier

      if (safeIsProxyAccess(obj, astProp.name)) {
        return cb(true)
      }

      const propDescriptor = Object.getOwnPropertyDescriptor(obj, `${astProp.name as string}`)
      const propHasGetter = typeof propDescriptor?.get === 'function'
      return cb(propHasGetter)
    }

    return evalFn(
      // Note: this eval runs the property expression, which might be side-effectful, for example the user could be running
      //       `obj[getKey()].` where `getKey()` has some side effects. Arguably this behavior should not be too surprising,
      //       but if it turns out that it is, then we can revisit this behavior and add logic to analyze the property
      //       expression and eval it only if we can confidently say that it can't have any side effects
      `try { ${exprStr.slice(astProp.start, astProp.end)} } catch {} `,
      ctx,
      getREPLResourceName(),
      (err, evaledProp) => {
        if (err) {
          return callback(false)
        }

        if (typeof evaledProp === 'string') {
          if (safeIsProxyAccess(obj, evaledProp)) {
            return cb(true)
          }

          const propDescriptor = Object.getOwnPropertyDescriptor(obj, evaledProp)
          const propHasGetter = typeof propDescriptor?.get === 'function'
          return cb(propHasGetter)
        }

        return callback(false)
      }
    )
  }

  function safeIsProxyAccess (obj: Any, prop: string): boolean {
    // Accessing `prop` may trigger a getter that throws, so we use try-catch to guard against it
    try {
      return isProxy(obj[prop])
    } catch {
      return false
    }
  }

  return callback(false)
}

export function completeOnEditorMode (callback: (error: unknown, result?: [string[], string]) => void): (err: unknown, results?: [string[], string?]) => void {
  return (err, results) => {
    if (err) return callback(err)

    const { 0: completions, 1: completeOn = '' } = results as [string[], string?]
    let result = completions.filter(Boolean)

    if (completeOn && result.length !== 0) {
      result = [commonPrefix(result)]
    }

    callback(null, [result, completeOn])
  }
}
// Node's is an arrow function assigned to a member of the prototype, which has no name.
Object.defineProperty(completeOnEditorMode, 'name', { value: '', configurable: true })

export function addCommonWords (completionGroups: string[][]): void {
  // Only words which do not yet exist as global property should be added to this list.
  completionGroups.push([
    'async', 'await', 'break', 'case', 'catch', 'const', 'continue',
    'debugger', 'default', 'delete', 'do', 'else', 'export', 'false',
    'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let',
    'new', 'null', 'return', 'switch', 'this', 'throw', 'true', 'try',
    'typeof', 'var', 'void', 'while', 'with', 'yield'
  ])
}
