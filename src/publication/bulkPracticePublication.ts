import type { PracticeDocument } from '../content/core/envelope'
import { DraftRepositoryError, type DraftRepository, type DraftSummary } from '../drafts/draft.types'
import { inspectPracticeLearnerReadiness } from '../editor/practice/practiceLearnerReadiness'
import { PublicationApiError, type PublicationApiClient } from './publicationClient'

export type BulkPracticePublicationStatus = 'PUBLISHED' | 'ALREADY_CURRENT' | 'NOT_READY' | 'CONFLICT' | 'FAILED' | 'SKIPPED'
export type BulkPracticePublicationRow = { contentId: string; title: string; legacyId: string | null; status: BulkPracticePublicationStatus; reason?: string }
export type BulkPracticePublicationResult = { rows: BulkPracticePublicationRow[]; counts: Record<BulkPracticePublicationStatus, number>; dryRun: boolean }
export type BulkPracticePublicationProgress = { processed: number; total: number; row: BulkPracticePublicationRow }
export type Q250CutoverReadiness = { cloudDraftsPresent: number; cloudDraftsReady: number; alreadyPublishedV2: number; missingPublications: number; legacyCatalogCount: 250; hybridCatalogCount: number; expectedFinalV2Count: 250; verifiedProvenance: number; unverifiedDueToFailures: number; duplicateProvenanceIds: string[]; missingProvenanceIds: string[]; canProceed: boolean }

const statuses: BulkPracticePublicationStatus[] = ['PUBLISHED', 'ALREADY_CURRENT', 'NOT_READY', 'CONFLICT', 'FAILED', 'SKIPPED']
const legacyId = (document: PracticeDocument) => document.metadata.tags.find((tag) => /^(BLIND150|NC250)-\d{3}$/.test(tag)) ?? null
const base = (summary: DraftSummary, document?: PracticeDocument) => ({ contentId: summary.id, title: document?.title ?? summary.title, legacyId: document ? legacyId(document) : null })
const retryableStatuses = new Set([0, 408, 425, 429, 500, 502, 503, 504])
const transient = (error: unknown) => error instanceof PublicationApiError ? retryableStatuses.has(error.status) : error instanceof DraftRepositoryError ? error.code === 'unavailable' : error instanceof TypeError || (error instanceof Error && /networkerror|failed to fetch|server response was not received/i.test(error.message))
const defaultPause = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, (attempt === 1 ? 500 : 1500) + Math.floor(Math.random() * 501)))
async function withTransientRetry<T>(operation: () => Promise<T>, pause = defaultPause) {
  for (let attempt = 1; ; attempt++) {
    try { return await operation() }
    catch (error) { if (attempt >= 3 || !transient(error)) throw error; await pause(attempt) }
  }
}
async function publishWithReconciliation(client: Pick<PublicationApiClient, 'publish' | 'versions'>, id: string, preparation: Awaited<ReturnType<PublicationApiClient['prepare']>>, pause: (attempt: number) => Promise<void>) {
  const requestId = crypto.randomUUID()
  for (let attempt = 1; ; attempt++) {
    try { await client.publish(id, preparation, requestId); return }
    catch (error) {
      if (!transient(error)) throw error
      const versions = await withTransientRetry(() => client.versions(id), pause)
      if (versions.some((version) => version.active && version.documentHash === preparation.draftFingerprint)) return
      if (attempt >= 3) throw error
      await pause(attempt)
    }
  }
}

