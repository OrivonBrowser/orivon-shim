// A child_process child is a pending resource of its realm: `process.getActiveResourcesInfo()` and `_getActiveHandles()`
// list it as a ProcessWrap from the moment it is given a pid until it ends.

import { afterEach, describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { registerChild, releaseChild } from '../pids.js'

const SLOT = Symbol.for('orivon.process.resources')
const realm = globalThis as unknown as Record<symbol, unknown>

afterEach(() => { delete realm[SLOT] })

function installOnRealm (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  realm[SLOT] = (target as unknown as Record<symbol, unknown>)[SLOT]
  return (target as GlobalsTarget & { process: ShimProcess }).process
}

describe('a child process among the realm\'s pending resources', () => {
  it('is listed as a ProcessWrap from its pid to its end', () => {
    const process = installOnRealm()
    const child = { kill: () => true }
    const pid = registerChild(child)
    expect(process.getActiveResourcesInfo()).toEqual(['ProcessWrap'])
    expect(process._getActiveHandles()).toEqual([child])
    expect(process._getActiveRequests()).toEqual([])
    releaseChild(pid)
    expect(process.getActiveResourcesInfo()).toEqual([])
    expect(process._getActiveHandles()).toEqual([])
  })

  it('lists each child once, and releasing one leaves the others', () => {
    const process = installOnRealm()
    const first = { kill: () => true }
    const second = { kill: () => true }
    const firstPid = registerChild(first)
    registerChild(second)
    expect(process.getActiveResourcesInfo()).toEqual(['ProcessWrap', 'ProcessWrap'])
    releaseChild(firstPid)
    releaseChild(firstPid)
    expect(process._getActiveHandles()).toEqual([second])
  })

  it('needs no registry: a realm that did not install process hands out pids all the same', () => {
    const pid = registerChild({ kill: () => true })
    expect(pid).toBeGreaterThanOrEqual(2)
    releaseChild(pid)
    releaseChild(undefined)
  })
})
