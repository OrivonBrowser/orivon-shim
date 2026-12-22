// `REPLServer` and `repl.start`, as Node 24.11.1's `lib/repl.js` writes them (`Interface.call(this, ...)` over the shim's
// `readline.Interface`, the same prototype chain, the same members and the same output): the evaluation of a line through
// `vm` and a domain, the multi-line buffer and what makes an input unfinished, `_` and `_error`, the dot commands, tab
// completion, the editor mode, history, and top-level `await`.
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
// What differs from Node, and why:
//  - Code runs in the page's realm through `vm`. Where `vm.createContext` refuses (it does until the page can make a
//    realm), `useGlobal` is true whatever was asked, so the context is the page's global object and `_`, `_error`, `module`,
//    `require` and the builtin modules are properties of it, as Node leaves them with `useGlobal`. A declaration made with
//    `let`, `const` or `class` lasts only as long as `vm.runInThisContext` makes it last.
//  - The inspector is absent: the preview of an input and the global lexical names of a completion are left out, as Node
//    leaves them out without one. `breakEvalOnSigint` is accepted and does nothing, since a page cannot interrupt a script.
//  - The stack of an error shows the frames of the evaluated code, which a page names by eval and not by `REPL<n>`.
//  - A syntax error is found by the engine's own parser (a function body is parsed) before `vm.Script` is asked, so a
//    `vm` that parses only when it runs still answers `Recoverable` for an unfinished input.
//  - `import` of a file, and `import()` of a specifier, are the page's own: the module graph of the page, not of a CLI.

import { parse as acornParse } from 'acorn'
import * as acornWalk from 'acorn-walk'
import { createRequire } from 'module'
import Module from 'module'
import domain from 'domain'
import { Console } from 'console'
import { inspect } from 'util'
import vm from 'vm'
import { resolve as resolvePath, dirname } from 'path/posix'
import { Interface } from 'readline'
import { kAddNewLineOnTTY, kLastCommandErrored, kMultilinePrompt } from '../polyfills/readline-interface.js'
import { getColorDepth } from '../polyfills/util-style.js'
import { invalidArgType, nodeError } from '../polyfills/events-validate.js'
import { processTopLevelAwait } from './await.js'
import { _turnOffEditorMode, defineDefaultCommands } from './commands.js'
import {
  REPL_MODE_SLOPPY, REPL_MODE_STRICT, Recoverable, complete, completeOnEditorMode, completionHost, getREPLResourceName, globalBuiltins,
  isObjectLiteral, isRecoverableError, isValidSyntax, kBufferedCommandSymbol, kContextId, kLoadingSymbol, kStandaloneREPL, libs, setupPreview, setupReverseSearch
} from './utils.js'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** The object `require('repl')` is: `repl.ts` fills it in, and `REPLServer` reads `writer` and `repl` from it as Node reads its own `module.exports`. */
export const replExports: Record<string, Any> = {}

/** Whether the page can make a context of its own: what `vm.createContext` does where it refuses is what `useGlobal` is for. */
let contextsAvailable: boolean | undefined
function canMakeContexts (): boolean {
  if (contextsAvailable === undefined) {
    try {
      vm.createContext()
      contextsAvailable = true
    } catch {
      contextsAvailable = false
    }
  }
  return contextsAvailable
}

const parentModule = { paths: [] as string[] }
let moduleFilename: string
try {
  // Hack for require.resolve("./relative") to work properly.
  moduleFilename = resolvePath('repl')
} catch {
  // path.resolve('repl') fails when the current working directory has been deleted.
  moduleFilename = resolvePath(dirname(process.execPath), 'repl')
}
const modulePaths: string[] = (Module as Any)._nodeModulePaths(moduleFilename)

const domainSet = new WeakSet<object>()
let addedNewListener = false

/** Whether `stream` takes colours, as Node's `shouldColorize`. */
function shouldColorize (stream: Any): boolean {
  if (process.env.FORCE_COLOR !== undefined) return getColorDepth() > 2
  return Boolean(stream?.isTTY && (typeof stream.getColorDepth === 'function' ? stream.getColorDepth() > 2 : true))
}

/** An engine syntax error for `code`, thrown before anything runs, as a compile of the script would throw it. */
function checkSyntax (code: string): void {
  // eslint-disable-next-line no-new, no-new-func
  new Function(code)
  // A function body takes a `return` where a script does not.
  try {
    acornParse(code, { ecmaVersion: 'latest', sourceType: 'script' })
  } catch (error) {
    if (String((error as Error).message).startsWith("'return' outside of function")) throw new SyntaxError('Illegal return statement')
  }
}

/** The script of one line: parsed now, run later. */
function makeScript (code: string, filename: string): Any {
  checkSyntax(code)
  return new (vm as Any).Script(code, { filename })
}

