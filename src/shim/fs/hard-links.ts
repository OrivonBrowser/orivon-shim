// link, linkSync and fs.promises.link over the link store: what Node checks before it asks the file system, then the change
// itself (link-changes.ts's `linking`), which holds the store's token, so of any number of calls for one new name one makes
// it and the others fail `EEXIST`.

import { callbackArgument, validatedPath } from './argument-checks.js'
import { confine, confineSync, fsError, pathText, type NodeFsError, type PathLike } from './paths.js'
import { ancestorOf } from './ancestors.js'
import { isRootPath } from './root.js'
import { keyOf } from './links.js'
import { changeFor, changeForSync, refusal } from './names.js'
import { announce } from './notices.js'
import { pickedTarget } from './picked.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { fromEventLoop } from '../uncaught.js'
import type { NodeCallback } from './handle.js'

const API = 'fs.linkSync'

const otherDevice = (from: string, to: string): NodeFsError => fsError('EXDEV', 'cross-device link not permitted', 'link', from, to)

const callOf = (from: string, to: string): { syscall: string, path: string, dest: string } => ({ syscall: 'link', path: from, dest: to })

/** The two paths as text, neither of them a picked one: a pick is not on the volume of the app's files. */
function linkedPaths (existingPath: PathLike, newPath: PathLike): { readonly from: string, readonly to: string } {
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  const [from, to] = [pathText(existingPath), pathText(newPath)]
  if (resolvePickedPath(from) !== undefined || resolvePickedPath(to) !== undefined) {
    pickedTarget(existingPath, 'link')
    throw otherDevice(from, to)
  }
  return { from, to }
}

/** The answer of a link whose source or new name is a folder at or above the app's root, which the store never sees. */
function assertBelowRoot (source: string, target: string, from: string, to: string): void {
  if (isRootPath(target)) throw refusal('EEXIST', callOf(from, to))
  if (isRootPath(source)) throw refusal('EPERM', callOf(from, to))
}

export async function doLink (existingPath: PathLike, newPath: PathLike): Promise<void> {
  const { from, to } = linkedPaths(existingPath, newPath)
  const source = ancestorOf(from) === undefined ? await confine(existingPath, 'link', false) : '.'
  const target = ancestorOf(to) === undefined ? await confine(newPath, 'link', false) : '.'
  assertBelowRoot(source, target, from, to)
  await changeFor(callOf(from, to), ['linking', keyOf(source), keyOf(target)])
  announce(target, 'rename')
}

export function link (existingPath: PathLike, newPath: PathLike, callback: NodeCallback<void>): void {
  const done = callbackArgument<NodeCallback<void>>(callback)
  validatedPath(existingPath, 'existingPath')
  validatedPath(newPath, 'newPath')
  doLink(existingPath, newPath).then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/** `doLink`, blocking. */
export function linkSync (existingPath: PathLike, newPath: PathLike): void {
  const { from, to } = linkedPaths(existingPath, newPath)
  const source = ancestorOf(from) === undefined ? confineSync(existingPath, 'link', API, false) : '.'
  const target = ancestorOf(to) === undefined ? confineSync(newPath, 'link', API, false) : '.'
  assertBelowRoot(source, target, from, to)
  changeForSync(API, callOf(from, to), ['linking', keyOf(source), keyOf(target)])
  announce(target, 'rename')
}
