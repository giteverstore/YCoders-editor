import type { PracticeDocument } from '../content/core/envelope'
import type { DraftRepository, DraftSummary } from '../drafts/draft.types'
import { inspectPracticeLearnerReadiness } from '../editor/practice/practiceLearnerReadiness'
import { PublicationApiError, type PublicationApiClient } from './publicationClient'

export type BulkPracticePublicationStatus = 'PUBLISHED' | 'ALREADY_CURRENT' | 'NOT_READY' | 'CONFLICT' | 'FAILED' | 'SKIPPED'
export type BulkPracticePublicationRow = { contentId: string; title: string; legacyId: string | null; status: BulkPracticePublicationStatus; reason?: string }
export type BulkPracticePublicationResult = { rows: BulkPracticePublicationRow[]; counts: Record<BulkPracticePublicationStatus, number>; dryRun: boolean }
export type BulkPracticePublicationProgress = { processed: number; total: number; row: BulkPracticePublicationRow }
export type Q250CutoverReadiness = { cloudDraftsPresent: number; cloudDraftsReady: number; alreadyPublishedV2: number; missingPublications: number; legacyCatalogCount: 250; hybridCatalogCount: number; expectedFinalV2Count: 250; duplicateProvenanceIds: string[]; missingProvenanceIds: string[]; canProceed: boolean }

const statuses: BulkPracticePublicationStatus[] = ['PUBLISHED', 'ALREADY_CURRENT', 'NOT_READY', 'CONFLICT', 'FAILED', 'SKIPPED']
const legacyId = (document: PracticeDocument) => document.metadata.tags.find((tag) => /^(BLIND150|NC250)-\d{3}$/.test(tag)) ?? null
const base = (summary: DraftSummary, document?: PracticeDocument) => ({ contentId: summary.id, title: document?.title ?? summary.title, legacyId: document ? legacyId(document) : null })

export async function bulkPublishPracticeDrafts(
  repository: DraftRepository<PracticeDocument>,
  client: Pick<PublicationApiClient, 'prepare' | 'publish' | 'versions'>,
  options: { apply: boolean; onProgress?: (progress: BulkPracticePublicationProgress) => void },
): Promise<BulkPracticePublicationResult> {
  const summaries = await repository.list(), rows: BulkPracticePublicationRow[] = []
  for (const summary of summaries) {
    let row: BulkPracticePublicationRow
    try {
      const record = await repository.get(summary.id)
      if (!record) row = { ...base(summary), status: 'FAILED', reason: 'Cloud draft could not be loaded' }
      else {
        const document = record.document, identity = base(summary, document)
        if (document.status.authoringState !== 'draft' || document.status.visibility !== 'private') row = { ...identity, status: 'SKIPPED', reason: 'Only private authoring drafts are eligible' }
        else {
          const readiness = inspectPracticeLearnerReadiness(document)
          if (!readiness.schemaValid || !readiness.executionComplete || !readiness.publicTestsValid || !readiness.dtoSafe || !readiness.learnerDeliverable) {
            row = { ...identity, status: 'NOT_READY', reason: readiness.findings[0]?.message ?? 'Learner readiness checks did not pass' }
          } else {
            const preparation = await client.prepare(document.id, record.revision)
            if (!preparation.canPublish || !preparation.learnerIntegrationReady) row = { ...identity, status: 'NOT_READY', reason: preparation.findings.find((finding) => finding.severity === 'error')?.explanation ?? 'Authoritative publication validation did not pass' }
            else if (preparation.operation === 'publish-new-version') {
              const versions = await client.versions(document.id), active = versions.find((version) => version.active)
              row = active?.documentHash === preparation.draftFingerprint
                ? { ...identity, status: 'ALREADY_CURRENT' }
                : { ...identity, status: 'SKIPPED', reason: 'Published draft has changes; use the single-question workflow to authorize a new version' }
            } else if (!options.apply) row = { ...identity, status: 'PUBLISHED', reason: 'Dry run: ready to publish' }
            else {
              await client.publish(document.id, preparation, crypto.randomUUID())
              row = { ...identity, status: 'PUBLISHED' }
            }
          }
        }
      }
    } catch (error) {
      const conflict = error instanceof PublicationApiError && ['CONFIRMATION_STALE', 'DRAFT_CONFLICT', 'POINTER_CONFLICT'].includes(error.code)
      row = { ...base(summary), status: conflict ? 'CONFLICT' : 'FAILED', reason: error instanceof Error ? error.message : 'Unknown publication failure' }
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
  return { cloudDraftsPresent: result.rows.length, cloudDraftsReady, alreadyPublishedV2, missingPublications: cloudDraftsReady, legacyCatalogCount: 250, hybridCatalogCount: 250, expectedFinalV2Count: 250, duplicateProvenanceIds, missingProvenanceIds, canProceed: duplicateProvenanceIds.length === 0 && missingProvenanceIds.length === 0 && cloudDraftsReady + alreadyPublishedV2 === 250 && blockers === 0 }
}