// This is the default "writer" value, if none is passed in the REPL options, and it can be overridden by custom print
// functions, such as `probe` or `eyes.js`.
export const writer: Any = (obj: unknown): string => inspect(obj, writer.options)
/** What `util.inspect.defaultOptions` holds in Node 24.11.1, for a `util` that does not carry the property. */
const INSPECT_DEFAULTS = {
  showHidden: false, depth: 2, colors: false, customInspect: true, showProxy: false, maxArrayLength: 100,
  maxStringLength: 10000, breakLength: 80, compact: 3, sorted: false, getters: false, numericSeparator: false
}
writer.options = { ...((inspect as Any).defaultOptions ?? INSPECT_DEFAULTS), showProxy: true }


// Converts static import statement to dynamic import statement
const toDynamicImport = (codeLine: string): string => {
  let dynamicImportStatement = ''
  const ast = acornParse(codeLine, { sourceType: 'module', ecmaVersion: 'latest' })
  acornWalk.ancestor(ast as Any, {
    ImportDeclaration (node: Any) {
      // The text of Node's message, not a call: a string, so the scan for an `import()` of an address known at run time reads none.
      const awaitDynamicImport = 'await import(' + JSON.stringify(node.source.value) + ');'
      if (node.specifiers.length === 0) {
        dynamicImportStatement += awaitDynamicImport
      } else if (node.specifiers.length === 1 && node.specifiers[0].type === 'ImportNamespaceSpecifier') {
        dynamicImportStatement += `const ${node.specifiers[0].local.name as string} = ${awaitDynamicImport}`
      } else {
        const importNames = node.specifiers.map(({ local, imported }: Any) =>
          (local.name === imported?.name ? local.name : `${imported?.name ?? 'default'}: ${local.name as string}`)
        ).join(', ')
        dynamicImportStatement += `const { ${importNames as string} } = ${awaitDynamicImport}`
      }
    }
  })
  return dynamicImportStatement
}

/** The `Error` of a failing command that Node's `internal/errors` makes, with its name in the header and its code. */
function replInputError (message: string): TypeError & { code: string } {
  return nodeError(TypeError, 'ERR_INVALID_REPL_INPUT', message)
}

/** Keeps the frames of the code that was evaluated and drops the ones of the REPL's own, which Node cuts at the first frame with no function name. */
function trimStack (e: Any): void {
  try {
    if (typeof e.stack !== 'string') return
    const lines = e.stack.split('\n')
    const kept = lines.filter((line: string) => !/^\s+at\s/.test(line) || /\beval at\b|<anonymous>:\d+:\d+\)?$/.test(line))
    e.stack = kept.join('\n')
  } catch {
    // A frozen error keeps the stack it has.
  }
}

function isError (e: unknown): e is Error {
  return e instanceof Error || Object.prototype.toString.call(e) === '[object Error]'
}

