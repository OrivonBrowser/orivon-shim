// A live object of each class an export hands out rather than names: a `net.request` and its answer, a download, a
// utility process and an image.

import * as stream from 'node:stream'
import { DownloadItem } from '../../download-item.js'
import { classesOf, createRequest, type Streams } from '../../net-request.js'
import { UtilityProcess } from '../../utility-process.js'

const STREAMS: Streams = { Writable: stream.Writable, Readable: stream.Readable, Buffer }

export function clientRequest (): any {
  return createRequest({ streams: () => STREAMS, network: () => { throw new Error('not sent') } }, 'http://site.test/')
}

export function incomingMessage (): any {
  return new (classesOf(STREAMS).Message)({ status: 200, statusText: 'OK', httpVersion: '1.1', raw: ['x-a', '1'] }, null)
}

/** A download as it is handed over, before any byte. */
export function downloadItem (): DownloadItem {
  return new DownloadItem({
    url: 'http://site.test/file', chain: ['http://site.test/file'], filename: 'file', mime: '', disposition: '', etag: '', modified: '',
    total: 0, received: 0, rate: 0, started: 0, ended: 0, gesture: false, initiator: '', state: 'progressing', paused: false, savePath: '',
    dialog: undefined, stop: new AbortController(), wake: () => {}
  })
}

/** A utility process whose Worker is never started. */
export function utilityChild (): UtilityProcess {
  const start = { stdout: 'pipe', stderr: 'pipe', name: 'process' } as never
  return new UtilityProcess(start, (_, events) => {
    events.spawn(1)
    return { stdout: {}, stderr: {}, postMessage: () => {}, kill: () => {} }
  }, { report: () => {}, gone: () => {} })
}

/** By the export and the name of the class in a support row's member (`net.ClientRequest.abort`). */
export const HANDED: Readonly<Record<string, () => unknown>> = {
  'net.ClientRequest': clientRequest,
  'net.IncomingMessage': incomingMessage,
  'session.DownloadItem': downloadItem
}
