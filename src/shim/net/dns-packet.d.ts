// Types for `dns-packet`, which ships none: the decoded form of a message and the functions that read and write one.
// A record's `data` is typed by the record types below; a reader that knows the type of a record narrows it.

declare module 'dns-packet' {
  import type { Buffer } from 'node:buffer'

  /** A question: the name asked, and the record type (`A`, `MX`, ...) in its text form. */
  export interface Question {
    name: string
    type: string
    class?: string
  }

  /** An answer, authority or additional record as `decode` gives it. */
  export interface Answer {
    name: string
    type: string
    class: string
    ttl: number
    flush: boolean
    data: unknown
  }

  /** What `decode` returns for a message. `flags` holds the header's flag bits, rcode included, as one number. */
  export interface Packet {
    id: number
    type: 'query' | 'response'
    flags: number
    flag_qr: boolean
    opcode: string
    flag_aa: boolean
    flag_tc: boolean
    flag_rd: boolean
    flag_ra: boolean
    flag_z: boolean
    flag_ad: boolean
    flag_cd: boolean
    rcode: string
    questions: Question[]
    answers: Answer[]
    authorities: Answer[]
    additionals: Answer[]
  }

  /** A record `encode` takes: `data` is the shape of its type. */
  export interface EncodableAnswer {
    name: string
    type: string
    class?: string
    ttl?: number
    flush?: boolean
    data?: unknown
    [field: string]: unknown
  }

  /** A message `encode` takes. */
  export interface EncodablePacket {
    id?: number
    type?: 'query' | 'response'
    flags?: number
    questions?: Question[]
    answers?: EncodableAnswer[]
    authorities?: EncodableAnswer[]
    additionals?: EncodableAnswer[]
  }

  /** The `data` of the record types the DNS client reads. */
  export interface MxData { preference: number, exchange: string }
  export interface SrvData { priority: number, weight: number, port: number, target: string }
  export interface SoaData { mname: string, rname: string, serial: number, refresh: number, retry: number, expire: number, minimum: number }
  export interface CaaData { flags: number, tag: string, value: string, issuerCritical: boolean }
  export interface NaptrData { order: number, preference: number, flags: string, services: string, regexp: string, replacement: string }
  export interface TlsaData { usage: number, selector: number, matchingType: number, certificate: Buffer }

  /** A reader of one entry: `bytes` is how many the last call read. */
  export type EntryDecoder<T> = ((buf: Uint8Array, offset: number) => T) & { bytes: number }

  const dnsPacket: {
    question: { decode: EntryDecoder<Question> }
    answer: { decode: EntryDecoder<Answer> }
    encode: (packet: EncodablePacket, buf?: Uint8Array, offset?: number) => Buffer
    decode: (buf: Uint8Array, offset?: number) => Packet
    /** The message behind a two-byte length, as a TCP stream carries it. */
    streamEncode: (packet: EncodablePacket) => Buffer
    /** The message at the front of a TCP stream's bytes, or `null` while they hold less than the length they announce. */
    streamDecode: (buf: Uint8Array) => Packet | null
    encodingLength: (packet: EncodablePacket) => number
    readonly RECURSION_DESIRED: number
    readonly RECURSION_AVAILABLE: number
    readonly TRUNCATED_RESPONSE: number
    readonly AUTHORITATIVE_ANSWER: number
    readonly AUTHENTIC_DATA: number
    readonly CHECKING_DISABLED: number
    readonly DNSSEC_OK: number
  }
  export default dnsPacket
}
