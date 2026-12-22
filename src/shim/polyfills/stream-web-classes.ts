// `stream/web` module target (module-map.ts): the page's own WHATWG stream classes, as `globalThis` holds them where the
// module is evaluated, so `new ReadableStream() instanceof require('stream/web').ReadableStream` holds and a stream
// built either way is the same stream. They are not Node's classes: an error they throw carries no `code`, and what the
// engine accepts decides the rest (`CompressionStream`'s formats, `ReadableStream.from`). A name the engine lacks is a
// function that refuses by name.

import { refuseShim } from '../errors.js'
import { refusingExport } from '../generated-refusal.js'

const engine = globalThis as unknown as Record<string, unknown>

function engineClass<T> (name: string): T {
  const found = engine[name]
  if (typeof found === 'function') return found as T
  return refusingExport(name, (member) => refuseShim(`stream/web.${member}`, 'not-applicable', `stream/web.${member} is not a class of this engine, which Node's stream/web has.`)) as T
}

export const ReadableStream = engineClass<typeof globalThis.ReadableStream>('ReadableStream')
export const ReadableStreamDefaultReader = engineClass<typeof globalThis.ReadableStreamDefaultReader>('ReadableStreamDefaultReader')
export const ReadableStreamBYOBReader = engineClass<typeof globalThis.ReadableStreamBYOBReader>('ReadableStreamBYOBReader')
export const ReadableStreamBYOBRequest = engineClass<typeof globalThis.ReadableStreamBYOBRequest>('ReadableStreamBYOBRequest')
export const ReadableByteStreamController = engineClass<typeof globalThis.ReadableByteStreamController>('ReadableByteStreamController')
export const ReadableStreamDefaultController = engineClass<typeof globalThis.ReadableStreamDefaultController>('ReadableStreamDefaultController')
export const TransformStream = engineClass<typeof globalThis.TransformStream>('TransformStream')
export const TransformStreamDefaultController = engineClass<typeof globalThis.TransformStreamDefaultController>('TransformStreamDefaultController')
export const WritableStream = engineClass<typeof globalThis.WritableStream>('WritableStream')
export const WritableStreamDefaultWriter = engineClass<typeof globalThis.WritableStreamDefaultWriter>('WritableStreamDefaultWriter')
export const WritableStreamDefaultController = engineClass<typeof globalThis.WritableStreamDefaultController>('WritableStreamDefaultController')
export const ByteLengthQueuingStrategy = engineClass<typeof globalThis.ByteLengthQueuingStrategy>('ByteLengthQueuingStrategy')
export const CountQueuingStrategy = engineClass<typeof globalThis.CountQueuingStrategy>('CountQueuingStrategy')
export const TextEncoderStream = engineClass<typeof globalThis.TextEncoderStream>('TextEncoderStream')
export const TextDecoderStream = engineClass<typeof globalThis.TextDecoderStream>('TextDecoderStream')
export const CompressionStream = engineClass<typeof globalThis.CompressionStream>('CompressionStream')
export const DecompressionStream = engineClass<typeof globalThis.DecompressionStream>('DecompressionStream')

export default {
  ReadableStream, ReadableStreamDefaultReader, ReadableStreamBYOBReader, ReadableStreamBYOBRequest, ReadableByteStreamController,
  ReadableStreamDefaultController, TransformStream, TransformStreamDefaultController, WritableStream, WritableStreamDefaultWriter,
  WritableStreamDefaultController, ByteLengthQueuingStrategy, CountQueuingStrategy, TextEncoderStream, TextDecoderStream,
  CompressionStream, DecompressionStream
}
