// The dot commands of the REPL, as Node 24.11.1's `lib/repl.js` defines them in `defineDefaultCommands`: `.break`, `.clear`,
// `.exit`, `.help`, `.save`, `.load` and, on a terminal, `.editor`, with the editor mode they and the key handler share.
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

import { readFileSync, statSync, writeFileSync } from 'fs'
import { Interface } from 'readline'
import { kLoadingSymbol } from './utils.js'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Node's `ERR_MISSING_ARGS('file')`, which `.save` and `.load` throw for no file name and tell apart from any other failure. */
class MissingArgs extends TypeError {
  declare code: string

  constructor (name: string) {
    super(`The "${name}" argument must be specified`)
    this.code = 'ERR_MISSING_ARGS'
  }
}

export function _turnOnEditorMode (repl: Any): void {
  repl.editorMode = true
  Reflect.apply((Interface as Any).prototype.setPrompt, repl, [''])
}

export function _turnOffEditorMode (repl: Any): void {
  repl.editorMode = false
  repl.setPrompt(repl._initialPrompt)
}

export function defineDefaultCommands (repl: Any): void {
  repl.defineCommand('break', {
    help: 'Sometimes you get stuck, this gets you out',
    action: function (this: Any) {
      this.clearBufferedCommand()
      this.displayPrompt()
    }
  })

  let clearMessage
  if (repl.useGlobal) {
    clearMessage = 'Alias for .break'
  } else {
    clearMessage = 'Break, and also clear the local context'
  }
  repl.defineCommand('clear', {
    help: clearMessage,
    action: function (this: Any) {
      this.clearBufferedCommand()
      if (!this.useGlobal) {
        this.output.write('Clearing context...\n')
        this.resetContext()
      }
      this.displayPrompt()
    }
  })

  repl.defineCommand('exit', {
    help: 'Exit the REPL',
    action: function (this: Any) {
      this.close()
    }
  })

  repl.defineCommand('help', {
    help: 'Print this help message',
    action: function (this: Any) {
      const names = Object.keys(this.commands).sort()
      const longestNameLength = Math.max(...names.map((name) => name.length))
      names.forEach((name) => {
        const cmd = this.commands[name]
        const spaces = ' '.repeat(longestNameLength - name.length + 3)
        const line = `.${name}${cmd.help ? spaces + cmd.help : ''}\n`
        this.output.write(line)
      })
      this.output.write('\nPress Ctrl+C to abort current expression, Ctrl+D to exit the REPL\n')
      this.displayPrompt()
    }
  })

  repl.defineCommand('save', {
    help: 'Save all evaluated commands in this REPL session to a file',
    action: function (this: Any, file: string) {
      try {
        if (file === '') {
          throw new MissingArgs('file')
        }
        writeFileSync(file, (this.lines as string[]).join('\n'))
        this.output.write(`Session saved to: ${file}\n`)
      } catch (error) {
        if (error instanceof MissingArgs) {
          this.output.write(`${error.message}\n`)
        } else {
          this.output.write(`Failed to save: ${file}\n`)
        }
      }
      this.displayPrompt()
    }
  })

  repl.defineCommand('load', {
    help: 'Load JS from a file into the REPL session',
    action: function (this: Any, file: string) {
      try {
        if (file === '') {
          throw new MissingArgs('file')
        }
        const stats = statSync(file)
        if (stats?.isFile()) {
          _turnOnEditorMode(this)
          this[kLoadingSymbol] = true
          const data = readFileSync(file, 'utf8')
          this.write(data)
          this[kLoadingSymbol] = false
          _turnOffEditorMode(this)
          this.write('\n')
        } else {
          this.output.write(`Failed to load: ${file} is not a valid file\n`)
        }
      } catch (error) {
        if (error instanceof MissingArgs) {
          this.output.write(`${error.message}\n`)
        } else {
          this.output.write(`Failed to load: ${file}\n`)
        }
      }
      this.displayPrompt()
    }
  })
  if (repl.terminal) {
    repl.defineCommand('editor', {
      help: 'Enter editor mode',
      action (this: Any) {
        _turnOnEditorMode(this)
        this.output.write('// Entering editor mode (Ctrl+D to finish, Ctrl+C to cancel)\n')
      }
    })
  }
}
