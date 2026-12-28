// Just enough of the DNS wire form (RFC 1035, EDNS of RFC 6891) to answer a query with an answer someone else made.

export const RCODE = { FORMERR: 1, SERVFAIL: 2, NOTIMP: 4, REFUSED: 5 } as const

const HEADER = 12
const OPT = 41
/** The most a message can be: over TCP its length goes in two bytes. */
export const MOST_MESSAGE = 0xffff
/** What a datagram holds for a client that says nothing of a larger buffer. */
const PLAIN_UDP = 512
/** The buffer this server says it takes, as the resolvers that run today do. */
const OWN_UDP = 1232

export interface Query {
  readonly id: number
  readonly recursion: boolean
  readonly opcode: number
  /** `undefined` where the question cannot be read. */
  readonly question: { readonly name: string, readonly type: number, readonly class: number, readonly bytes: Uint8Array } | undefined
  /** The most bytes a datagram of the answer may hold, and whether the client speaks EDNS. */
  readonly udpLimit: number
  readonly edns: boolean
}

const word = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0)

/** The offset after the name at `at`, or undefined where it runs off the message. */
function afterName (bytes: Uint8Array, at: number): number | undefined {
  while (at < bytes.length) {
    const length = bytes[at] as number
    if (length === 0) return at + 1
    if ((length & 0xc0) === 0xc0) return at + 2 <= bytes.length ? at + 2 : undefined
    at += 1 + length
  }
  return undefined
}

/** The OPT record among what follows the question, as its offset. */
function findOpt (bytes: Uint8Array, at: number, records: number): number | undefined {
  for (let i = 0; i < records; i++) {
    const end = afterName(bytes, at)
    if (end === undefined || end + 10 > bytes.length) return undefined
    if (word(bytes, end) === OPT) return at
    at = end + 10 + word(bytes, end + 8)
  }
  return undefined
}

function questionsEnd (bytes: Uint8Array): number | undefined {
  let at = HEADER
  for (let i = 0; i < word(bytes, 4); i++) {
    const end = afterName(bytes, at)
    if (end === undefined || end + 4 > bytes.length) return undefined
    at = end + 4
  }
  return at
}

/** `undefined` for what is no query at all, which gets no answer. */
export function readQuery (bytes: Uint8Array): Query | undefined {
  if (bytes.length < HEADER || ((bytes[2] as number) & 0x80) !== 0) return undefined
  const head = { id: word(bytes, 0), recursion: ((bytes[2] as number) & 1) !== 0, opcode: ((bytes[2] as number) >> 3) & 15, udpLimit: PLAIN_UDP, edns: false }
  if (word(bytes, 4) !== 1) return { ...head, question: undefined }
  const labels: string[] = []
  let at = HEADER
  for (;;) {
    const length = bytes[at]
    // A question's name has no pointer into what came before it.
    if (length === undefined || length > 63) return { ...head, question: undefined }
    at++
    if (length === 0) break
    labels.push(String.fromCharCode(...bytes.subarray(at, at + length)))
    at += length
  }
  if (at + 4 > bytes.length || at - HEADER > 255) return { ...head, question: undefined }
  const question = { name: labels.join('.'), type: word(bytes, at), class: word(bytes, at + 2), bytes: bytes.slice(HEADER, at + 4) }
  const opt = findOpt(bytes, at + 4, word(bytes, 6) + word(bytes, 8) + word(bytes, 10))
  const size = opt === undefined ? PLAIN_UDP : Math.max(PLAIN_UDP, word(bytes, (afterName(bytes, opt) as number) + 2))
  return { ...head, question, udpLimit: size, edns: opt !== undefined }
}

const optRecord = (): number[] => [0, 0, OPT, OWN_UDP >> 8, OWN_UDP & 0xff, 0, 0, 0, 0, 0, 0]

/** An answer of no records: an error, or a truncated one that the client asks again over TCP. */
export function emptyReply (query: Query, rcode: number, truncated = false): Uint8Array {
  const question = query.question?.bytes ?? new Uint8Array(0)
  const out = [query.id >> 8, query.id & 0xff, 0x80 | (query.opcode << 3) | (truncated ? 2 : 0) | (query.recursion ? 1 : 0), 0x80 | rcode,
    0, question.length > 0 ? 1 : 0, 0, 0, 0, 0, 0, query.edns ? 1 : 0, ...question, ...(query.edns ? optRecord() : [])]
  return Uint8Array.from(out)
}

/** The answer given, made this query's: its number, the recursion it asked for, and EDNS where it speaks it. */
export function replyFrom (query: Query, answer: Uint8Array): Uint8Array {
  const end = answer.length < HEADER ? undefined : questionsEnd(answer)
  if (end === undefined) return emptyReply(query, RCODE.SERVFAIL)
  const records = word(answer, 6) + word(answer, 8) + word(answer, 10)
  const add = query.edns && answer.length + 11 <= MOST_MESSAGE && findOpt(answer, end, records) === undefined
  const out = new Uint8Array(answer.length + (add ? 11 : 0))
  out.set(answer)
  out[0] = query.id >> 8
  out[1] = query.id & 0xff
  out[2] = ((answer[2] as number) & ~1) | 0x80 | (query.recursion ? 1 : 0)
  out[3] = (answer[3] as number) | 0x80
  if (add) {
    out.set(optRecord(), answer.length)
    const count = word(answer, 10) + 1
    out[10] = count >> 8
    out[11] = count & 0xff
  }
  return out
}
