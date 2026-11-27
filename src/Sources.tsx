import { lazy, Suspense, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { BookOpen, Download, ExternalLink, FileText, Link2, Pencil, Plus, Search, Upload } from 'lucide-react'
import { call, errorMessage } from './api'
import { Modal } from './ui'
import type { Citation, LinkedNote, Source, SourceFields } from './types'

const PdfViewer = lazy(() => import('./PdfViewer'))
const blank: SourceFields = { kind: 'JOUR', title: '', authors: [], year: '', publication: '', volume: '', issue: '', pages: '', doi: '', url: '', pdfId: null }
const kinds = [['JOUR', '期刊论文'], ['BOOK', '图书'], ['CHAP', '章节'], ['THES', '学位论文'], ['RPRT', '报告'], ['WEB', '网页'], ['CPAPER', '会议论文'], ['GEN', '其他']]

export function citationText(cite: Citation) {
  return [cite.label || '文献', cite.pageLabel || (cite.pageIndex ? `PDF 第 ${cite.pageIndex} 页` : ''), cite.locator].filter(Boolean).join(' · ')
}

function sourceMeta(source: Source) {
  return [source.authors.join('，'), source.year, source.publication, [source.volume, source.issue && `(${source.issue})`, source.pages && `:${source.pages}`].join('')].filter(Boolean).join(' · ')
}

function SourceInfo({ source, page = 1, workspaceId, callError }: { source: Source; page?: number; workspaceId: string; callError: (message: string) => void }) {
  const [pdf, setPdf] = useState(false)
  const url = source.doi ? `https://doi.org/${source.doi}` : source.url
  return <>
    <div className="source-info">
      <span className="source-kind">{kinds.find(([id]) => id === source.kind)?.[1] || '来源'}</span>
      <h3>{source.title}</h3>
      {sourceMeta(source) && <p className="muted">{sourceMeta(source)}</p>}
      {source.doi && <p className="source-doi">DOI {source.doi}</p>}
      <div className="settings-actions">
        {source.pdfId && <button className="button primary" onClick={() => setPdf(true)}><FileText size={15} />{page > 1 ? `打开 PDF 到第 ${page} 页` : '打开 PDF'}</button>}
        {url && <button className="button outline" onClick={() => void call('link:open', { url }).catch(issue => callError(errorMessage(issue)))}><ExternalLink size={15} />打开来源网页</button>}
      </div>
    </div>
    {pdf && source.pdfId && <Suspense fallback={<p className="muted">正在打开 PDF…</p>}>
      <PdfViewer workspaceId={workspaceId} id={source.pdfId} title={source.title} page={page} onClose={() => setPdf(false)} />
    </Suspense>}
  </>
}

function SourceForm({ source, save, dismiss }: { source: Source | null; save: (source: Source, duplicate: boolean) => void; dismiss: () => void }) {
  const [draft, setDraft] = useState<SourceFields>(source || blank)
  const [authors, setAuthors] = useState(source?.authors.join('\n') || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = (name: 'title' | 'year' | 'publication' | 'volume' | 'issue' | 'pages' | 'doi' | 'url', label: string, maxLength = 160) => (
    <label className="field">{label}<input value={draft[name]} maxLength={maxLength} onChange={event => setDraft(value => ({ ...value, [name]: event.target.value }))} /></label>
  )
  async function perform(task: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try { await task() } catch (issue) { setError(errorMessage(issue)) }
    finally { setBusy(false) }
  }
  function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    void perform(async () => {
      const result = await call('source:save', { id: source?.id, source: { ...draft, authors: authors.split(/[\n；;]+/).map(value => value.trim()).filter(Boolean) } })
      save(result.item, result.duplicate)
    })
  }
  return <form className="source-form" onSubmit={onSubmit}>
    {field('title', '题名', 600)}
    <div className="source-form-columns"><label className="field">类型<select value={draft.kind} onChange={event => setDraft(value => ({ ...value, kind: event.target.value }))}>
      {kinds.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
    </select></label>{field('year', '年份', 12)}</div>
    <label className="field">作者（每人一行）<textarea value={authors} rows={2} maxLength={12000} onChange={event => setAuthors(event.target.value)} /></label>
    {field('publication', '刊名或出版机构', 500)}
    <div className="source-form-columns triple">{field('volume', '卷', 50)}{field('issue', '期', 50)}{field('pages', '页码范围或文章号', 90)}</div>
    <div className="source-form-row">{field('doi', 'DOI', 1000)}<button type="button" className="button outline" disabled={busy || !draft.doi.trim()} onClick={() => void perform(async () => {
      const result = await call('source:lookup-doi', { value: draft.doi })
      setDraft(value => ({ ...value, ...result }))
      if (result.authors) setAuthors(result.authors.join('\n'))
    })}>查找 DOI</button></div>
    {field('url', '来源网址', 2500)}
    <div className="settings-actions">
      <button type="button" className="button outline" disabled={busy} onClick={() => void perform(async () => {
        const id = await call('asset:choose', { kind: 'pdf' })
        if (id) setDraft(value => ({ ...value, pdfId: id }))
      })}><Upload size={15} />{draft.pdfId ? '替换 PDF' : '附上本地 PDF'}</button>
      {draft.pdfId && <span className="inline-status">PDF 已放入工作区</span>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button className="button outline" type="button" onClick={dismiss}>取消</button>
      <button className="button primary" type="submit" disabled={busy || !draft.title.trim()}>保存文献</button></div>
  </form>
}

export function Backlinks({ notes, onOpen, label = '引用此来源的笔记' }: { notes: LinkedNote[]; onOpen: (target: LinkedNote) => void; label?: string }) {
  return <div className="source-backlinks"><h3>{label}</h3>
    {notes.length ? <div className="dialog-list">{notes.map(note => <button key={note.id} onClick={() => onOpen(note)}><BookOpen size={15} /><span>{note.title}</span></button>)}</div>
      : <p className="muted">暂无关联笔记。</p>}
  </div>
}

export function SourceCatalog(props: {
  workspaceId: string
  onClose: () => void
  onOpenNote: (target: LinkedNote) => void
  onChoose?: (cite: Citation) => void
  initial?: Citation | null
  excerpt?: string
  title?: string
}) {
  const { workspaceId, onClose, onOpenNote, onChoose, initial, excerpt } = props
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Source[]>([])
  const [selected, setSelected] = useState<Source | null>(null)
  const [form, setForm] = useState<'new' | 'edit' | null>(null)
  const [backlinks, setBacklinks] = useState<LinkedNote[]>([])
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [pageIndex, setPageIndex] = useState(initial?.pageIndex ? String(initial.pageIndex) : '')
  const [pageLabel, setPageLabel] = useState(initial?.pageLabel || '')
  const [locator, setLocator] = useState(initial?.locator || '')
  const [quotation, setQuotation] = useState(initial?.excerpt || excerpt || '')

  useEffect(() => {
    let live = true
    if (initial?.refId) void call('source:get', { id: initial.refId }).then(item => { if (live) setSelected(item) }).catch(issue => { if (live) setError(errorMessage(issue)) })
    return () => { live = false }
  }, [initial?.refId])
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => void call('source:list', { query }).then(value => { if (live) setItems(value) }).catch(issue => { if (live) setError(errorMessage(issue)) }), 125)
    return () => { live = false; clearTimeout(timer) }
  }, [query, version])
  useEffect(() => {
    let live = true
    if (!onChoose && selected) void call('source:backlinks', { id: selected.id }).then(value => { if (live) setBacklinks(value) })
      .catch(issue => { if (live) setError(errorMessage(issue)) })
    return () => { live = false }
  }, [selected, onChoose])

  async function action(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    setFeedback('')
    try { await task() } catch (issue) { setError(errorMessage(issue)) }
    finally { setBusy(false) }
  }
  return <Modal title={props.title || (onChoose ? '插入引文' : '文献与来源')} onDismiss={busy ? () => {} : onClose} className="source-dialog">
    <div className="dialog-body">
      <div className="source-tools">
        <div className="search-field"><Search size={18} /><input aria-label="搜索文献" placeholder="搜索题名、作者或 DOI" value={query} onChange={event => setQuery(event.target.value)} /></div>
        <button className="button primary" disabled={busy || !!form} onClick={() => { setForm('new'); setFeedback('') }}><Plus size={16} />新建文献</button>
      </div>
      {!onChoose && <div className="settings-actions">
        <button className="button outline" disabled={busy || !!form} onClick={() => void action(async () => {
          const result = await call('source:import', { withPdfs: true })
          if (result) {
            setVersion(index => index + 1)
            setFeedback(`新增 ${result.imported} 条，重复 ${result.duplicates} 条，复制 PDF ${result.copied} 份${result.missing ? `，有 ${result.missing} 条未找到附件` : ''}。`)
          }
        })}><Upload size={15} />导入 RIS / EndNote XML</button>
        <button className="button outline" disabled={busy || !!form} onClick={() => void action(async () => { if (await call('source:export', { id: selected?.id })) setFeedback('RIS 已导出。') })}><Download size={15} />{selected ? '导出此条 RIS' : '导出全部 RIS'}</button>
        <button className="button outline" disabled={busy || !!form} onClick={() => void action(async () => {
          const target = await call('endnote:bind', undefined)
          if (target) setFeedback(`已关联「${target.name}」，共 ${target.count} 条记录。请在 Word 中使用这个 EndNote 库。`)
        })}><Link2 size={15} />关联 Word 使用的 EndNote 库</button>
      </div>}
      <div className="source-layout">
        <div className="source-list" aria-label="文献列表">
          {items.length ? items.map(source => <button type="button" className={selected?.id === source.id && !form ? 'active' : ''} key={source.id} onClick={() => {
            setSelected(source); setForm(null); setBacklinks([])
          }}><strong>{source.title}</strong><small>{[source.authors[0], source.year, source.pdfId && 'PDF'].filter(Boolean).join(' · ')}</small></button>)
            : <p className="muted">{query ? '找不到匹配的文献。' : '从新建或导入文献开始。'}</p>}
        </div>
        <div className="source-detail">
          {form ? <SourceForm key={form === 'edit' ? selected?.id : 'new'} source={form === 'edit' ? selected : null} dismiss={() => setForm(null)} save={(source, duplicate) => {
            setSelected(source); setForm(null); setVersion(value => value + 1)
            if (duplicate) setFeedback('已选中现有条目。')
          }} /> : selected ? <>
            <SourceInfo source={selected} page={Number(pageIndex) || 1} workspaceId={workspaceId} callError={setError} />
            {onChoose ? <form className="source-form citation-fields" onSubmit={event => {
              event.preventDefault()
              const parsed = pageIndex ? Number(pageIndex) : null
              if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000)) { setError('PDF 页序应为 1–100000。'); return }
              onChoose({
                refId: selected.id, pdfId: selected.pdfId, label: selected.authors[0] && selected.year ? `${selected.authors[0].split(',')[0]} ${selected.year}` : selected.title,
                pageIndex: parsed, pageLabel: pageLabel.trim(), locator: locator.trim(), excerpt: quotation.trim(),
              })
            }}>
              <div className="source-form-columns">
                <label className="field">PDF 页序<input type="number" min={1} max={100000} value={pageIndex} onChange={event => setPageIndex(event.target.value)} placeholder="从文件第 1 页数起" /></label>
                <label className="field">论文印刷页码<input value={pageLabel} maxLength={68} onChange={event => setPageLabel(event.target.value)} placeholder="例如 8 或 8–9" /></label>
              </div>
              <label className="field">图表或章节<input value={locator} maxLength={160} onChange={event => setLocator(event.target.value)} placeholder="例如 表 2、材料与方法" /></label>
              <label className="field">原文摘录<textarea rows={2} value={quotation} maxLength={2800} onChange={event => setQuotation(event.target.value)} placeholder="可保留原句以便回查" /></label>
              <div className="dialog-actions"><button className="button outline" type="button" onClick={() => setForm('edit')}><Pencil size={15} />编辑文献</button>
                <button className="button primary" type="submit">{initial ? '更新引文' : '使用此引文'}</button></div>
            </form> : <>
              <button className="button outline" onClick={() => setForm('edit')}><Pencil size={15} />编辑文献</button>
              <Backlinks notes={backlinks} onOpen={onOpenNote} />
            </>}
          </> : <p className="muted">选择一条文献查看来源。</p>}
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {feedback && <p className="settings-feedback" role="status">{feedback}</p>}
    </div>
  </Modal>
}

