import type { PracticeDocument } from '../content/core/envelope'
import type { DraftRepository, DraftSummary } from '../drafts/draft.types'
import { PublicationApiError, type PublicationApiClient, type PublicationPointer, type PublicationVersionSummary } from './publicationClient'
import { defaultPublicationRetryDelay, isTransientPublicationFailure, withTransientPublicationRetry } from './publicationRetry'

export type BulkPracticeReleaseStatus = 'RELEASED' | 'READY_TO_RELEASE' | 'ALREADY_RELEASED' | 'NO_PUBLICATION' | 'STALE_PUBLICATION' | 'CONFLICT' | 'FAILED' | 'SKIPPED'
export type BulkPracticeReleaseRow = { contentId: string; title: string; legacyId: string | null; publicationVersion: number | null; status: BulkPracticeReleaseStatus; reason?: string }
export type BulkPracticeReleaseResult = { rows: BulkPracticeReleaseRow[]; counts: Record<BulkPracticeReleaseStatus, number>; dryRun: boolean }
export type BulkPracticeReleaseProgress = { processed: number; total: number; row: BulkPracticeReleaseRow }
export type Q250ReleaseReadiness = { expectedQ250: 250; currentPublications: number; releasedV2Q250: number; readyToRelease: number; alreadyReleased: number; missingPublication: number; unverifiedDueToFailures: number; missingProvenanceIds: string[]; duplicateProvenanceIds: string[]; canRelease: boolean; complete: boolean }

const statuses: BulkPracticeReleaseStatus[] = ['RELEASED', 'READY_TO_RELEASE', 'ALREADY_RELEASED', 'NO_PUBLICATION', 'STALE_PUBLICATION', 'CONFLICT', 'FAILED', 'SKIPPED']
const provenance = (document: PracticeDocument) => document.metadata.tags.find((tag) => /^(BLIND150|NC250)-\d{3}$/.test(tag)) ?? null
const identity = (summary: DraftSummary, document?: PracticeDocument) => ({ contentId: summary.id, title: document?.title ?? summary.title, legacyId: document ? provenance(document) : null })
const active = (versions: PublicationVersionSummary[], pointer: PublicationPointer) => versions.find((version) => version.publicationVersion === pointer.activeVersionNumber && version.active)

async function inspect(repository: DraftRepository<PracticeDocument>, client: Pick<PublicationApiClient, 'pointer' | 'versions' | 'integrity'>, summary: DraftSummary, pause: (attempt: number) => Promise<void>): Promise<{ row: BulkPracticeReleaseRow; pointer?: PublicationPointer }> {
  const record = await withTransientPublicationRetry(() => repository.get(summary.id), pause)
  if (!record) return { row: { ...identity(summary), publicationVersion: null, status: 'FAILED', reason: 'Cloud draft could not be loaded' } }
  const base = identity(summary, record.document)
  let pointer: PublicationPointer
  try { pointer = await withTransientPublicationRetry(() => client.pointer(summary.id), pause) }
  catch (error) {
    if (error instanceof PublicationApiError && error.status === 404) return { row: { ...base, publicationVersion: null, status: 'NO_PUBLICATION', reason: 'No immutable publication exists' } }
    throw error
  }
  const publicationVersion = pointer.activeVersionNumber
  if (pointer.state === 'published' && pointer.visibility === 'public') return { row: { ...base, publicationVersion, status: 'ALREADY_RELEASED' }, pointer }
  if (pointer.state !== 'published' || pointer.visibility !== 'private' || !publicationVersion) return { row: { ...base, publicationVersion, status: publicationVersion ? 'SKIPPED' : 'NO_PUBLICATION', reason: publicationVersion ? `Release is not allowed from ${pointer.state}/${pointer.visibility}` : 'No active immutable publication exists' }, pointer }
  const versions = await withTransientPublicationRetry(() => client.versions(summary.id), pause), current = active(versions, pointer)
  if (!current || current.sourceDraftRevision !== record.revision) return { row: { ...base, publicationVersion, status: 'STALE_PUBLICATION', reason: 'The active publication does not match the current Cloud draft revision' }, pointer }
  await withTransientPublicationRetry(() => client.integrity(summary.id, publicationVersion), pause)
  return { row: { ...base, publicationVersion, status: 'READY_TO_RELEASE', reason: 'Current immutable publication is eligible for release' }, pointer }
}

