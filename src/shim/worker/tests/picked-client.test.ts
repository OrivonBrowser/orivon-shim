// What a kernel in a Worker is given for `orivon.fs`: the app's own files with all a newer browser offers, and the page's picks.

import { describe, expect, it } from 'vitest'
import type { StoreFs } from '../../fs/link-store.js'
import { listKinds, removeFolder } from '../../wasix/kernel/browser-members.js'
import { createPickedChannel } from '../picked-client.js'
import { answeringPicks } from '../picked-link.js'
import { PICKED_KEY, type PickedCall } from '../picked-protocol.js'
import type { FromWorker, WorkerLike } from '../protocol.js'

function given (more: object = {}): { fs: StoreFs, asked: string[], posted: PickedCall[] } {
  const asked: string[] = []
  const posted: PickedCall[] = []
  const own = {
    readdir: async (path: string, options?: { kinds?: boolean }) => {
      asked.push(`readdir ${path} ${String(options?.kinds)}`)
      return options?.kinds === true ? [{ name: 'sub', isFile: false, isDirectory: true }] : ['sub']
    },
    ...more
  }
  const channel = createPickedChannel((message) => {
    posted.push(message)
    channel.receive({ type: 'kernel-pick-reply', id: message.id, value: ['a'] } as unknown as { type: string })
  })
  return { fs: channel.fs(own as unknown as StoreFs), asked, posted }
}

describe("a kernel's files in a Worker", () => {
  it('lists the app\'s folder with what each name is, in one call', async () => {
    const { fs, asked } = given()
    expect((await listKinds(fs, 'd')).kinds?.get('sub')).toEqual({ name: 'sub', isFile: false, isDirectory: true })
    expect(asked).toEqual(['readdir d true'])
  })

  it('lists a picked folder by its names', async () => {
    const { fs, posted } = given()
    expect(await listKinds(fs, `${PICKED_KEY}/1`)).toEqual({ names: ['a'] })
    expect(posted.map(({ op }) => op)).toEqual(['readdir'])
  })

  it('asks past the other channel for picks, which a Node child uses on the same messages', async () => {
    const inner: WorkerLike = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
    const heard: string[] = []
    answeringPicks(inner, () => ({ fs: {} })).onmessage = (event) => { heard.push(event.data.type) }
    const channel = createPickedChannel((message) => { inner.onmessage?.({ data: message } as MessageEvent<FromWorker>) })
    void channel.fs({} as StoreFs).stat(`${PICKED_KEY}/1/a`)
    expect(heard).toEqual(['kernel-pick'])
  })

  it('removes a folder of the app\'s in one step, a picked one not, and none where the browser cannot', async () => {
    const removed: string[] = []
    const { fs, posted } = given({ rmdir: async (path: string) => { removed.push(path) } })
    expect([await removeFolder(fs, 'd'), await removeFolder(fs, `${PICKED_KEY}/1/d`)]).toEqual([true, false])
    expect(removed).toEqual(['d'])
    expect(posted).toEqual([])
    expect(await removeFolder(given().fs, 'd')).toBe(false)
  })
})
