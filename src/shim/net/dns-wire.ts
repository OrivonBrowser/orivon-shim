/// <reference path="./dns-packet.d.ts" />
// Reads a DNS message with `dns-packet`, one record at a time, after checking where each record ends. Its own `decode`
// trusts the counts and lengths a message states: a record that runs past the end leaves it a position that is no
// number, from which it reads the message over and over.

import dnsPacket from 'dns-packet'
import type { Packet } from 'dns-packet'
import { Buffer } from 'buffer'

const HEADER_BYTES = 12
/** The least a question and a record take: a root name, then the fixed fields. */
const QUESTION_BYTES = 5
const RECORD_BYTES = 11

function malformed (): never {
  throw new Error('not a DNS message')
}

/** The offset after the name at `at`: its labels, to a zero length or a pointer. */
function afterName (message: Buffer, at: number): number {
  for (;;) {
    const length = message[at]
    if (length === undefined) return malformed()
    if (length === 0) return at + 1
    if ((length & 0xc0) === 0xc0) return at + 2
    if ((length & 0xc0) !== 0) return malformed()
    at += 1 + length
  }
}

/** The offset after the record at `at`, which the message holds whole. */
function afterRecord (message: Buffer, at: number): number {
  const fields = afterName(message, at)
  if (fields + 10 > message.length) return malformed()
  const end = fields + 10 + message.readUInt16BE(fields + 8)
  return end > message.length ? malformed() : end
}

/**
 * `view` with its two-byte reads counted against `work`. `dns-packet` follows a name pointer with one, and nothing else
 * bounds how many pointers may lead to pointers, for each of as many names as the message holds.
 */
function counted (view: Buffer, work: { left: number }): Buffer {
  const read = view.readUInt16BE
  view.readUInt16BE = (offset?: number): number => --work.left < 0 ? malformed() : read.call(view, offset as number)
  return view
}

/** The message `dns-packet` reads, at a cost bounded by its length; throws when it is no whole message. */
export function decodeMessage (message: Buffer): Packet {
  if (message.length < HEADER_BYTES) return malformed()
  const [questions, ...records] = [4, 6, 8, 10].map((at) => message.readUInt16BE(at)) as [number, number, number, number]
  const stated = questions * QUESTION_BYTES + records.reduce((sum, count) => sum + count, 0) * RECORD_BYTES
  if (stated > message.length - HEADER_BYTES) return malformed()
  const header = Buffer.from(message.subarray(0, HEADER_BYTES))
  header.fill(0, 4)
  const packet = dnsPacket.decode(header)
  let at = HEADER_BYTES
  // Twice the length: past what the fields and the names of any message that was compressed take.
  const work = { left: 2 * message.length }
  const asked = counted(message.subarray(0), work)
  for (let i = 0; i < questions; i++) {
    packet.questions.push(dnsPacket.question.decode(asked, at))
    at += dnsPacket.question.decode.bytes
  }
  const sections = [packet.answers, packet.authorities, packet.additionals]
  records.forEach((count, section) => {
    for (let i = 0; i < count; i++) {
      const end = afterRecord(message, at)
      // Cut at the record's end, so that nothing in it is read from the next one or from nowhere.
      sections[section]!.push(dnsPacket.answer.decode(counted(message.subarray(0, end), work), at))
      at = end
    }
  })
  return packet
}
