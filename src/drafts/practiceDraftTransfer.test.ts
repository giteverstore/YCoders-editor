import { describe, expect, it, vi } from 'vitest'
import type { PracticeDocument } from '../content/core/envelope'
import { createPracticeDocument } from '../editor/core/practiceEditor.commands'
import type { DraftRecord, DraftRepository, DraftSummary } from './draft.types'
import { transferLocalPracticeDrafts } from './practiceDraftTransfer'

function record(document: PracticeDocument): DraftRecord<PracticeDocument> {
  return { id: document.id, contentType: 'practice', schemaVersion: document.schemaVersion, revision: 1, document: structuredClone(document), createdAt: document.createdAt, lastSavedAt: document.updatedAt }
}

function memoryRepository(documents: PracticeDocument[] = [], createFailureId?: string): DraftRepository<PracticeDocument> & { records: Map<string, DraftRecord<PracticeDocument>> } {
  const records = new Map(documents.map((document) => [document.id, record(document)]))
  return {
    records,
    list: vi.fn(async (): Promise<DraftSummary[]> => [...records.values()].map((item) => ({ ...item, document: undefined, title: item.document.title, slug: item.document.slug, status: 'local-draft' }) as unknown as DraftSummary)),
    get: vi.fn(async (id) => structuredClone(records.get(id) ?? null)),
    create: vi.fn(async (document) => {
      if (document.id === createFailureId) throw new Error('API unavailable')
      if (records.has(document.id)) throw new Error('duplicate')
      const created = record(document); records.set(document.id, created); return structuredClone(created)
    }),
    save: vi.fn(),
    delete: vi.fn(),
  }
}

function drafts(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const document = createPracticeDocument()
    document.title = `Question ${index + 1}`
    document.slug = `question-${index + 1}-${document.id.slice(0, 8)}`
    return document
  })
}

describe('bulk Local to Cloud Practice transfer', () => {
  it('does nothing when the local repository is empty', async () => {
    const local = memoryRepository(), cloud = memoryRepository()
    const result = await transferLocalPracticeDrafts(local, cloud)
    expect(result.rows).toEqual([])
    expect(result.counts).toEqual({ CREATED: 0, UNCHANGED: 0, CONFLICT: 0, INVALID: 0, FAILED: 0 })
    expect(cloud.create).not.toHaveBeenCalled()
  })

  it('creates every missing Cloud draft and reports progress', async () => {
    const local = memoryRepository(drafts(2)), cloud = memoryRepository(), progress = vi.fn()
    const result = await transferLocalPracticeDrafts(local, cloud, progress)
    expect(result.rows.map((row) => row.status)).toEqual(['CREATED', 'CREATED'])
    expect(cloud.records.size).toBe(2)
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ processed: 2, total: 2 }))
  })

  it('skips a canonically identical Cloud draft', async () => {
    const [document] = drafts(1), cloud = memoryRepository([structuredClone(document)])
    const result = await transferLocalPracticeDrafts(memoryRepository([document]), cloud)
    expect(result.rows[0].status).toBe('UNCHANGED')
    expect(cloud.create).not.toHaveBeenCalled()
  })

  it('reports a conflict without changing the Cloud draft', async () => {
    const [document] = drafts(1), different = structuredClone(document); different.title = 'Cloud version'
    const cloud = memoryRepository([different]), before = structuredClone(cloud.records.get(document.id))
    const result = await transferLocalPracticeDrafts(memoryRepository([document]), cloud)
    expect(result.rows[0]).toMatchObject({ status: 'CONFLICT', contentId: document.id, title: document.title })
    expect(cloud.records.get(document.id)).toEqual(before)
    expect(cloud.create).not.toHaveBeenCalled()
  })

  it('continues after an individual create failure', async () => {
    const documents = drafts(3), cloud = memoryRepository([], documents[1].id)
    const result = await transferLocalPracticeDrafts(memoryRepository(documents), cloud)
    expect(result.rows.map((row) => row.status)).toEqual(['CREATED', 'FAILED', 'CREATED'])
    expect(cloud.records.size).toBe(2)
  })

  it('is idempotent when rerun', async () => {
    const local = memoryRepository(drafts(1)), cloud = memoryRepository()
    expect((await transferLocalPracticeDrafts(local, cloud)).rows[0].status).toBe('CREATED')
    expect((await transferLocalPracticeDrafts(local, cloud)).rows[0].status).toBe('UNCHANGED')
  })

  it('rejects non-private or published local documents', async () => {
    const [document] = drafts(1); document.status.visibility = 'public'
    const cloud = memoryRepository(), result = await transferLocalPracticeDrafts(memoryRepository([document]), cloud)
    expect(result.rows[0].status).toBe('INVALID')
    expect(cloud.create).not.toHaveBeenCalled()
  })

  it('preserves draft, private, and unpublished state in the Cloud copy', async () => {
    const [document] = drafts(1), cloud = memoryRepository()
    await transferLocalPracticeDrafts(memoryRepository([document]), cloud)
    expect(cloud.records.get(document.id)?.document.status).toMatchObject({ authoringState: 'draft', visibility: 'private', publishedDocumentVersion: null })
  })
})
