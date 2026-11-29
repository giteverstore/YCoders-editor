import { DraftRepositoryError } from '../drafts/draft.types'
import { PublicationApiError } from './publicationClient'

const retryableStatuses = new Set([0, 408, 425, 429, 500, 502, 503, 504])

export const isTransientPublicationFailure = (error: unknown) => error instanceof PublicationApiError
  ? retryableStatuses.has(error.status)
  : error instanceof DraftRepositoryError
    ? error.code === 'unavailable'
    : error instanceof TypeError || (error instanceof Error && /networkerror|failed to fetch|server response was not received/i.test(error.message))

export const defaultPublicationRetryDelay = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, (attempt === 1 ? 500 : 1500) + Math.floor(Math.random() * 501)))

export async function withTransientPublicationRetry<T>(operation: () => Promise<T>, pause = defaultPublicationRetryDelay) {
  for (let attempt = 1; ; attempt++) {
    try { return await operation() }
    catch (error) { if (attempt >= 3 || !isTransientPublicationFailure(error)) throw error; await pause(attempt) }
  }
}
