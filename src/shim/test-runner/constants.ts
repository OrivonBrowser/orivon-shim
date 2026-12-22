// The failure types a test failure carries (`failureType`), and the set of them whose error a reporter unwraps to show
// the error the test's own code threw.

export const kCancelledByParent = 'cancelledByParent'
export const kAborted = 'testAborted'
export const kParentAlreadyFinished = 'parentAlreadyFinished'
export const kSubtestsFailed = 'subtestsFailed'
export const kTestCodeFailure = 'testCodeFailure'
export const kTestTimeoutFailure = 'testTimeoutFailure'
export const kHookFailure = 'hookFailed'
export const kCallbackAndPromisePresent = 'callbackAndPromisePresent'
export const kMultipleCallbackInvocations = 'multipleCallbackInvocations'

/** A failure of one of these types wraps an error from the test's own code, or an uncaught one, in its `cause`. */
export const kUnwrapErrors: ReadonlySet<string> = new Set([kTestCodeFailure, kHookFailure, 'uncaughtException', 'unhandledRejection'])
