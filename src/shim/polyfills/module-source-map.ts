// Node 24.11.1's `module.SourceMap` (lib/internal/source_map/source_map.js): a Source Map V3 payload parsed into
// sorted mappings, with `findEntry` and `findOrigin` over them. Node's primordials are written as the methods they call
// (a call on `String.prototype.charAt` keeps the engine's own message for a `mappings` that is not text), and its
// internal validator as this package's argument error, so every answer and every error is Node's.
//
// This file is a modified version of:
// https://cs.chromium.org/chromium/src/v8/tools/SourceMap.js?rcl=dd10454c1d
// from the V8 codebase. Logic specific to WebInspector is removed and linting
// is made to match the Node.js style guide.
//
// Copyright 2013 the V8 project authors. All rights reserved.
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are
// met:
//
//     * Redistributions of source code must retain the above copyright
//       notice, this list of conditions and the following disclaimer.
//     * Redistributions in binary form must reproduce the above
//       copyright notice, this list of conditions and the following
//       disclaimer in the documentation and/or other materials provided
//       with the distribution.
//     * Neither the name of Google Inc. nor the names of its
//       contributors may be used to endorse or promote products derived
//       from this software without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
// "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
// LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
// A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
// OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
// LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
// DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
// THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
// (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
//
// This is a copy from blink dev tools, see:
// http://src.chromium.org/viewvc/blink/trunk/Source/devtools/front_end/SourceMap.js
// revision: 153407
//
// Copyright (C) 2012 Google Inc. All rights reserved.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are
// met:
//
//     * Redistributions of source code must retain the above copyright
// notice, this list of conditions and the following disclaimer.
//     * Redistributions in binary form must reproduce the above
// copyright notice, this list of conditions and the following disclaimer
// in the documentation and/or other materials provided with the
// distribution.
//     * Neither the name of Google Inc. nor the names of its
// contributors may be used to endorse or promote products derived from
// this software without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
// "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
// LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
// A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
// OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
// LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
// DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
// THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
// (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
//
// Node.js itself is MIT licensed:
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { invalidArgType } from '../arg-errors.js'

/** What Source Map V3 names a map: only the fields the parser reads are typed, and any other key travels with the payload. */
export interface SourceMapPayload {
  version?: number
  file?: string
  sourceRoot?: string
  sources?: string[]
  sourcesContent?: Array<string | null>
  names?: string[]
  mappings?: string
  sections?: Array<{ offset: { line: number, column: number }, map: SourceMapPayload }>
  [key: string]: unknown
}

/** What `findEntry` answers: every field when a mapping holds the position, none otherwise. */
export interface SourceMapEntry {
  generatedLine?: number
  generatedColumn?: number
  originalSource?: string | undefined
  originalLine?: number | undefined
  originalColumn?: number | undefined
  name?: string | undefined
}

/** What `findOrigin` answers: the call site in the original source, or nothing. */
export interface SourceMapOrigin {
  name?: string | undefined
  fileName?: string
  lineNumber?: number
  columnNumber?: number
}

export interface SourceMapOptions {
  lineLengths?: number[]
}

/** `[generatedLine, generatedColumn]` for a mapping that names no source, the full six for one that does. */
type Mapping = [number, number, (string | undefined)?, (number | undefined)?, (number | undefined)?, (string | undefined)?]

const VLQ_BASE_SHIFT = 5
const VLQ_BASE_MASK = (1 << 5) - 1
const VLQ_CONTINUATION_MASK = 1 << 5

/** The key of Node's own accessor for the parsed mappings, which its prepare-stack-trace code reads. */
export const kMappings = Symbol('kMappings')

let base64Map: Record<string, number> | undefined

class StringCharIterator {
  private readonly string: string
  private position = 0

  constructor (string: string) {
    this.string = string
  }

  next (): string {
    return String.prototype.charAt.call(this.string, this.position++)
  }