function REPLServer (this: Any, prompt: Any, stream?: Any, eval_?: Any, useGlobal?: Any, ignoreUndefined?: Any, replMode?: Any): Any {
  ensureLibs()
  if (!((this as Any) instanceof (REPLServer as Any))) {
    // Node 24's DEP0185: calling it without `new` still builds one.
    process.emitWarning("Instantiating REPLServer without the 'new' keyword has been deprecated.", 'DeprecationWarning', 'DEP0185')
    return Reflect.construct(REPLServer, [prompt, stream, eval_, useGlobal, ignoreUndefined, replMode])
  }

  let options: Any
  if (prompt !== null && typeof prompt === 'object') {
    // An options object was given.
    options = { ...prompt }
    stream = options.stream || options.socket
    eval_ = options.eval
    useGlobal = options.useGlobal
    ignoreUndefined = options.ignoreUndefined
    prompt = options.prompt
    replMode = options.replMode
  } else {
    options = {}
  }

  if (!options.input && !options.output) {
    // Legacy API, passing a 'stream'/'socket' option. Use stdin and stdout as the default streams if none were given.
    stream ||= process

    // We're given a duplex readable/writable Stream, like a `net.Socket` or a custom object with 2 streams, or the `process` object.
    options.input = stream.stdin || stream
    options.output = stream.stdout || stream
  }

  if (options.terminal === undefined) {
    options.terminal = options.output.isTTY
  }
  options.terminal = !!options.terminal

  if (options.terminal && options.useColors === undefined) {
    // If possible, check if stdout supports colors or not.
    options.useColors = shouldColorize(options.output)
  }

  const preview = options.terminal && (options.preview !== undefined ? !!options.preview : !eval_)

  Object.defineProperty(this, 'inputStream', {
    get: () => this.input,
    set: (val: unknown) => { this.input = val },
    enumerable: false,
    configurable: true
  })
  Object.defineProperty(this, 'outputStream', {
    get: () => this.output,
    set: (val: unknown) => { this.output = val },
    enumerable: false,
    configurable: true
  })

  this.allowBlockingCompletions = !!options.allowBlockingCompletions
  this.useColors = !!options.useColors
  this._domain = options.domain || domain.create()
  // A page that cannot make a context runs every line in its own.
  this.useGlobal = !!useGlobal || !canMakeContexts()
  this.ignoreUndefined = !!ignoreUndefined
  this.replMode = replMode || replExports.REPL_MODE_SLOPPY
  this.underscoreAssigned = false
  this.last = undefined
  this.underscoreErrAssigned = false
  this.lastError = undefined
  this.breakEvalOnSigint = !!options.breakEvalOnSigint
  this.editorMode = false
  // Context id for use with the inspector protocol.
  this[kContextId] = undefined
  this[kLastCommandErrored] = false

  if (this.breakEvalOnSigint && eval_) {
    // Allowing this would not reflect user expectations. breakEvalOnSigint affects only the behavior of the default eval().
    throw nodeError(TypeError, 'ERR_INVALID_REPL_EVAL_CONFIG', 'Cannot specify both "breakEvalOnSigint" and "eval" for REPL')
  }

  if (options[kStandaloneREPL]) {
    // It is possible to introspect the running REPL accessing this variable from inside the REPL. This is useful for anyone
    // working on the REPL.
    replExports.repl = this
  } else if (!addedNewListener) {
    // Add this listener only once and use a WeakSet that contains the REPLs domains. Otherwise we'd have to add a single
    // listener to each REPL instance and that could trigger the `MaxListenersExceededWarning`.
    (process as Any).prependListener('newListener', (event: string, listener: { name: string }) => {
      if (event === 'uncaughtException' &&
          (process as Any).domain &&
          listener.name !== 'domainUncaughtExceptionClear' &&
          domainSet.has((process as Any).domain)) {
        // Throw an error so that the event will not be added and the current domain takes over. That way the user is notified
        // about the error and the current code evaluation is stopped, just as any other code that contains an error.
        throw replInputError('Listeners for `uncaughtException` cannot be used in the REPL')
      }
    })
    addedNewListener = true
  }

  domainSet.add(this._domain)

  const savedRegExMatches = ['', '', '', '', '', '', '', '', '', '']
  const sep = '\u0000\u0000\u0000'
  const regExMatcher = new RegExp(`^${sep}(.*)${sep}(.*)${sep}(.*)${sep}(.*)` +
                                  `${sep}(.*)${sep}(.*)${sep}(.*)${sep}(.*)` +
                                  `${sep}(.*)$`)

  eval_ ||= defaultEval

  const self = this

  // Pause taking in new input, and store the keys in a buffer.
  const pausedBuffer: Any[] = []
  let paused = false
  function pause (): void {
    paused = true
  }

  function unpause (): void {
    if (!paused) return
    paused = false
    let entry
    const tmpCompletionEnabled = self.isCompletionEnabled
    while ((entry = pausedBuffer.shift()) !== undefined) {
      const { 0: type, 1: payload, 2: isCompletionEnabled } = entry
      switch (type) {
        case 'key': {
          const { 0: d, 1: key } = payload
          self.isCompletionEnabled = isCompletionEnabled
          self._ttyWrite(d, key)
          break
        }
        case 'close':
          self.emit('exit')
          break
      }
      if (paused) {
        break
      }
    }
    self.isCompletionEnabled = tmpCompletionEnabled
  }

  function defaultEval (code: string, context: Any, file: string, cb: (err: unknown, result?: unknown) => void): void {
    let result: Any, script: Any, wrappedErr: Any
    let err: Any = null
    let wrappedCmd = false
    let awaitPromise = false
    const input = code

    if (isObjectLiteral(code) && isValidSyntax(code)) {
      // Add parentheses to make sure `code` is parsed as an expression
      code = `(${code.trim()})\n`
      wrappedCmd = true
    }

    // `experimentalREPLAwait` is set to true by default.
    if (code.includes('await')) {
      try {
        const potentialWrappedCode = processTopLevelAwait(code)
        if (potentialWrappedCode !== null) {
          code = potentialWrappedCode
          wrappedCmd = true
          awaitPromise = true
        }
      } catch (e: Any) {
        let recoverableError = false
        if (e.name === 'SyntaxError') {
          // Remove all "await"s and attempt running the script in order to detect if error is truly non recoverable
          const fallbackCode = code.replace(/\bawait\b/g, '')
          try {
            makeScript(fallbackCode, file)
          } catch (fallbackError) {
            if (isRecoverableError(fallbackError, fallbackCode)) {
              recoverableError = true
              err = new Recoverable(e)
            }
          }
        }
        if (!recoverableError) {
          err = e
        }
      }
    }

    // First, create the Script object to check the syntax
    if (code === '\n') {
      return cb(null)
    }

    if (err === null) {
      while (true) {
        try {
          if (self.replMode === replExports.REPL_MODE_STRICT && /^\s*$/.exec(code) === null) {
            // "void 0" keeps the repl from returning "use strict" as the result value for statements and declarations that
            // don't return a value.
            code = `'use strict'; void 0;\n${code}`
          }
          script = makeScript(code, file)
        } catch (e) {
          if (wrappedCmd) {
            // Unwrap and try again
            wrappedCmd = false
            awaitPromise = false
            code = input
            wrappedErr = e
            continue
          }
          // Preserve original error for wrapped command
          const error = wrappedErr || e
          if (isRecoverableError(error, code)) err = new Recoverable(error)
          else err = error
        }
        break
      }
    }

    // This will set the values from `savedRegExMatches` to corresponding predefined RegExp properties `RegExp.$1`, `RegExp.$2` ... `RegExp.$9`
    regExMatcher.exec(savedRegExMatches.join(sep))

    let finished = false
    function finishExecution (err?: unknown, result?: unknown): void {
      if (finished) return
      finished = true

      // After executing the current expression, store the values of RegExp predefined properties back in `savedRegExMatches`
      for (let idx = 1; idx < savedRegExMatches.length; idx += 1) {
        savedRegExMatches[idx] = (RegExp as Any)[`$${idx}`]
      }

      cb(err, result)
    }

    if (!err) {
      try {
        const scriptOptions = {
          displayErrors: false,
          breakOnSigint: self.breakEvalOnSigint
        }

        if (self.useGlobal) {
          result = Reflect.apply(script.runInThisContext, script, [scriptOptions])
        } else {
          result = Reflect.apply(script.runInContext, script, [context, scriptOptions])
        }
      } catch (e) {
        err = e

        if ((process as Any).domain) {
          (process as Any).domain.emit('error', err);
          (process as Any).domain.exit()
          return
        }
      }

      if (awaitPromise && !err) {
        let sigintListener: (() => void) | undefined
        pause()
        let promise = result
        if (self.breakEvalOnSigint) {
          const interrupt = new Promise((resolve, reject) => {
            sigintListener = () => {
              reject(nodeError(Error, 'ERR_SCRIPT_EXECUTION_INTERRUPTED', 'Script execution was interrupted by `SIGINT`'))
            }
            prioritizedSigintQueue.add(sigintListener)
          })
          promise = Promise.race([promise, interrupt])
        }

        void (async () => {
          try {
            const result = (await promise)?.value
            finishExecution(null, result)
          } catch (err) {
            if (err && (process as Any).domain) {
              (process as Any).domain.emit('error', err);
              (process as Any).domain.exit()
              return
            }
            finishExecution(err)
          } finally {
            // Remove prioritized SIGINT listener if it was not called.
            if (sigintListener !== undefined) prioritizedSigintQueue.delete(sigintListener)
            unpause()
          }
        })()
      }
    }

    if (!awaitPromise || err) {
      finishExecution(err, result)
    }
  }

  self.eval = self._domain.bind(eval_)

  self._domain.on('error', function debugDomainError (e: Any) {
    let errStack = ''

    if (typeof e === 'object' && e !== null) {
      trimStack(e)

      if (e.domainThrown) {
        delete e.domain
        delete e.domainThrown
      }

      if (isError(e)) {
        if (e.stack) {
          if (e.name === 'SyntaxError') {
            // Remove stack trace.
            e.stack = e.stack
              .replace(/^REPL\d+:\d+\r?\n/, '')
              .replace(/^\s+at\s.*\n?/gm, '')
            const importErrorStr = 'Cannot use import statement outside a module'
            if (e.message.includes(importErrorStr)) {
              e.message = 'Cannot use import statement inside the Node.js REPL, alternatively use dynamic import: ' + toDynamicImport(self.lines.at(-1))
              e.stack = e.stack.replace(/SyntaxError:.*\n/, `SyntaxError: ${e.message}\n`)
            }
          } else if (self.replMode === replExports.REPL_MODE_STRICT) {
            e.stack = e.stack.replace(/(\s+at\s+REPL\d+:)(\d+)/, (_: string, pre: string, line: string) => pre + (Number(line) - 1))
          }
        }
        errStack = self.writer(e)

        // Remove one line error braces to keep the old style in place.
        if (errStack[0] === '[' && errStack[errStack.length - 1] === ']') {
          errStack = errStack.slice(1, -1)
        }
      }
    }

    if (!self.underscoreErrAssigned) {
      self.lastError = e
    }

    if (options[kStandaloneREPL] && process.listenerCount('uncaughtException') !== 0) {
      process.nextTick(() => {
        process.emit('uncaughtException', e)
        self.clearBufferedCommand()
        self.lines.level = []
        if (!self.closed) {
          self.displayPrompt()
        }
      })
    } else {
      if (errStack === '') {
        errStack = self.writer(e)
      }
      const lines = errStack.split(/(?<=\n)/)
      let matched = false

      errStack = ''
      lines.forEach((line: string) => {
        if (!matched && /^\[?([A-Z][a-z0-9_]*)*Error/.exec(line) !== null) {
          errStack += writer.options.breakLength >= line.length ? `Uncaught ${line}` : `Uncaught:\n${line}`
          matched = true
        } else {
          errStack += line
        }
      })
      if (!matched) {
        const ln = lines.length === 1 ? ' ' : ':\n'
        errStack = `Uncaught${ln}${errStack}`
      }
      // Normalize line endings.
      errStack += errStack.endsWith('\n') ? '' : '\n'
      self.output.write(errStack)
      self.clearBufferedCommand()
      self.lines.level = []
      if (!self.closed) {
        self.displayPrompt()
      }
    }
  })

  self.clearBufferedCommand()

  function completer (text: string, cb: Any): void {
    Reflect.apply(complete, self, [text, self.editorMode ? self.completeOnEditorMode(cb) : cb])
  }

  // All the parameters in the object are defining the "input" param of the InterfaceConstructor.
  Reflect.apply(Interface as Any, this, [{
    input: options.input,
    output: options.output,
    completer: options.completer || completer,
    terminal: options.terminal,
    historySize: options.historySize,
    prompt
  }])

  self.resetContext()

  this.commands = { __proto__: null }
  defineDefaultCommands(this)

  // Figure out which "writer" function to use
  self.writer = options.writer || replExports.writer

  if (self.writer === writer) {
    // Conditionally turn on ANSI coloring.
    writer.options.colors = self.useColors

    if (options[kStandaloneREPL]) {
      Object.defineProperty(inspect, 'replDefaults', {
        get () {
          return writer.options
        },
        set (options: unknown) {
          if (options === null || typeof options !== 'object') throw invalidArgType('options', 'Object', options)
          return Object.assign(writer.options, options)
        },
        enumerable: true,
        configurable: true
      })
    }
  }

  function _parseREPLKeyword (this: Any, keyword: string, rest: string): boolean {
    const cmd = this.commands[keyword]
    if (cmd) {
      Reflect.apply(cmd.action, this, [rest])
      return true
    }
    return false
  }

  self.on('close', function emitExit () {
    if (paused) {
      pausedBuffer.push(['close'])
      return
    }
    self.emit('exit')
  })

  let sawSIGINT = false
  let sawCtrlD = false
  const prioritizedSigintQueue = new Set<() => void>()
  self.on('SIGINT', function onSigInt () {
    if (prioritizedSigintQueue.size > 0) {
      for (const task of prioritizedSigintQueue) {
        task()
      }
      return
    }

    const empty = self.line.length === 0
    self.clearLine()
    _turnOffEditorMode(self)

    const cmd = self[kBufferedCommandSymbol]
    if (!(cmd && cmd.length > 0) && empty) {
      if (sawSIGINT) {
        self.close()
        sawSIGINT = false
        return
      }
      self.output.write('(To exit, press Ctrl+C again or Ctrl+D or type .exit)\n')
      sawSIGINT = true
    } else {
      sawSIGINT = false
    }

    self.clearBufferedCommand()
    self.lines.level = []
    self.displayPrompt()
  })

  self.on('line', function onLine (cmd: string) {
    cmd ||= ''
    sawSIGINT = false

    if (self.editorMode) {
      self[kBufferedCommandSymbol] += cmd + '\n'

      // code alignment
      const matches = self._sawKeyPress && !self[kLoadingSymbol] ? /^\s+/.exec(cmd) : null
      if (matches) {
        const prefix = matches[0]
        self.write(prefix)
        self.line = prefix
        self.cursor = prefix.length
      }
      Reflect.apply(_memory, self, [cmd])
      return
    }

    // Check REPL keywords and empty lines against a trimmed line input.
    const trimmedCmd = cmd.trim()

    // Check to see if a REPL keyword was used. If it returns true, display next prompt and return.
    if (trimmedCmd) {
      if (trimmedCmd.charAt(0) === '.' && trimmedCmd.charAt(1) !== '.' && Number.isNaN(Number.parseFloat(trimmedCmd))) {
        const matches = /^\.([^\s]+)\s*(.*)$/.exec(trimmedCmd)
        const keyword = matches?.[1]
        const rest = matches?.[2]
        if (Reflect.apply(_parseREPLKeyword, self, [keyword, rest]) === true) {
          return
        }
        if (!self[kBufferedCommandSymbol]) {
          self.output.write('Invalid REPL keyword\n')
          finish(null)
          return
        }
      }
    }

    const evalCmd = self[kBufferedCommandSymbol] + cmd + '\n'

    self.eval(evalCmd, self.context, getREPLResourceName(), finish)

    function finish (this: unknown, e: Any, ret?: unknown): void {
      Reflect.apply(_memory, self, [cmd])

      if (e && !self[kBufferedCommandSymbol] && cmd.trim().startsWith('npm ') && !(e instanceof Recoverable)) {
        self.output.write('npm should be run outside of the Node.js REPL, in your normal shell.\n(Press Ctrl+D to exit.)\n')
        self.displayPrompt()
        return
      }

      // If error was SyntaxError and not JSON.parse error We can start a multiline command
      if (e instanceof Recoverable && !sawCtrlD) {
        if (self.terminal) {
          self[kAddNewLineOnTTY]()
        } else {
          self[kBufferedCommandSymbol] += cmd + '\n'
          self.displayPrompt()
        }
        return
      }

      if (e) {
        self._domain.emit('error', e.err || e)
        self[kLastCommandErrored] = true
      }

      // Clear buffer if no SyntaxErrors
      self.clearBufferedCommand()
      sawCtrlD = false

      // If we got any output - print it (if no error)
      if (!e &&
          // When an invalid REPL command is used, error message is printed immediately. We don't have to print anything else.
          // So, only when the second argument to this function is there, print it.
          arguments.length === 2 &&
          (!self.ignoreUndefined || ret !== undefined)) {
        if (!self.underscoreAssigned) {
          self.last = ret
        }
        self.output.write(self.writer(ret) + '\n')
      }

      // If the REPL sever hasn't closed display prompt again (unless we already did by emitting the 'error' event on the domain instance).
      if (!self.closed && !e) {
        self[kLastCommandErrored] = false
        self.displayPrompt()
      }
    }
  })

  self.on('SIGCONT', function onSigCont () {
    if (self.editorMode) {
      self.output.write(`${self._initialPrompt as string}.editor\n`)
      self.output.write('// Entering editor mode (Ctrl+D to finish, Ctrl+C to cancel)\n')
      self.output.write(`${self[kBufferedCommandSymbol] as string}\n`)
      self.prompt(true)
    } else {
      self.displayPrompt(true)
    }
  })

  const { reverseSearch } = setupReverseSearch(this)

  const { clearPreview, showPreview } = setupPreview(this, kContextId, kBufferedCommandSymbol, preview)

  // Wrap readline tty to enable editor mode and pausing.
  const ttyWrite = self._ttyWrite.bind(self)
  self._ttyWrite = (d: string, key: Any) => {
    key ||= {}
    if (paused && !(self.breakEvalOnSigint && key.ctrl && key.name === 'c')) {
      pausedBuffer.push(['key', [d, key], self.isCompletionEnabled])
      return
    }
    if (!self.editorMode || !self.terminal) {
      // Before exiting, make sure to clear the line.
      if (key.ctrl && key.name === 'd' && self.cursor === 0 && self.line.length === 0) {
        self.clearLine()
      }
      clearPreview(key)
      if (!reverseSearch(d, key)) {
        ttyWrite(d, key)
        const showCompletionPreview = key.name !== 'escape'
        showPreview(showCompletionPreview)
      }
      return
    }

    // Editor mode
    if (key.ctrl && !key.shift) {
      switch (key.name) {
        // TODO(BridgeAR): There should not be a special mode necessary for full multiline support.
        case 'd': // End editor mode
          _turnOffEditorMode(self)
          sawCtrlD = true
          ttyWrite(d, { name: 'return' })
          break
        case 'n': // Override next history item
        case 'p': // Override previous history item
          break
        default:
          ttyWrite(d, key)
      }
    } else {
      switch (key.name) {
        case 'up': // Override previous history item
        case 'down': // Override next history item
          break
        case 'tab':
          // Prevent double tab behavior
          self._previousKey = null
          ttyWrite(d, key)
          break
        default:
          ttyWrite(d, key)
      }
    }
  }

  self.displayPrompt()
  return undefined
}

export { REPLServer }
Object.setPrototypeOf(REPLServer.prototype, (Interface as Any).prototype)
Object.setPrototypeOf(REPLServer, Interface)

// Prompt is a string to print on each line for the prompt, source is a stream to use for I/O, defaulting to stdin/stdout.
export function start (prompt?: Any, source?: Any, eval_?: Any, useGlobal?: Any, ignoreUndefined?: Any, replMode?: Any): Any {
  return new (REPLServer as Any)(prompt, source, eval_, useGlobal, ignoreUndefined, replMode)
}

REPLServer.prototype.setupHistory = function setupHistory (this: Any, historyConfig: Any = {}, cb?: Any): void {
  // TODO(puskin94): necessary because historyConfig can be a string for backwards compatibility
  const options = typeof historyConfig === 'string' ? { filePath: historyConfig } : historyConfig

  if (typeof cb === 'function') {
    options.onHistoryFileLoaded = cb
  }

  this.setupHistoryManager(options)
}

REPLServer.prototype.clearBufferedCommand = function clearBufferedCommand (this: Any): void {
  this[kBufferedCommandSymbol] = ''
}

REPLServer.prototype.close = function close (this: Any): void {
  if (this.terminal && this.historyManager.isFlushing && !this._closingOnFlush) {
    this._closingOnFlush = true
    this.once('flushHistory', () => Reflect.apply((Interface as Any).prototype.close, this, []))

    return
  }
  process.nextTick(() => Reflect.apply((Interface as Any).prototype.close, this, []))
}

REPLServer.prototype.createContext = function (this: Any): Any {
  let context: Any
  if (this.useGlobal) {
    context = globalThis
  } else {
    context = vm.createContext()
    Object.getOwnPropertyNames(globalThis).forEach((name) => {
      // Only set properties that do not already exist as a global builtin.
      if (!globalBuiltins.has(name)) {
        // orivon:locked-global -- the target is a fresh vm context, copied from the page's global, never the page's global itself
        Object.defineProperty(context, name, { ...Object.getOwnPropertyDescriptor(globalThis, name) })
      }
    })
    context.global = context
    const _console = new (Console as Any)(this.output)
    Object.defineProperty(context, 'console', {
      configurable: true,
      writable: true,
      value: _console
    })
  }

  const replRequire = createRequire(moduleFilename)
  const replModule = { id: '<repl>', filename: null, paths: modulePaths.slice(), exports: {}, children: [], loaded: false, parent: parentModule, require: replRequire }
  Object.defineProperty(context, 'module', {
    configurable: true,
    writable: true,
    value: replModule
  })
  Object.defineProperty(context, 'require', {
    configurable: true,
    writable: true,
    value: replRequire
  })

  addBuiltinLibsToObject(context, replRequire)

  return context
}

/** Makes the built-in modules available directly on `object`, loaded when read, as `internal/modules/helpers` does. */
function addBuiltinLibsToObject (object: Any, require: (name: string) => unknown): void {
  const { builtinModules } = Module as Any
  ;(builtinModules as string[]).forEach((name) => {
    // Neither add underscored modules, nor ones that contain slashes (e.g., 'fs/promises') or ones that are already defined.
    if (name[0] === '_' || name.includes('/') || Object.prototype.hasOwnProperty.call(object, name)) {
      return
    }
    // Goals of this mechanism are:
    // - Lazy loading of built-in modules
    // - Having all built-in modules available as non-enumerable properties
    // - Allowing the user to re-assign these variables as if there were no pre-existing globals with the same name.
    const setReal = (val: unknown): void => {
      // Deleting the property before re-assigning it disables the getter/setter mechanism.
      delete object[name]
      object[name] = val
    }

    // orivon:locked-global -- the target is the REPL's context, whose builtin names are configurable and replaceable by the app, as Node's
    Object.defineProperty(object, name, {
      get: () => {
        const lib = require(name)

        try {
          // Override the current getter/setter and set up a new non-enumerable property.
          // orivon:locked-global -- the target is the REPL's context, whose builtin names are configurable and replaceable by the app, as Node's
          Object.defineProperty(object, name, {
            get: () => lib,
            set: setReal,
            configurable: true,
            enumerable: false
          })
        } catch {
          // If the property is no longer configurable, ignore the error.
        }

        return lib
      },
      set: setReal,
      configurable: true,
      enumerable: false
    })
  })
}

REPLServer.prototype.resetContext = function (this: Any): void {
  this.context = this.createContext()
  this.underscoreAssigned = false
  this.underscoreErrAssigned = false
  // TODO(BridgeAR): Deprecate the lines.
  this.lines = []
  this.lines.level = []

  // orivon:locked-global -- the target is the REPL's context, and the descriptor is configurable, as Node's
  Object.defineProperty(this.context, '_', {
    configurable: true,
    get: () => this.last,
    set: (value: unknown) => {
      this.last = value
      if (!this.underscoreAssigned) {
        this.underscoreAssigned = true
        this.output.write('Expression assignment to _ now disabled.\n')
      }
    }
  })

  // orivon:locked-global -- the target is the REPL's context, and the descriptor is configurable, as Node's
  Object.defineProperty(this.context, '_error', {
    configurable: true,
    get: () => this.lastError,
    set: (value: unknown) => {
      this.lastError = value
      if (!this.underscoreErrAssigned) {
        this.underscoreErrAssigned = true
        this.output.write('Expression assignment to _error now disabled.\n')
      }
    }
  })

  // Allow REPL extensions to extend the new context
  this.emit('reset', this.context)
}

REPLServer.prototype.displayPrompt = function (this: Any, preserveCursor?: boolean): void {
  let prompt = this._initialPrompt
  if (this[kBufferedCommandSymbol].length) {
    prompt = (kMultilinePrompt as Any).description
  }

  // Do not overwrite `_initialPrompt` here
  Reflect.apply((Interface as Any).prototype.setPrompt, this, [prompt])
  this.prompt(preserveCursor)
}

// When invoked as an API method, overwrite _initialPrompt
REPLServer.prototype.setPrompt = function setPrompt (this: Any, prompt: string): void {
  this._initialPrompt = prompt
  Reflect.apply((Interface as Any).prototype.setPrompt, this, [prompt])
}

REPLServer.prototype.complete = function (this: Any, ...args: unknown[]): void {
  Reflect.apply(this.completer, this, args)
}

REPLServer.prototype.completeOnEditorMode = completeOnEditorMode

/**
 * Gives a function the `.name` Node has for it. A bundler renames a binding that collides with another module's (`start2`)
 * and a minifier renames every one and drops the name of a function expression nothing reads, but neither touches the
 * value of a property.
 */
function pinName (named: object, name: string): void {
  Object.defineProperty(named, 'name', { value: name, configurable: true })
}

pinName(writer, 'writer')
pinName(REPLServer, 'REPLServer')
pinName(start, 'start')
pinName(REPLServer.prototype.setupHistory, 'setupHistory')
pinName(REPLServer.prototype.clearBufferedCommand, 'clearBufferedCommand')
pinName(REPLServer.prototype.close, 'close')
pinName(REPLServer.prototype.setPrompt, 'setPrompt')

REPLServer.prototype.defineCommand = function (this: Any, keyword: string, cmd: Any): void {
  if (typeof cmd === 'function') {
    cmd = { action: cmd }
  } else if (typeof cmd?.action !== 'function') {
    throw invalidArgType('cmd.action', 'Function', cmd?.action)
  }
  this.commands[keyword] = cmd
}

// TODO(BridgeAR): This should be replaced with acorn to build an AST. The language became more complex and using a simple
// approach like this is not sufficient anymore.
function _memory (this: Any, cmd: string): void {
  const self = this
  self.lines ||= []
  self.lines.level ||= []

  // Save the line so I can do magic later
  if (cmd) {
    const len = self.lines.level.length ? self.lines.level.length - 1 : 0
    self.lines.push(' '.repeat(len) + cmd)
  } else {
    // I don't want to not change the format too much...
    self.lines.push('')
  }

  if (!cmd) {
    self.lines.level = []
    return
  }

  // I need to know "depth." Because I can not tell the difference between a } that closes an object literal and a } that closes
  // a function
  const countMatches = (regex: RegExp, str: string): number => {
    let count = 0
    while (regex.exec(str) !== null) count++
    return count
  }

  // Going down is { and (   e.g. function() {
  // going up is } and )
  const dw: Any = countMatches(/[{(]/g, cmd)
  const up: Any = countMatches(/[})]/g, cmd)
  let depth = dw.length - up.length

  if (depth) {
    (function workIt () {
      if (depth > 0) {
        // Going... down. Push the line#, depth count, and if the line is a function. Since JS only has functional scope I only
        // need to remove "function() {" lines, clearly this will not work for "function()
        // {" but nothing should break, only tab completion for local scope will not work for this function.
        self.lines.level.push({
          line: self.lines.length - 1,
          depth
        })
      } else if (depth < 0) {
        // Going... up.
        const curr = self.lines.level.pop()
        if (curr) {
          const tmp = curr.depth + depth
          if (tmp < 0) {
            // More to go, recurse
            depth += curr.depth
            workIt()
          } else if (tmp > 0) {
            // Remove and push back
            curr.depth += depth
            self.lines.level.push(curr)
          }
        }
      }
    }())
  }
}

/** What `Module` knows of where a `require` in the REPL looks, read once the first REPL is made. */
function setCompletionHost (): void {
  completionHost.extensions = Object.keys((Module as Any)._extensions ?? {})
  completionHost.globalPaths = ((Module as Any).globalPaths ?? []).slice()
  completionHost.paths = modulePaths.slice()
  completionHost.importExtensions = ['.js', '.mjs', '.cjs', '.json', '.node', '.wasm']
}

let libsReady = false
/** The builtin names a completion offers, and what a fresh context has: read the first time a REPL is made or `repl.builtinModules` is, not as the module loads. */
export function ensureLibs (): void {
  if (libsReady) return
  libsReady = true
  const builtinModules = (Module as Any).builtinModules as string[]
  libs.builtin = builtinModules.filter((e) => e[0] !== '_' && !e.startsWith('node:'))
  libs.scheme = libs.builtin.map((lib) => `node:${lib}`)
  for (const lib of ['sea', 'sqlite', 'test', 'test/reporters']) libs.scheme.push(`node:${lib}`)
  setCompletionHost()
  if (canMakeContexts()) {
    try {
      for (const name of (vm as Any).runInNewContext('Object.getOwnPropertyNames(globalThis)') as string[]) globalBuiltins.add(name)
    } catch {
      // A context that cannot run code has no builtins to list.
    }
  }
}

