// Top-level `await` in a REPL line, as Node 24.11.1's `lib/internal/repl/await.js` does it: the line is wrapped in an async
// arrow function, parsed with acorn, and walked with acorn-walk so that a declaration becomes an assignment (its names
// hoisted out of the wrapper so they outlive it), a function declaration is also set on `this`, and the last expression
// statement is returned inside `{ value: ... }`.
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

import { Parser as parser } from 'acorn'
import * as walk from 'acorn-walk'
import { Recoverable } from './utils.js'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

function isTopLevelDeclaration (state: Any): boolean {
  return state.ancestors[state.ancestors.length - 2] === state.body
}

const base: Any = walk.base
const noop = (): void => {}
const visitorsWithoutAncestors: Record<string, (node: Any, state: Any, c: Any) => void> = {
  ClassDeclaration (node, state, c) {
    if (isTopLevelDeclaration(state)) {
      state.prepend(node, `${node.id.name}=`)
      state.hoistedDeclarationStatements.push(`let ${node.id.name as string}; `)
    }

    base.ClassDeclaration(node, state, c)
  },
  ForOfStatement (node, state, c) {
    if (node.await === true) {
      state.containsAwait = true
    }
    base.ForOfStatement(node, state, c)
  },
  FunctionDeclaration (node, state) {
    state.prepend(node, `this.${node.id.name as string} = ${node.id.name as string}; `)
    state.hoistedDeclarationStatements.push(`var ${node.id.name as string}; `)
  },
  FunctionExpression: noop,
  ArrowFunctionExpression: noop,
  MethodDefinition: noop,
  AwaitExpression (node, state, c) {
    state.containsAwait = true
    base.AwaitExpression(node, state, c)
  },
  ReturnStatement (node, state, c) {
    state.containsReturn = true
    base.ReturnStatement(node, state, c)
  },
  VariableDeclaration (node, state, c) {
    const variableKind = node.kind
    const isIterableForDeclaration = ['ForOfStatement', 'ForInStatement'].includes(state.ancestors[state.ancestors.length - 2].type)

    if (variableKind === 'var' || isTopLevelDeclaration(state)) {
      state.replace(
        node.start,
        node.start + variableKind.length + (isIterableForDeclaration ? 1 : 0),
        variableKind === 'var' && isIterableForDeclaration
          ? ''
          : 'void' + (node.declarations.length === 1 ? '' : ' (')
      )

      if (!isIterableForDeclaration) {
        node.declarations.forEach((decl: Any) => {
          state.prepend(decl, '(')
          state.append(decl, decl.init ? ')' : '=undefined)')
        })

        if (node.declarations.length !== 1) {
          state.append(node.declarations[node.declarations.length - 1], ')')
        }
      }

      const variableIdentifiersToHoist: Array<[string, string[]]> = [
        ['var', []],
        ['let', []]
      ]
      function registerVariableDeclarationIdentifiers (node: Any): void {
        switch (node.type) {
          case 'Identifier':
            variableIdentifiersToHoist[variableKind === 'var' ? 0 : 1]![1].push(node.name)
            break
          case 'ObjectPattern':
            node.properties.forEach((property: Any) => {
              registerVariableDeclarationIdentifiers(property.value || property.argument)
            })
            break
          case 'ArrayPattern':
            node.elements.forEach((element: Any) => {
              registerVariableDeclarationIdentifiers(element)
            })
            break
        }
      }

      node.declarations.forEach((decl: Any) => {
        registerVariableDeclarationIdentifiers(decl.id)
      })

      variableIdentifiersToHoist.forEach(({ 0: kind, 1: identifiers }) => {
        if (identifiers.length > 0) {
          state.hoistedDeclarationStatements.push(`${kind} ${identifiers.join(', ')}; `)
        }
      })
    }

    base.VariableDeclaration(node, state, c)
  }
}