export function CitationDetails({ citation, workspaceId, onClose, onEdit, onOpenNote }: {
  citation: Citation; workspaceId: string; onClose: () => void; onEdit?: () => void; onOpenNote: (target: LinkedNote) => void
}) {
  const [source, setSource] = useState<Source | null>(null)
  const [notes, setNotes] = useState<LinkedNote[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void Promise.all([call('source:get', { id: citation.refId }), call('source:backlinks', { id: citation.refId })]).then(([value, refs]) => {
      if (live) { setSource(value); setNotes(refs) }
    }).catch(issue => { if (live) setError(errorMessage(issue)) })
    return () => { live = false }
  }, [citation.refId])
  return <Modal title="查看引文" onDismiss={onClose} className="source-card">
    <div className="dialog-body">
      {source && <SourceInfo source={{ ...source, pdfId: citation.pdfId || source.pdfId }} page={citation.pageIndex || 1} workspaceId={workspaceId} callError={setError} />}
      <p className="citation-caption">{citationText(citation)}{citation.pageIndex && citation.pageLabel ? ` · PDF 第 ${citation.pageIndex} 页` : ''}</p>
      {citation.excerpt && <blockquote className="excerpt-box">{citation.excerpt}</blockquote>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {onEdit && <div className="settings-actions"><button className="button outline" onClick={onEdit}><Pencil size={15} />编辑引文位置</button></div>}
      <Backlinks notes={notes} onOpen={onOpenNote} />
    </div>
  </Modal>
}

export function BacklinksDialog({ noteId, onClose, onOpen }: { noteId: string; onClose: () => void; onOpen: (note: LinkedNote) => void }) {
  const [notes, setNotes] = useState<LinkedNote[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void call('note:backlinks', { id: noteId }).then(items => { if (live) setNotes(items) }).catch(issue => { if (live) setError(errorMessage(issue)) })
    return () => { live = false }
  }, [noteId])
  return <Modal title="引用关系" onDismiss={onClose}><div className="dialog-body">
    {error && <p className="form-error" role="alert">{error}</p>}
    <Backlinks notes={notes} onOpen={onOpen} label="链接到此页的笔记" />
  </div></Modal>
}