  peek (): string {
    return String.prototype.charAt.call(this.string, this.position)
  }

  hasNext (): boolean {
    return this.position < this.string.length
  }
}

/** Source Map V3 as a model: https://github.com/google/closure-compiler/wiki/Source-Maps describes the format. */
export class SourceMap {
  #payload: SourceMapPayload
  #mappings: Mapping[] = []
  #sources: Record<string, boolean> = {}
  #sourceContentByURL: Record<string, string> = {}
  #lineLengths: number[] | undefined = undefined

  constructor (payload: SourceMapPayload, { lineLengths }: SourceMapOptions = { __proto__: null } as SourceMapOptions) {
    if (base64Map === undefined) {
      const base64Digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      base64Map = {}
      for (let i = 0; i < base64Digits.length; ++i) base64Map[base64Digits.charAt(i)] = i
    }
    this.#payload = cloneSourceMapV3(payload)
    this.#parseMappingPayload()
    if (Array.isArray(lineLengths) && lineLengths.length > 0) {
      this.#lineLengths = lineLengths
    }
  }

  /** The raw source map v3 payload, copied. */
  get payload (): SourceMapPayload {
    return cloneSourceMapV3(this.#payload)
  }

  get [kMappings] (): Mapping[] {
    return this.#mappings
  }

  /** The line lengths of the generated source, when the map was made with them. */
  get lineLengths (): number[] | undefined {
    if (this.#lineLengths) {
      return this.#lineLengths.slice()
    }
    return undefined
  }

  #parseMappingPayload = (): void => {
    if (this.#payload.sections) {
      this.#parseSections(this.#payload.sections)
    } else {
      this.#parseMap(this.#payload, 0, 0)
    }
    this.#mappings.sort(compareSourceMapEntry)
  }

  #parseSections = (sections: NonNullable<SourceMapPayload['sections']>): void => {
    for (let i = 0; i < sections.length; ++i) {
      const section = sections[i] as NonNullable<SourceMapPayload['sections']>[number]
      this.#parseMap(section.map, section.offset.line, section.offset.column)
    }
  }

  /** The mapping that starts the range holding a 0-indexed position of the generated source, or an empty object. */
  findEntry (lineOffset: number, columnOffset: number): SourceMapEntry {
    let first = 0
    let count = this.#mappings.length
    while (count > 1) {
      const step = count >> 1
      const middle = first + step
      const mapping = this.#mappings[middle] as Mapping
      if (lineOffset < mapping[0] || (lineOffset === mapping[0] && columnOffset < mapping[1])) {
        count = step
      } else {
        first = middle
        count -= step
      }
    }
    const entry = this.#mappings[first]
    if (first === 0 && entry !== undefined && (lineOffset < entry[0] || (lineOffset === entry[0] && columnOffset < entry[1]))) {
      return {}
    } else if (entry === undefined) {
      return {}
    }
    return {
      generatedLine: entry[0],
      generatedColumn: entry[1],
      originalSource: entry[2],
      originalLine: entry[3],
      originalColumn: entry[4],
      name: entry[5]
    }
  }

  /** The call site in the original source for a 1-indexed position of the generated source, or an empty object. */
  findOrigin (lineNumber: number, columnNumber: number): SourceMapOrigin {
    const range = this.findEntry(lineNumber - 1, columnNumber - 1)
    if (
      range.originalSource === undefined ||
      range.originalLine === undefined ||
      range.originalColumn === undefined ||
      range.generatedLine === undefined ||
      range.generatedColumn === undefined
    ) {
      return {}
    }
    const lineOffset = lineNumber - range.generatedLine
    const columnOffset = columnNumber - range.generatedColumn
    return {
      name: range.name,
      fileName: range.originalSource,
      lineNumber: range.originalLine + lineOffset,
      columnNumber: range.originalColumn + columnOffset
    }
  }

  #parseMap (map: SourceMapPayload, lineNumber: number, columnNumber: number): void {
    let sourceIndex = 0
    let sourceLineNumber = 0
    let sourceColumnNumber = 0
    let nameIndex = 0

    const sources: string[] = []
    const originalToCanonicalURLMap: Record<string, string> = {}
    const mapSources = map.sources as string[]
    for (let i = 0; i < mapSources.length; ++i) {
      const url = mapSources[i] as string
      originalToCanonicalURLMap[url] = url
      sources.push(url)
      this.#sources[url] = true

      const content = map.sourcesContent?.[i]
      if (content) this.#sourceContentByURL[url] = content
    }

    const stringCharIterator = new StringCharIterator(map.mappings as string)
    let sourceURL = sources[sourceIndex]
    while (true) {
      if (stringCharIterator.peek() === ',') {
        stringCharIterator.next()
      } else {
        while (stringCharIterator.peek() === ';') {
          lineNumber += 1
          columnNumber = 0
          stringCharIterator.next()
        }
        if (!stringCharIterator.hasNext()) break
      }

      columnNumber += decodeVLQ(stringCharIterator)
      if (isSeparator(stringCharIterator.peek())) {
        this.#mappings.push([lineNumber, columnNumber])
        continue
      }

      const sourceIndexDelta = decodeVLQ(stringCharIterator)
      if (sourceIndexDelta !== 0) {
        sourceIndex += sourceIndexDelta
        sourceURL = sources[sourceIndex]
      }
      sourceLineNumber += decodeVLQ(stringCharIterator)
      sourceColumnNumber += decodeVLQ(stringCharIterator)

      let name: string | undefined
      if (!isSeparator(stringCharIterator.peek())) {
        nameIndex += decodeVLQ(stringCharIterator)
        name = map.names?.[nameIndex]
      }

      this.#mappings.push([lineNumber, columnNumber, sourceURL, sourceLineNumber, sourceColumnNumber, name])
    }
  }
}

