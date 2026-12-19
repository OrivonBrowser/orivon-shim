// A `Dir` read while its other calls are in flight, beside Node's. Node refuses `readSync()` and `closeSync()` only while its
// handle is fetching a batch from the folder, and a read answered from the entries it already holds takes its entry when it is
// called: a read, then a synchronous call, then the read's answer, hand out the entries in the order of the calls. The shim
// holds the listing in memory, so those entries are taken when the call is made and nothing is in flight but the listing of a
// folder a recursive read met (dir-recursive.test.ts). Entries are compared by their place in each side's own listing, since
// Node lists a folder in the order the disk gives and the shim in the order `orivon.fs.readdir` gives.

import { describe, expect, it } from 'vitest'
import { onBothSides, settle } from './support/both-sides.js'

const FILES = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [`d/${name}`, '']))

type Entry = { name: string } | null | undefined

describe('a Dir that holds entries it has already read', () => {
  it('hands them out in the order of the calls, answers readSync and closeSync at once, and closes with a read pending', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const open = async (): Promise<any> => await side.promises.opendir(side.path('d'))
      const order: string[] = []
      const listing = await open()
      for (let entry = await listing.read(); entry !== null; entry = await listing.read()) order.push(entry.name)
      await listing.close()
      const at = (entry: Entry): number | null | undefined => entry === undefined || entry === null ? entry : order.indexOf(entry.name)
      const sync = (dir: any): unknown => { try { return at(dir.readSync()) } catch (error) { return (error as { code: string }).code } }
      const closeSync = (dir: any): unknown => { try { dir.closeSync(); return 'closed' } catch (error) { return (error as { code: string }).code } }
      const outcomes: Record<string, unknown> = {}

      let dir = await open()
      let first = at(await dir.read())
      let pending = dir.read()
      outcomes.readThenSyncThenAnswer = [first, sync(dir), at(await pending)]
      outcomes.closeSyncAfterwards = closeSync(dir)
      outcomes.readAfterClose = await settle(async () => await dir.read())

      dir = await open()
      first = at(await dir.read())
      const [one, two] = [dir.read(), dir.read()]
      outcomes.twoReadsThenSync = [first, sync(dir), at(await one), at(await two)]
      await dir.close()

      dir = await open()
      await dir.read()
      pending = dir.read()
      outcomes.closeSyncWithAReadPending = [closeSync(dir), at(await pending)]
      outcomes.readAfterThat = await settle(async () => await dir.read())
      outcomes.readSyncAfterThat = await settle(() => dir.readSync())

      dir = await open()
      await dir.read()
      pending = dir.read()
      const closing = dir.close()
      outcomes.closeAsked = [at(await pending), await closing]
      outcomes.closeAskedAgain = await settle(async () => await dir.close())

      dir = await open()
      await dir.read()
      const callbacks: unknown[] = []
      dir.read((error: unknown, entry: Entry) => { callbacks.push([error, at(entry)]) })
      const syncAnswer = sync(dir)
      await new Promise((resolve) => setTimeout(resolve, 30))
      outcomes.callbackThenSync = [syncAnswer, callbacks]
      await dir.close()

      dir = await open()
      const closed = dir.close()
      outcomes.closeThenRead = [await settle(async () => await dir.read()), await closed]

      return outcomes
    })
    expect(node.readThenSyncThenAnswer).toEqual([0, 2, 1])
    expect(node.closeSyncAfterwards).toBe('closed')
    expect(node.twoReadsThenSync).toEqual([0, 3, 1, 2])
    expect(node.closeSyncWithAReadPending).toEqual(['closed', 1])
    expect(node.callbackThenSync).toEqual([2, [[null, 1]]])
    for (const name of Object.keys(node)) expect.soft(shim[name], name).toEqual(node[name])
  })
})