export async function bulkPublishPracticeDrafts(
  repository: DraftRepository<PracticeDocument>,
  client: Pick<PublicationApiClient, 'prepare' | 'publish' | 'versions'>,
  options: { apply: boolean; onProgress?: (progress: BulkPracticePublicationProgress) => void; retryDelay?: (attempt: number) => Promise<void> },
): Promise<BulkPracticePublicationResult> {
  const summaries = await repository.list(), rows: BulkPracticePublicationRow[] = [], retryDelay = options.retryDelay ?? defaultPause
  for (const summary of summaries) {
    let row: BulkPracticePublicationRow, identity = base(summary)
    try {
      const record = await withTransientRetry(() => repository.get(summary.id), retryDelay)
      if (!record) row = { ...base(summary), status: 'FAILED', reason: 'Cloud draft could not be loaded' }
      else {
        const document = record.document
        identity = base(summary, document)
        if (document.status.authoringState !== 'draft' || document.status.visibility !== 'private') row = { ...identity, status: 'SKIPPED', reason: 'Only private authoring drafts are eligible' }
        else {
          const readiness = inspectPracticeLearnerReadiness(document)
          if (!readiness.schemaValid || !readiness.executionComplete || !readiness.publicTestsValid || !readiness.dtoSafe || !readiness.learnerDeliverable) {
            row = { ...identity, status: 'NOT_READY', reason: readiness.findings[0]?.message ?? 'Learner readiness checks did not pass' }
          } else {
            const preparation = await withTransientRetry(() => client.prepare(document.id, record.revision), retryDelay)
            if (!preparation.canPublish || !preparation.learnerIntegrationReady) row = { ...identity, status: 'NOT_READY', reason: preparation.findings.find((finding) => finding.severity === 'error')?.explanation ?? 'Authoritative publication validation did not pass' }
            else if (preparation.operation === 'publish-new-version') {
              const versions = await withTransientRetry(() => client.versions(document.id), retryDelay), active = versions.find((version) => version.active)
              row = active?.documentHash === preparation.draftFingerprint
                ? { ...identity, status: 'ALREADY_CURRENT' }
                : { ...identity, status: 'SKIPPED', reason: 'Published draft has changes; use the single-question workflow to authorize a new version' }
            } else if (!options.apply) row = { ...identity, status: 'PUBLISHED', reason: 'Dry run: ready to publish' }
            else {
              await publishWithReconciliation(client, document.id, preparation, retryDelay)
              row = { ...identity, status: 'PUBLISHED' }
            }
          }
        }
      }
    } catch (error) {
      const conflict = error instanceof PublicationApiError && ['CONFIRMATION_STALE', 'DRAFT_CONFLICT', 'POINTER_CONFLICT'].includes(error.code)
      const notReady = error instanceof PublicationApiError && error.status === 422
      row = { ...identity, status: conflict ? 'CONFLICT' : notReady ? 'NOT_READY' : 'FAILED', reason: error instanceof Error ? error.message : 'Unknown publication failure' }
    }
    rows.push(row)
    options.onProgress?.({ processed: rows.length, total: summaries.length, row })
  }
  const counts = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<BulkPracticePublicationStatus, number>
  rows.forEach((row) => counts[row.status]++)
  return { rows, counts, dryRun: !options.apply }
}

export function inspectQ250Cutover(result: BulkPracticePublicationResult): Q250CutoverReadiness {
  const expected = [...Array.from({ length: 150 }, (_, index) => `BLIND150-${String(index + 1).padStart(3, '0')}`), ...Array.from({ length: 100 }, (_, index) => `NC250-${String(index + 151).padStart(3, '0')}`)]
  const counts = new Map<string, number>()
  result.rows.forEach(({ legacyId: id }) => { if (id) counts.set(id, (counts.get(id) ?? 0) + 1) })
  const duplicateProvenanceIds = [...counts].filter(([, count]) => count > 1).map(([id]) => id)
  const missingProvenanceIds = expected.filter((id) => !counts.has(id))
  const cloudDraftsReady = result.dryRun ? result.counts.PUBLISHED : 0, alreadyPublishedV2 = result.counts.ALREADY_CURRENT
  const blockers = result.counts.NOT_READY + result.counts.CONFLICT + result.counts.FAILED + result.counts.SKIPPED
  const unverifiedDueToFailures = result.rows.filter((row) => row.status === 'FAILED' && !row.legacyId).length
  return { cloudDraftsPresent: result.rows.length, cloudDraftsReady, alreadyPublishedV2, missingPublications: cloudDraftsReady, legacyCatalogCount: 250, hybridCatalogCount: 250, expectedFinalV2Count: 250, verifiedProvenance: counts.size, unverifiedDueToFailures, duplicateProvenanceIds, missingProvenanceIds: unverifiedDueToFailures ? [] : missingProvenanceIds, canProceed: duplicateProvenanceIds.length === 0 && missingProvenanceIds.length === 0 && cloudDraftsReady + alreadyPublishedV2 === 250 && blockers === 0 }
}