async function releaseWithReconciliation(client: Pick<PublicationApiClient, 'pointer' | 'lifecycle'>, id: string, pointer: PublicationPointer, actorUid: string, pause: (attempt: number) => Promise<void>) {
  const requestId = crypto.randomUUID()
  for (let attempt = 1; ; attempt++) {
    try {
      await client.lifecycle(id, pointer, actorUid, 'release', requestId, null, false)
      const current = await withTransientPublicationRetry(() => client.pointer(id), pause)
      if (current.state !== 'published' || current.visibility !== 'public' || current.activeVersionNumber !== pointer.activeVersionNumber) throw new PublicationApiError(409, 'POINTER_CONFLICT', 'Release completed without the expected current publication state')
      return
    }
    catch (error) {
      if (!isTransientPublicationFailure(error)) throw error
      const current = await withTransientPublicationRetry(() => client.pointer(id), pause)
      if (current.state === 'published' && current.visibility === 'public' && current.activeVersionNumber === pointer.activeVersionNumber) return
      if (attempt >= 3) throw error
      await pause(attempt)
    }
  }
}

export async function bulkReleasePracticePublications(repository: DraftRepository<PracticeDocument>, client: Pick<PublicationApiClient, 'pointer' | 'versions' | 'integrity' | 'lifecycle'>, options: { apply: boolean; actorUid: string; onProgress?: (progress: BulkPracticeReleaseProgress) => void; retryDelay?: (attempt: number) => Promise<void> }): Promise<BulkPracticeReleaseResult> {
  const summaries = await repository.list(), rows: BulkPracticeReleaseRow[] = [], pause = options.retryDelay ?? defaultPublicationRetryDelay
  for (const summary of summaries) {
    let row: BulkPracticeReleaseRow = { ...identity(summary), publicationVersion: null, status: 'FAILED' }
    try {
      const inspected = await inspect(repository, client, summary, pause)
      row = inspected.row
      if (options.apply && row.status === 'READY_TO_RELEASE' && inspected.pointer) { await releaseWithReconciliation(client, summary.id, inspected.pointer, options.actorUid, pause); row = { ...row, status: 'RELEASED', reason: undefined } }
    } catch (error) {
      const conflict = error instanceof PublicationApiError && error.status === 409
      row = { ...row, status: conflict ? 'CONFLICT' : 'FAILED', reason: error instanceof Error ? error.message : 'Unknown release failure' }
    }
    rows.push(row); options.onProgress?.({ processed: rows.length, total: summaries.length, row })
  }
  const counts = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<BulkPracticeReleaseStatus, number>
  rows.forEach((row) => counts[row.status]++)
  return { rows, counts, dryRun: !options.apply }
}

export function inspectQ250Release(result: BulkPracticeReleaseResult): Q250ReleaseReadiness {
  const expected = [...Array.from({ length: 150 }, (_, index) => `BLIND150-${String(index + 1).padStart(3, '0')}`), ...Array.from({ length: 100 }, (_, index) => `NC250-${String(index + 151).padStart(3, '0')}`)]
  const provenanceCounts = new Map<string, number>()
  result.rows.forEach((row) => { if (row.legacyId) provenanceCounts.set(row.legacyId, (provenanceCounts.get(row.legacyId) ?? 0) + 1) })
  const duplicateProvenanceIds = [...provenanceCounts].filter(([, count]) => count > 1).map(([id]) => id)
  const missingProvenanceIds = expected.filter((id) => !provenanceCounts.has(id))
  const readyToRelease = result.counts.READY_TO_RELEASE, alreadyReleased = result.counts.ALREADY_RELEASED, releasedV2Q250 = result.dryRun ? alreadyReleased : alreadyReleased + result.counts.RELEASED
  const currentPublications = result.rows.filter((row) => row.publicationVersion !== null).length, unverifiedDueToFailures = result.counts.FAILED
  const blockers = result.counts.NO_PUBLICATION + result.counts.STALE_PUBLICATION + result.counts.CONFLICT + result.counts.FAILED + result.counts.SKIPPED
  return { expectedQ250: 250, currentPublications, releasedV2Q250, readyToRelease, alreadyReleased, missingPublication: result.counts.NO_PUBLICATION, unverifiedDueToFailures, missingProvenanceIds, duplicateProvenanceIds, canRelease: readyToRelease + alreadyReleased === 250 && blockers === 0 && missingProvenanceIds.length === 0 && duplicateProvenanceIds.length === 0, complete: releasedV2Q250 === 250 && blockers === 0 && missingProvenanceIds.length === 0 && duplicateProvenanceIds.length === 0 }
}
