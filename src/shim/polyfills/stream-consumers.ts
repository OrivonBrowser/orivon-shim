// `stream/consumers` module target (module-map.ts): Node 24.11.1's own `lib/stream/consumers.js`, reading any async
// iterable (a Readable, an async generator, a Web ReadableStream) to its end. `blob` is the page's Blob, `text` a streaming
// TextDecoder, so a character cut between two chunks is whole in the result, and `buffer` is the shim's Buffer.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { pinNames } from '../pin-names.js'

type Source = AsyncIterable<unknown> | ReadableStream

/** What a TextDecoder takes, as Node's checks it: Node's message names no received value. */
function checkInput (chunk: unknown): asserts chunk is ArrayBuffer | ArrayBufferView {
  if (chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk) || (typeof SharedArrayBuffer === 'function' && chunk instanceof SharedArrayBuffer)) return
  throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "input" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.')
}

export async function blob (stream: Source): Promise<Blob> {
  const chunks: BlobPart[] = []
  for await (const chunk of stream as AsyncIterable<BlobPart>) chunks.push(chunk)
  return new Blob(chunks)
}

export async function arrayBuffer (stream: Source): Promise<ArrayBuffer> {
  const whole = await blob(stream)
  return await whole.arrayBuffer()
}

export async function buffer (stream: Source): Promise<Buffer> {
  return Buffer.from(await arrayBuffer(stream))
}

export async function text (stream: Source): Promise<string> {
  const decoder = new TextDecoder()
  let result = ''
  for await (const chunk of stream as AsyncIterable<unknown>) {
    if (typeof chunk === 'string') {
      result += chunk
    } else {
      checkInput(chunk)
      result += decoder.decode(chunk, { stream: true })
    }
  }
  // Flushes the streaming decoder, so an incomplete multi-byte character at the end becomes U+FFFD.
  result += decoder.decode(undefined, { stream: false })
  return result
}

export async function json (stream: Source): Promise<unknown> {
  return JSON.parse(await text(stream))
}

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ arrayBuffer, blob, buffer, text, json }, {
  arrayBuffer: 'arrayBuffer',
  blob: 'blob',
  buffer: 'buffer',
  json: 'json',
  text: 'text'
})