const visitors: Record<string, (node: Any, state: Any, c: Any) => void> = {}
for (const nodeType of Object.keys(base)) {
  const callback = visitorsWithoutAncestors[nodeType] || base[nodeType]
  visitors[nodeType] = (node, state, c) => {
    const isNew = node !== state.ancestors[state.ancestors.length - 1]
    if (isNew) {
      state.ancestors.push(node)
    }
    callback(node, state, c)
    if (isNew) {
      state.ancestors.pop()
    }
  }
}

export function processTopLevelAwait (src: string): string | null {
  const wrapPrefix = '(async () => { '
  const wrapped = `${wrapPrefix}${src} })()`
  const wrappedArray = wrapped.split('')
  let root: Any
  try {
    root = parser.parse(wrapped, { ecmaVersion: 'latest' })
  } catch (e: Any) {
    if (String(e.message).startsWith('Unterminated ')) throw new Recoverable(e)
    // If the parse error is before the first "await", then use the execution error. Otherwise we must emit this parse error,
    // making it look like a proper syntax error.
    const awaitPos = src.indexOf('await')
    const errPos = e.pos - wrapPrefix.length
    if (awaitPos > errPos) return null
    // Convert keyword parse errors on await into their original errors when possible.
    if (errPos === awaitPos + 6 && String(e.message).includes('Expecting Unicode escape sequence')) return null
    if (errPos === awaitPos + 7 && String(e.message).includes('Unexpected token')) return null
    const line = e.loc.line
    const column = line === 1 ? e.loc.column - wrapPrefix.length : e.loc.column
    let message = '\n' + src.split('\n', line)[line - 1] + '\n' +
        ' '.repeat(column) +
        '^\n\n' + String(e.message).replace(/ \([^)]+\)/, '')
    // V8 unexpected token errors include the token string.
    if (message.endsWith('Unexpected token')) {
      message += " '" +
        // Wrapper end may cause acorn to report error position after the source
        (src[e.pos - wrapPrefix.length] ?? src[src.length - 1]) +
        "'"
    }
    throw new SyntaxError(message)
  }
  const body = root.body[0].expression.callee.body
  const state = {
    body,
    ancestors: [] as Any[],
    hoistedDeclarationStatements: [] as string[],
    replace (from: number, to: number, str: string) {
      for (let i = from; i < to; i++) {
        wrappedArray[i] = ''
      }
      if (from === to) str += wrappedArray[from]
      wrappedArray[from] = str
    },
    prepend (node: Any, str: string) {
      wrappedArray[node.start] = str + wrappedArray[node.start]
    },
    append (node: Any, str: string) {
      wrappedArray[node.end - 1] += str
    },
    containsAwait: false,
    containsReturn: false
  }

  walk.recursive(body, state, visitors as Any)

  // Do not transform if
  // 1. False alarm: there isn't actually an await expression.
  // 2. There is a top-level return, which is not allowed.
  if (!state.containsAwait || state.containsReturn) {
    return null
  }

  for (let i = body.body.length - 1; i >= 0; i--) {
    const node = body.body[i]
    if (node.type === 'EmptyStatement') continue
    if (node.type === 'ExpressionStatement') {
      // For an expression statement of the form
      // ( expr ) ;
      // ^^^^^^^^^^   // node
      //   ^^^^       // node.expression
      //
      // We do not want the left parenthesis before the `return` keyword; therefore we prepend the `return (` to `node`.
      //
      // On the other hand, we do not want the right parenthesis after the semicolon. Since there can only be more right
      // parentheses between node.expression.end and the semicolon, appending one more to node.expression should be fine.
      //
      // We also create a wrapper object around the result of the expression. Consider an expression of the form
      // `(await x).y`. If we just return this expression from an async function, the caller will await `y`, too, if it
      // evaluates to a Promise. Instead, we return `{ value: ((await x).y) }`, which allows the caller to retrieve the
      // awaited value correctly.
      state.prepend(node.expression, '{ value: (')
      state.prepend(node, 'return ')
      state.append(node.expression, ') }')
    }
    break
  }

  return state.hoistedDeclarationStatements.join('') + wrappedArray.join('')
}
