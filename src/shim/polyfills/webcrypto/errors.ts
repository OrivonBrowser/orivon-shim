// The errors Node's Web Crypto rejects with: `DOMException`s, told apart by their names.

function domException (message: string, name: string, cause?: unknown): DOMException {
  const error = new DOMException(message, name)
  if (cause !== undefined) Object.defineProperty(error, 'cause', { value: cause, writable: true, configurable: true })
  return error
}

export const notSupportedError = (message: string): DOMException => domException(message, 'NotSupportedError')
export const syntaxError = (message: string): DOMException => domException(message, 'SyntaxError')
export const dataError = (message: string, cause?: unknown): DOMException => domException(message, 'DataError', cause)
export const operationError = (message: string, cause?: unknown): DOMException => domException(message, 'OperationError', cause)
export const invalidAccessError = (message: string): DOMException => domException(message, 'InvalidAccessError')
export const quotaExceededError = (message: string): DOMException => domException(message, 'QuotaExceededError')

export const cannotImport = (algorithm: string, format: string): DOMException => notSupportedError(`Unable to import ${algorithm} using ${format} format`)
export const cannotExport = (algorithm: string, type: string, format: string): DOMException => notSupportedError(`Unable to export ${algorithm} ${type} key using ${format} format`)
