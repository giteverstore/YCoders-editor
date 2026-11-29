import { BookCopy, BookOpen, CloudUpload, Download, Pencil, Send, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth/authContext'
import { hasPermission } from '../../auth/permissions'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { CloudPracticeDraftRepository } from '../../cloud/cloudPracticeDraftRepository'
import { V2DraftApiClient } from '../../cloud/draftApiClient'
import { cloudReadiness } from '../../cloud/cloudReadiness'
import type { PracticeDocument } from '../../content/core/envelope'
import type { DraftRepository, DraftSummary } from '../../drafts/draft.types'
import { practiceDraftRepository } from '../../drafts/indexedDbPracticeDraftRepository'
import { transferLocalPracticeDrafts, type PracticeTransferResult } from '../../drafts/practiceDraftTransfer'
import { importQ250Drafts, parsePracticeImportValue } from '../../q250PracticeImporter'
import { PublicationApiClient } from '../../publication/publicationClient'
import { bulkPublishPracticeDrafts, inspectQ250Cutover, type BulkPracticePublicationResult } from '../../publication/bulkPracticePublication'
import { bulkReleasePracticePublications, inspectQ250Release, type BulkPracticeReleaseResult } from '../../publication/bulkPracticeRelease'

export function PracticeDraftListPage() {
  const [source, setSource] = useState<'cloud' | 'local'>('cloud')
  const auth = useAuth()
  const cloud = useMemo(() => new CloudPracticeDraftRepository(new V2DraftApiClient(auth.getIdToken)), [auth.getIdToken])
  const publications = useMemo(() => new PublicationApiClient(auth.getIdToken), [auth.getIdToken])
  const canWriteCloud = Boolean(auth.role && hasPermission(auth.role, 'draft:write'))
  const canPublish = Boolean(auth.role && hasPermission(auth.role, 'publication:publish'))
  return <section className="page-stack">
    <div className="page-heading"><div><p className="eyebrow">Structured problem authoring</p><h2>Practice</h2><p>Local and cloud questions are separate until explicitly transferred.</p></div></div>
    <div className="draft-source-tabs"><button className={source === 'cloud' ? 'active' : ''} onClick={() => setSource('cloud')}>Cloud Drafts</button><button className={source === 'local' ? 'active' : ''} onClick={() => setSource('local')}>Local Drafts</button></div>
    {source === 'cloud' && !cloudReadiness.enabled
      ? <div className="persistence-message conflict">{cloudReadiness.reason}</div>
      : <PracticeList source={source} repository={source === 'cloud' ? cloud : practiceDraftRepository} cloud={cloud} publications={publications} actorUid={auth.user?.uid ?? ''} canWrite={source === 'local' || canWriteCloud} canTransfer={cloudReadiness.enabled && canWriteCloud} canPublish={canPublish} canDelete={source === 'local' || Boolean(auth.role && hasPermission(auth.role, 'draft:delete'))} />}
  </section>
}

function PracticeList({ source, repository, cloud, publications, actorUid, canWrite, canTransfer, canPublish, canDelete }: {
  source: 'local' | 'cloud'
  repository: DraftRepository<PracticeDocument>
  cloud: DraftRepository<PracticeDocument>
  publications: PublicationApiClient
  actorUid: string
  canWrite: boolean
  canTransfer: boolean
  canPublish: boolean
  canDelete: boolean
}) {
  const [items, setItems] = useState<DraftSummary[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [transferring, setTransferring] = useState(false)
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null)
  const [transferResult, setTransferResult] = useState<PracticeTransferResult | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [publishApply, setPublishApply] = useState(false)
  const [publishProgress, setPublishProgress] = useState<{ processed: number; total: number } | null>(null)
  const [publishResult, setPublishResult] = useState<BulkPracticePublicationResult | null>(null)
  const [releasing, setReleasing] = useState(false)
  const [releaseApply, setReleaseApply] = useState(false)
  const [releaseProgress, setReleaseProgress] = useState<{ processed: number; total: number } | null>(null)
  const [releaseResult, setReleaseResult] = useState<BulkPracticeReleaseResult | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const refresh = async () => {
    setLoading(true)
    try { setItems(await repository.list()); setError(null) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load Practice drafts') }
    finally { setLoading(false) }
  }

  const duplicate = async (item: DraftSummary) => {
    const record = await repository.get(item.id)
    if (!record) return
    const document = structuredClone(record.document)
    document.id = crypto.randomUUID()
    document.title += ' — Copy'
    document.slug = `${document.slug}-copy-${document.id.slice(0, 8)}`.slice(0, 120)
    await repository.create(document)
    await refresh()
  }

  const transferAll = async () => {
    if (items.length === 0) {
      setTransferResult({ rows: [], counts: { CREATED: 0, UNCHANGED: 0, CONFLICT: 0, INVALID: 0, FAILED: 0 } })
      return
    }
    if (!confirm(`Transfer ${items.length} Local Practice drafts to Cloud?\n\nExisting identical drafts will be skipped.\nConflicting Cloud drafts will not be overwritten.`)) return
    setTransferring(true)
    setTransferResult(null)
    setError(null)
    setProgress({ processed: 0, total: items.length })
    try {
      const result = await transferLocalPracticeDrafts(practiceDraftRepository, cloud, ({ processed, total }) => setProgress({ processed, total }))
      setTransferResult(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to transfer Practice drafts')
    } finally {
      setTransferring(false)
    }
  }

  const bulkPublish = async (apply: boolean) => {
    if (apply) {
      const dryRun = publishResult
      if (!dryRun?.dryRun || !inspectQ250Cutover(dryRun).canProceed) { setError('Run a successful Q250 bulk publish dry run before publishing.'); return }
      if (!confirm(`Publish ${dryRun.counts.PUBLISHED} ready Cloud Practice drafts?\n\nThis creates immutable private publication versions. Existing immutable versions will not be modified or released publicly.`)) return
    }
    setPublishing(true); setPublishApply(apply); setPublishResult(null); setError(null); setPublishProgress({ processed: 0, total: items.length })
    try { setPublishResult(await bulkPublishPracticeDrafts(cloud, publications, { apply, onProgress: ({ processed, total }) => setPublishProgress({ processed, total }) })) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to inspect Practice publications') }
    finally { setPublishing(false) }
  }

  const bulkRelease = async (apply: boolean) => {
    if (apply) {
      const dryRun = releaseResult, readiness = dryRun?.dryRun ? inspectQ250Release(dryRun) : null
      if (!dryRun?.dryRun || !readiness?.canRelease) { setError('Run a successful Q250 bulk release dry run before releasing.'); return }
      if (!confirm(`Release ${dryRun.counts.READY_TO_RELEASE} current Practice publications?\n\nThis will make eligible immutable Practice publications learner-discoverable.\n\nPublication content will not be modified.`)) return
    }
    setReleasing(true); setReleaseApply(apply); setReleaseResult(null); setError(null); setReleaseProgress({ processed: 0, total: items.length })
    try { setReleaseResult(await bulkReleasePracticePublications(cloud, publications, { apply, actorUid, onProgress: ({ processed, total }) => setReleaseProgress({ processed, total }) })) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to inspect Practice releases') }
    finally { setReleasing(false) }
  }

  const importFile = async (file: File) => {
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Practice backup exceeds 5 MB')
      const parsed = parsePracticeImportValue(JSON.parse(await file.text()))
      if (parsed.kind === 'q250-bundle') {
        if (source !== 'local') throw new Error('Q250 bundles must first be imported into local Editor drafts')
        if (!confirm(`Import ${parsed.bundle.drafts.length} private Practice drafts? Existing IDs will never be overwritten.`)) return
        const result = await importQ250Drafts(parsed.bundle, repository, { apply: true })
        const processed = result.rows.length
        await refresh()
        setError(`Q250 import complete — ${processed} records processed: ${result.counts.CREATED} created, ${result.counts.UNCHANGED} unchanged, ${result.counts.CONFLICT} conflicts, ${result.counts.INVALID} invalid, ${result.counts.FAILED} failed.`)
        return
      }
      const document = structuredClone(parsed.draft.document)
      if (await repository.get(document.id)) {
        if (!confirm('That local ID exists. Import as an independent copy?')) return
        document.id = crypto.randomUUID()
      }
      await repository.create(document)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invalid Practice backup')
    }
  }

  useEffect(() => {
    let active = true
    repository.list().then((rows) => { if (active) setItems(rows) }).catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : 'Unable to load drafts') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [repository])

  const detailRows = transferResult?.rows.filter((row) => row.status === 'CONFLICT' || row.status === 'INVALID' || row.status === 'FAILED') ?? []
  const publishDetails = publishResult?.rows.filter((row) => !['PUBLISHED', 'ALREADY_CURRENT'].includes(row.status)) ?? []
  const cutover = publishResult?.dryRun ? inspectQ250Cutover(publishResult) : null
  const releaseDetails = releaseResult?.rows.filter((row) => !['RELEASED', 'READY_TO_RELEASE', 'ALREADY_RELEASED'].includes(row.status)) ?? []
  const releaseCutover = releaseResult ? inspectQ250Release(releaseResult) : null
  return <div className="source-panel">
    <div className="source-panel-heading">
      <div><strong>{source === 'cloud' ? 'Cloud' : 'Local'} Practice drafts</strong><span>No automatic synchronization or publishing.</span></div>
      <div className="heading-actions">
        {source === 'local' && <>
          <input ref={input} className="sr-only" type="file" accept=".json,application/json" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = '' }} />
          <button className="button button--secondary" disabled={transferring} onClick={() => input.current?.click()}><Upload size={15} /> Import</button>
          {canTransfer && <button className="button button--secondary" disabled={transferring} onClick={() => void transferAll()}><CloudUpload size={15} /> {transferring ? 'Transferring…' : 'Transfer all to Cloud'}</button>}
        </>}
        {source === 'cloud' && canPublish && <><button className="button button--secondary" disabled={publishing || releasing} onClick={() => void bulkPublish(false)}>Bulk publish dry run</button><button className="button button--secondary" disabled={publishing || releasing || !cutover?.canProceed} title={!cutover?.canProceed ? 'Run a successful Q250 dry run first' : undefined} onClick={() => void bulkPublish(true)}><Send size={15} /> {publishing && publishApply ? 'Publishing…' : 'Publish all ready drafts'}</button><button className="button button--secondary" disabled={publishing || releasing} onClick={() => void bulkRelease(false)}>Bulk release dry run</button><button className="button button--secondary" disabled={publishing || releasing || !releaseResult?.dryRun || !releaseCutover?.canRelease} title={!releaseCutover?.canRelease ? 'Run a successful Q250 release dry run first' : undefined} onClick={() => void bulkRelease(true)}><Send size={15} /> {releasing && releaseApply ? 'Releasing…' : 'Release all ready publications'}</button></>}
        {canWrite && <ButtonLink to={`/practice/${source}/new`} icon="plus">Create Practice question</ButtonLink>}
      </div>
    </div>
    {transferring && progress && <div className="persistence-message">Transferring Practice drafts… {progress.processed} / {progress.total}</div>}
    {publishing && publishProgress && <div className="persistence-message">{publishApply ? 'Publishing' : 'Inspecting'} Practice drafts… {publishProgress.processed} / {publishProgress.total}</div>}
    {releasing && releaseProgress && <div className="persistence-message">{releaseApply ? 'Releasing' : 'Inspecting'} Practice publications… {releaseProgress.processed} / {releaseProgress.total}</div>}
    {transferResult && <div className="persistence-message" role="status">
      <strong>{transferResult.rows.length === 0 ? 'No Local Practice drafts to transfer' : 'Cloud transfer complete'}</strong>
      <div>{transferResult.rows.length} processed · {transferResult.counts.CREATED} created · {transferResult.counts.UNCHANGED} unchanged · {transferResult.counts.CONFLICT} conflicts · {transferResult.counts.INVALID} invalid · {transferResult.counts.FAILED} failed</div>
      {detailRows.length > 0 && <details><summary>Show {detailRows.length} conflict/failure details</summary><ul>{detailRows.map((row) => <li key={`${row.contentId}-${row.status}`}><strong>{row.status}</strong>: {row.title} ({row.contentId}{row.legacyId ? ` · ${row.legacyId}` : ''}){row.reason ? ` — ${row.reason}` : ''}</li>)}</ul></details>}
    </div>}
    {publishResult && <div className="persistence-message" role="status"><strong>{publishResult.dryRun ? 'Bulk publish readiness' : 'Bulk publication complete'}</strong><div>{publishResult.rows.length} processed · {publishResult.counts.PUBLISHED} {publishResult.dryRun ? 'ready' : 'published'} · {publishResult.counts.ALREADY_CURRENT} already current · {publishResult.counts.NOT_READY} not ready · {publishResult.counts.CONFLICT} conflicts · {publishResult.counts.FAILED} failed · {publishResult.counts.SKIPPED} skipped</div>{cutover && <div>Q250 cutover: {cutover.canProceed ? 'ready' : 'blocked'} · {cutover.verifiedProvenance} verified provenance · {cutover.unverifiedDueToFailures} unverified due to request failures · {cutover.missingProvenanceIds.length} actually missing provenance IDs · {cutover.duplicateProvenanceIds.length} duplicate provenance IDs · expected final V2 count {cutover.expectedFinalV2Count}</div>}{publishDetails.length > 0 && <details><summary>Show {publishDetails.length} blocked details</summary><ul>{publishDetails.map((row) => <li key={`${row.contentId}-${row.status}`}><strong>{row.status}</strong>: {row.title} ({row.contentId}{row.legacyId ? ` · ${row.legacyId}` : ''}){row.reason ? ` — ${row.reason}` : ''}</li>)}</ul></details>}</div>}
    {releaseResult && releaseCutover && <div className="persistence-message" role="status"><strong>{releaseResult.dryRun ? 'Bulk release readiness' : 'Bulk release complete'}</strong><div>{releaseResult.rows.length} processed · {releaseResult.counts.RELEASED} released · {releaseResult.counts.READY_TO_RELEASE} ready to release · {releaseResult.counts.ALREADY_RELEASED} already released · {releaseResult.counts.NO_PUBLICATION} no publication · {releaseResult.counts.STALE_PUBLICATION} stale · {releaseResult.counts.CONFLICT} conflicts · {releaseResult.counts.FAILED} failed · {releaseResult.counts.SKIPPED} skipped</div><div>Q250 release: {releaseCutover.complete ? 'complete' : releaseCutover.canRelease ? 'ready' : 'blocked'} · expected {releaseCutover.expectedQ250} · {releaseCutover.currentPublications} current publications · {releaseCutover.releasedV2Q250} released V2 Q250 · {releaseCutover.readyToRelease} ready · {releaseCutover.alreadyReleased} already released · {releaseCutover.missingPublication} missing publication · {releaseCutover.unverifiedDueToFailures} unverified due to failures · {releaseCutover.missingProvenanceIds.length} missing provenance IDs · {releaseCutover.duplicateProvenanceIds.length} duplicate provenance IDs</div>{releaseDetails.length > 0 && <details><summary>Show {releaseDetails.length} blocked details</summary><ul>{releaseDetails.map((row) => <li key={`${row.contentId}-${row.status}`}><strong>{row.status}</strong>: {row.title} ({row.contentId}{row.legacyId ? ` · ${row.legacyId}` : ''}{row.publicationVersion ? ` · v${row.publicationVersion}` : ''}){row.reason ? ` — ${row.reason}` : ''}</li>)}</ul></details>}</div>}
    {error && <div className="persistence-message conflict">{error}</div>}
    {loading ? <div className="draft-list-loading">Loading…</div> : items.length === 0 ? <div className="empty-state"><BookOpen /><h3>No {source} Practice drafts</h3></div> : <div className="draft-table-wrap"><table className="draft-table"><thead><tr><th>Question</th><th>Updated</th><th>Revision</th><th>Source</th><th>Actions</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><strong>{item.title}</strong><span>/{item.slug}</span></td><td>{new Date(item.lastSavedAt).toLocaleString()}</td><td>r{item.revision}</td><td><span className={source === 'cloud' ? 'cloud-badge' : 'local-badge'}>{source}</span></td><td><div className="row-actions"><Link to={`/practice/${source}/${item.id}/edit`}><Pencil size={15} /></Link>{source === 'local' && <><button title="Export" onClick={async () => { const record = await repository.get(item.id); if (!record) return; const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `practice-${item.slug}-r${item.revision}.json`; anchor.click(); URL.revokeObjectURL(url) }}><Download size={15} /></button><button title="Duplicate" onClick={() => void duplicate(item)}><BookCopy size={15} /></button></>}{canDelete && <button onClick={() => { if (confirm(`Delete ${source} draft “${item.title}”?`)) void repository.delete(item.id, item.revision).then(refresh).catch((cause: Error) => setError(cause.message)) }}><Trash2 size={15} /></button>}</div></td></tr>)}</tbody></table></div>}
  </div>
}
