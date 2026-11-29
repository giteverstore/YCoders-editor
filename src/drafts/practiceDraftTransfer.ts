import type { PracticeDocument } from '../content/core/envelope'
import { legacyId, practiceFingerprint, type ImportStatus } from '../q250PracticeImporter'
import { practiceDraftDocumentSchema } from './practiceDraft.schema'
import type { DraftRepository, DraftSummary } from './draft.types'

export type PracticeTransferStatus = ImportStatus

export type PracticeTransferRow = {
  contentId: string
  title: string
  legacyId: string | null
  status: PracticeTransferStatus
  reason?: string
}

export type PracticeTransferResult = {
  rows: PracticeTransferRow[]
  counts: Record<PracticeTransferStatus, number>
}

export type PracticeTransferProgress = {
  processed: number
  total: number
  row: PracticeTransferRow
}

const emptyCounts = (): Record<PracticeTransferStatus, number> => ({
  CREATED: 0,
  UNCHANGED: 0,
  CONFLICT: 0,
  INVALID: 0,
  FAILED: 0,
})

function failure(summary: DraftSummary, reason: string): PracticeTransferRow {
  return { contentId: summary.id, title: summary.title, legacyId: null, status: 'FAILED', reason }
}

/** Copies local Practice drafts to Cloud without updating or deleting either side. */
export async function transferLocalPracticeDrafts(
  local: DraftRepository<PracticeDocument>,
  cloud: DraftRepository<PracticeDocument>,
  onProgress?: (progress: PracticeTransferProgress) => void,
): Promise<PracticeTransferResult> {
  const summaries = await local.list()
  const rows: PracticeTransferRow[] = []

  for (const summary of summaries) {
    let row: PracticeTransferRow
    try {
      const localRecord = await local.get(summary.id)
      if (!localRecord) {
        row = failure(summary, 'Local draft could not be loaded')
      } else {
        const parsed = practiceDraftDocumentSchema.safeParse(localRecord.document)
        if (!parsed.success || localRecord.id !== parsed.data?.id) {
          row = {
            contentId: localRecord.id,
            title: summary.title,
            legacyId: null,
            status: 'INVALID',
            reason: 'Local draft is not a valid Practice document',
          }
        } else {
          const document = parsed.data
          const base = { contentId: document.id, title: document.title, legacyId: legacyId(localRecord) }
          if (document.status.authoringState !== 'draft' || document.status.visibility !== 'private' || document.status.publishedDocumentVersion !== null) {
            row = { ...base, status: 'INVALID', reason: 'Local draft is not private and unpublished' }
          } else {
            const existing = await cloud.get(document.id)
            if (!existing) {
              await cloud.create(structuredClone(document))
              row = { ...base, status: 'CREATED' }
            } else if (practiceFingerprint(existing.document) === practiceFingerprint(document)) {
              row = { ...base, status: 'UNCHANGED' }
            } else {
              row = { ...base, status: 'CONFLICT', reason: 'Cloud draft differs; no overwrite performed' }
            }
          }
        }
      }
    } catch (error) {
      row = failure(summary, error instanceof Error ? error.message : 'Unknown repository failure')
    }
    rows.push(row)
    onProgress?.({ processed: rows.length, total: summaries.length, row })
  }

  const counts = emptyCounts()
  for (const row of rows) counts[row.status]++
  return { rows, counts }
}
