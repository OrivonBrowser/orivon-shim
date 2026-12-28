// The candidates of a `srcset`, read as the HTML standard reads them: an address ends at white space, not at a comma
// inside it (a `data:` address has one), and its descriptor at the next comma outside parentheses.

export interface Candidate {
  readonly url: string
  /** The descriptor, `''` where there is none. */
  readonly rest: string
}

const CANDIDATE = /[\t\n\f\r ,]*([^\t\n\f\r ]+)((?:\([^)]*\)?|[^,(])*)/y

export function srcsetCandidates (value: string): Candidate[] {
  const found: Candidate[] = []
  const next = new RegExp(CANDIDATE)
  for (let match = next.exec(value); match !== null; match = next.exec(value)) {
    const [, url = '', after = ''] = match
    const bare = url.replace(/,+$/, '')
    // A comma at the end of the address ends the candidate there: what follows is the next one.
    if (bare !== url) next.lastIndex = match.index + match[0].length - after.length
    if (bare !== '') found.push({ url: bare, rest: bare === url ? after.trim() : '' })
  }
  return found
}

/** The attribute that names `candidates`. */
export const srcsetOf = (candidates: readonly Candidate[]): string =>
  candidates.map(({ url, rest }) => rest === '' ? url : `${url} ${rest}`).join(', ')