function isSeparator (char: string): boolean {
  return char === ',' || char === ';'
}

function decodeVLQ (stringCharIterator: StringCharIterator): number {
  // Read unsigned value.
  let result = 0
  let shift = 0
  let digit: number
  do {
    digit = (base64Map as Record<string, number>)[stringCharIterator.next()] as number
    result += (digit & VLQ_BASE_MASK) << shift
    shift += VLQ_BASE_SHIFT
  } while ((digit & VLQ_CONTINUATION_MASK) !== 0)

  // Fix the sign.
  const negative = result & 1
  // Use unsigned right shift, so that the 32nd bit is properly shifted to the 31st, and the 32nd becomes unset.
  result >>>= 1
  if (negative === 0) {
    return result
  }

  // OR here to ensure the 32nd bit (the sign bit in an Int32) is always set for negative numbers. If `result` were 1,
  // (meaning `negate` is true and all other bits were zeros), `result` would now be 0. But -0 doesn't flip the 32nd bit
  // as intended. All other numbers will successfully set the 32nd bit without issue, so doing this is a noop for them.
  return -result | (1 << 31)
}

function cloneSourceMapV3 (payload: SourceMapPayload): SourceMapPayload {
  if (payload === null || Array.isArray(payload) || typeof payload !== 'object') throw invalidArgType('payload', 'of type object', payload)
  const copy: SourceMapPayload = { ...payload }
  for (const key in copy) {
    const value = copy[key]
    if (Object.prototype.hasOwnProperty.call(copy, key) && Array.isArray(value)) {
      copy[key] = value.slice()
    }
  }
  return copy
}

function compareSourceMapEntry (entry1: Mapping, entry2: Mapping): number {
  const { 0: lineNumber1, 1: columnNumber1 } = entry1
  const { 0: lineNumber2, 1: columnNumber2 } = entry2
  if (lineNumber1 !== lineNumber2) {
    return lineNumber1 - lineNumber2
  }
  return columnNumber1 - columnNumber2
}
