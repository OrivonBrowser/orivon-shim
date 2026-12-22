// The class `require('buffer').Buffer` is, with Node 24's call form: `Buffer(...)` and `new Buffer(...)` warn DEP0005 and
// answer through `Buffer.alloc` and `Buffer.from`. The `buffer` package writes its call form inside its own function, so
// the class is a function of this module that carries the package's prototype and statics: what either makes is an
// instance of both. One is made for each package class, and every copy of this module in a realm answers with it.
//
// The call form follows Node.js's lib/buffer.js, MIT licence, Copyright Joyent, Inc. and other Node contributors.

import { invalidArgType } from './buffer-errors.js'
import type { BufferClassLike } from './buffer-node.js'

const NODE_CLASS = Symbol.for('orivon.node-buffer-class')

/** What a function has of its own, which is no static of the class: `arguments` and `caller` are a sloppy function's. */
const FUNCTION_OWN = new Set(['length', 'name', 'prototype', 'arguments', 'caller'])

const DEPRECATION = 'Buffer() is deprecated due to security and usability issues. Please use the Buffer.alloc(), Buffer.allocUnsafe(), or Buffer.from() methods instead.'

let warned = false

/**
 * Node warns once, and not for a call made from a dependency. A dependency is told by the `node_modules` in the path of the
 * caller's stack frame, which one bundle of everything does not keep: there the first call warns.
 */
function warnCallForm (): void {
  if (warned) return
  const emit = (globalThis as { process?: { emitWarning?: (warning: string, type: string, code: string) => void } }).process?.emitWarning
  if (typeof emit !== 'function') return
  // The stack is: the message, this function, `Buffer`, its caller.
  if ((new Error().stack?.split('\n')[3] ?? '').includes('/node_modules/')) return
  warned = true
  emit(DEPRECATION, 'DeprecationWarning', 'DEP0005')
}

/** The class with Node's call form that stands for `PackageClass`, made on the first call. */
export function nodeBufferClass (PackageClass: BufferClassLike): BufferClassLike {
  const known = (PackageClass as unknown as Record<symbol, BufferClassLike | undefined>)[NODE_CLASS]
  if (known !== undefined) return known

  const NodeClass = function Buffer (arg: unknown, encodingOrOffset: unknown, length: unknown): unknown {
    warnCallForm()
    if (typeof arg === 'number') {
      if (typeof encodingOrOffset === 'string') throw invalidArgType('string', ['string'], arg)
      return (NodeClass as unknown as BufferClassLike).alloc(arg)
    }
    return (NodeClass as unknown as BufferClassLike).from(arg, encodingOrOffset, length)
  } as unknown as BufferClassLike

  const statics = Object.getOwnPropertyDescriptors(PackageClass)
  for (const key of FUNCTION_OWN) delete statics[key]
  // orivon:locked-global -- the class this function builds, given the statics of the `buffer` package's class; no page global
  Object.defineProperties(NodeClass, statics)
  Object.setPrototypeOf(NodeClass, Object.getPrototypeOf(PackageClass) as object)
  NodeClass.prototype = PackageClass.prototype
  // orivon:locked-global -- the prototype of the `buffer` package's class, whose `constructor` keeps the attributes it has; no page global
  Object.defineProperty(PackageClass.prototype, 'constructor', { value: NodeClass })
  // A bundle renames a function whose name another module of it holds.
  Object.defineProperty(NodeClass, 'name', { value: 'Buffer', configurable: true })
  for (const holder of [PackageClass, NodeClass]) {
    // orivon:locked-global -- a registry symbol on two classes, which every copy of this module reads; no page global
    Object.defineProperty(holder, NODE_CLASS, { value: NodeClass, configurable: true })
  }
  return NodeClass
}

/** Copies the statics of `NodeClass` to the class it stands for, so code that took that one before it has them too. */
export function mirrorStatics (NodeClass: BufferClassLike, PackageClass: BufferClassLike): void {
  for (const key of Object.getOwnPropertyNames(NodeClass)) {
    if (!FUNCTION_OWN.has(key)) PackageClass[key] = NodeClass[key]
  }
}
