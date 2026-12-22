// The symbol `_http_common` exports and its parser callbacks read, kept apart so neither file imports the other.

/** Marks a message whose pending data is dropped. */
export const kSkipPendingData: unique symbol = Symbol('SkipPendingData')
