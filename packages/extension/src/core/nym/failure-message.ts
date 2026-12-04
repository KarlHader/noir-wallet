import { NYM_INCOMPLETE_ERROR, NYM_UNAVAILABLE_ERROR } from './private-broadcast-protocol'

/** Nothing was sent, so trying again or leaving Nym is safe. */
export const NYM_BROADCAST_UNAVAILABLE_MESSAGE =
  'Could not reach the Nym network. Try again, or turn off Broadcast over Nym in Settings.'
/** The request was sent and went unanswered; the destination may have it. */
export const NYM_BROADCAST_INCOMPLETE_MESSAGE =
  'Broadcast over Nym did not complete. Check Activity before trying again.'

/**
 * What to tell the user about a failure the Nym tunnel reported; null for any other failure.
 * A message this already produced is returned as it is, so mapping twice changes nothing.
 */
export function nymFailureUserMessage(message: string): string | null {
  if (message.includes(NYM_INCOMPLETE_ERROR) || message === NYM_BROADCAST_INCOMPLETE_MESSAGE) {
    return NYM_BROADCAST_INCOMPLETE_MESSAGE
  }
  if (message.includes(NYM_UNAVAILABLE_ERROR) || message === NYM_BROADCAST_UNAVAILABLE_MESSAGE) {
    return NYM_BROADCAST_UNAVAILABLE_MESSAGE
  }
  return null
}
