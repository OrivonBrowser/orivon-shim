// What the page's wrapper (`page.ts`) and the file of the site that runs in the worklet (`run.ts`) say to each other.

/** The processor `run.ts` registers: a node made of it evaluates the text it is given, and is dropped. */
export const PROCESSOR = 'orivon-worklet-text'

/** What the node is made with: the module's text, and the address the app knows it by. */
export interface TextOptions { readonly text: string, readonly address: string }

/** What the processor answers, once. */
export type TextAnswer = { readonly ran: true } | { readonly ran: false, readonly name: string, readonly message: string }
