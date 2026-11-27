import { useEffect, useState } from 'react'
import type { JSONContent } from '@tiptap/react'
import { BookOpen, Copy, Download, FileText, Link2, Search } from 'lucide-react'
import { call, errorMessage } from './api'
import { Modal } from './ui'
import { prepareWordImages } from './media'
import type { Note, NoteLink, NoteTarget, WritingInspection } from './types'

export function LinkNotesDialog({ initialLabel, close, choose }: { initialLabel: string; close: () => void; choose: (link: NoteLink) => void }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<NoteTarget[]>([])
  const [target, setTarget] = useState<Note | null>(null)
  const [anchor, setAnchor] = useState('')
  const [label, setLabel] = useState(initialLabel)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => void call('note:targets', { query }).then(value => { if (live) setResults(value) })
      .catch(issue => { if (live) setError(errorMessage(issue)) }), 100)
    return () => { live = false; clearTimeout(timer) }
  }, [query])
  const headings = (target?.body.content || []).flatMap(node => node.type === 'heading' && node.attrs?.anchor
    ? [{ id: String(node.attrs.anchor), title: (node.content || []).map(child => child.text || '').join('') || '未命名标题' }] : [])
  return <Modal title="链接到笔记" onDismiss={close} className="source-card"><div className="dialog-body">
    <div className="search-field"><Search size={18} /><input autoFocus aria-label="搜索目标笔记" value={query} onChange={event => setQuery(event.target.value)} placeholder="在工作区内查找笔记" /></div>
    <div className="dialog-list note-target-list">{results.map(item => <button className={target?.id === item.id ? 'active' : ''} key={item.id} onClick={() => void call('note:open', { noteId: item.id }).then(note => {
      setTarget(note); setAnchor(''); setError('')
    }).catch(issue => setError(errorMessage(issue)))}><BookOpen size={15} /><span>{item.title}</span><small>{item.libraryTitle}</small></button>)}</div>
    {target && <form className="source-form" onSubmit={event => {
      event.preventDefault()
      const chapter = headings.find(item => item.id === anchor)
      choose({ noteId: target.id, anchor: anchor || null, label: label.trim() || [target.title, chapter?.title].filter(Boolean).join(' · ') })
    }}>
      <label className="field">跳转位置<select value={anchor} onChange={event => setAnchor(event.target.value)}><option value="">笔记开头</option>
        {headings.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
      </select></label>
      <label className="field">链接文字<input value={label} maxLength={240} onChange={event => setLabel(event.target.value)} placeholder="默认显示笔记和章节名" /></label>
      <div className="dialog-actions"><button type="submit" className="button primary"><Link2 size={16} />插入笔记链接</button></div>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div></Modal>
}

export function WritingDialog({ fullNote, selected, name, close, workspaceId }: { fullNote: JSONContent; selected: JSONContent | null; name: string; close: () => void; workspaceId: string }) {
  const [selection, selectScope] = useState(Boolean(selected))
  const body = selection && selected ? selected : fullNote
  const [inspection, setInspection] = useState<WritingInspection | null>(null)
  const [mode, setMode] = useState<'plain' | 'endnote'>('plain')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function inspect() {
    const result = await call('writing:inspect', { body })
    setInspection(result)
    setMode(result.count && !result.unmatched.length ? 'endnote' : 'plain')
  }
  useEffect(() => {
    let live = true
    setInspection(null)
    setFeedback('')
    setError('')
    void call('writing:inspect', { body }).then(result => {
      if (!live) return
      setInspection(result)
      setMode(result.count && !result.unmatched.length ? 'endnote' : 'plain')
    }).catch(issue => { if (live) setError(errorMessage(issue)) })
    return () => { live = false }
  }, [body])
  async function action(task: () => Promise<void>) {
    setBusy(true); setError(''); setFeedback('')
    try { await task() } catch (issue) { setError(errorMessage(issue)) } finally { setBusy(false) }
  }
  function output(format: 'clipboard' | 'docx' | 'ris') {
    void action(async () => {
      const pngImages = format === 'ris' ? undefined : await prepareWordImages(workspaceId, body, (format === 'docx' ? 120 : 28) * 1024 * 1024)
      if (await call('writing:output', { body, name, mode, format, pngImages })) {
        setFeedback(format === 'clipboard' ? '已复制，可粘贴到 Word。' : format === 'docx' ? 'Word 文件已导出。' : '此稿引用的 RIS 已导出。')
      }
    })
  }
  return <Modal title="复制或导出到 Word" onDismiss={busy ? () => {} : close} className="source-card"><div className="dialog-body">
    {selected && <div className="writing-options" aria-label="导出范围">
      <button className="button outline" disabled={busy} aria-pressed={selection} onClick={() => selectScope(true)}>选中内容</button>
      <button className="button outline" disabled={busy} aria-pressed={!selection} onClick={() => selectScope(false)}>整篇笔记</button>
    </div>}
    <p className="muted">{selection ? '范围为选中的内容。' : '范围为当前整篇笔记。'}{inspection && `包含 ${inspection.count} 条文献。`}</p>
    <div className="writing-options" aria-label="引文格式">
      <button className="button outline" disabled={busy} aria-pressed={mode === 'plain'} onClick={() => setMode('plain')}>普通引文和文献表</button>
      <button className="button outline" disabled={busy || !inspection?.count || !!inspection.unmatched.length} aria-pressed={mode === 'endnote'} onClick={() => setMode('endnote')}>EndNote 临时引文</button>
    </div>
    {inspection && inspection.count > 0 && <>
      <p className="muted">{inspection.target ? `当前目标库为「${inspection.target}」。` : '请关联在 Word 中使用的 EndNote 库。'}用目标库导出的 XML 核对记录号，再到 Word 的 EndNote 标签页更新引文与参考文献。</p>
      {inspection.unmatched.length ? <details className="writing-unmatched" open><summary>{inspection.unmatched.length} 条文献待匹配</summary>
        <ul>{inspection.unmatched.map((title, index) => <li key={index}>{title}</li>)}</ul></details> : null}
      <div className="settings-actions">
        <button className="button outline" disabled={busy} onClick={() => void action(async () => { if (await call('endnote:bind', undefined)) await inspect() })}><Link2 size={15} />关联目标库 XML</button>
        <button className="button outline" disabled={busy} onClick={() => output('ris')}><Download size={15} />导出本稿 RIS</button>
      </div>
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {feedback && <p className="settings-feedback" role="status">{feedback}</p>}
    <div className="dialog-actions"><button className="button outline" disabled={busy || !inspection} onClick={() => output('docx')}><FileText size={16} />导出 Word 文件</button>
      <button className="button primary" disabled={busy || !inspection} onClick={() => output('clipboard')}><Copy size={16} />{mode === 'endnote' ? '复制到 Word（EndNote）' : '复制到 Word'}</button></div>
  </div></Modal>
}
