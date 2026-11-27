import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import type { Editor, JSONContent } from '@tiptap/react'
import {
  AlignLeft, ArrowLeft, Bold, BookOpen, BookMarked, CalendarDays, ChevronRight, CircleCheck, ClipboardList,
  Ellipsis, FilePlus2, Folder, Highlighter, Italic, Link2, List, ListChecks, ListOrdered, LoaderCircle,
  ImagePlus, Minus, PenLine, Plus, Quote, Redo2, Table2, Undo2,
} from 'lucide-react'
import { call, errorMessage, longDate } from './api'
import { extensionsForWorkspace, markdownDocument, safeLink } from './editorKit'
import { IconButton, Modal } from './ui'
import type { Citation, Group, LinkedNote, Note, NoteLink, NotePosition } from './types'
import { DocumentActions } from './documentNodes'
import { CitationDetails, SourceCatalog } from './Sources'
import { LinkNotesDialog, WritingDialog } from './Writing'
import { InsertTable, TableActions } from './TableTools'
import { TextSelection } from '@tiptap/pm/state'

export type EditorHandle = { append: (markdown: string) => boolean; focusTitle: () => void; savePosition: () => Promise<void>; write: () => void }
type NotePaneProps = {
  note: Note
  libraryTitle: string
  path: Group[]
  reading: boolean
  setReading: (reading: boolean) => void
  readerSize: number
  setReaderSize: (size: number) => void
  status: 'saved' | 'pending' | 'saving' | 'error'
  saveError: string
  save: () => Promise<boolean>
  onTitle: (title: string) => void
  onBody: (body: JSONContent, text: string) => void
  onError: (text: string) => void
  onOptions: () => void
  onGroup: (id: string | null) => void
  register: (handle: EditorHandle | null) => void
  focusTitle: boolean
  workspaceId: string
  openLinkedNote: (link: NoteLink) => void
  openReferenceNote: (target: LinkedNote) => void
  notify: (message: string, error?: boolean) => void
  jump: { anchor: string | null; request: number } | null
}

function Toolbar({ editor, addImage, addCitation, addNoteLink }: { editor: Editor | null; addImage: () => void; addCitation: () => void; addNoteLink: () => void }) {
  const [linkDialog, setLinkDialog] = useState(false)
  const [linkText, setLinkText] = useState('')
  const [linkError, setLinkError] = useState('')
  const [insertTable, setInsertTable] = useState(false)
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      heading: [1, 2, 3].find(level => current?.isActive('heading', { level })) || 0,
      bold: current?.isActive('bold'), italic: current?.isActive('italic'), highlight: current?.isActive('highlight'),
      bullet: current?.isActive('bulletList'), ordered: current?.isActive('orderedList'), task: current?.isActive('taskList'),
      quote: current?.isActive('blockquote'), link: current?.isActive('link'), table: current?.isActive('table'),
      undo: current?.can().undo(), redo: current?.can().redo(),
      merge: current?.can().mergeCells(), split: current?.can().splitCell(),
    }),
  })
  if (!editor || !state) return <div className="editor-toolbar" />

  function submitLink(event: React.FormEvent) {
    event.preventDefault()
    const url = safeLink(linkText.trim())
    if (!url) { setLinkError('请输入完整的 HTTP 或 HTTPS 地址。'); return }
    if (!editor) return
    if (editor.state.selection.empty && !editor.isActive('link')) {
      editor.chain().focus().insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }).run()
    } else editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    setLinkDialog(false)
  }

  return (<>
    <div className="editor-toolbar" role="toolbar" aria-label="文本格式">
      <select
        className="paragraph-select" aria-label="段落样式" value={state.heading}
        onChange={event => {
          const value = Number(event.target.value)
          if (value === 1 || value === 2 || value === 3) editor.chain().focus().toggleHeading({ level: value }).run()
          else editor.chain().focus().setParagraph().run()
        }}>
        <option value="0">正文</option><option value="1">标题 1</option><option value="2">标题 2</option><option value="3">标题 3</option>
      </select>
      <span className="tool-separator" />
      <IconButton label="加粗" aria-pressed={!!state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={17} /></IconButton>
      <IconButton label="斜体" aria-pressed={!!state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={17} /></IconButton>
      <IconButton label="高亮" aria-pressed={!!state.highlight} onClick={() => editor.chain().focus().toggleHighlight().run()}><Highlighter size={17} /></IconButton>
      <IconButton label="链接" aria-pressed={!!state.link} onClick={() => { setLinkText(editor.getAttributes('link').href || ''); setLinkError(''); setLinkDialog(true) }}><Link2 size={17} /></IconButton>
      <span className="tool-separator" />
      <IconButton label="项目符号" aria-pressed={!!state.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={17} /></IconButton>
      <IconButton label="编号列表" aria-pressed={!!state.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered size={17} /></IconButton>
      <IconButton label="待办清单" aria-pressed={!!state.task} onClick={() => editor.chain().focus().toggleTaskList().run()}><ListChecks size={17} /></IconButton>
      <IconButton label="引用" aria-pressed={!!state.quote} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote size={16} /></IconButton>
      <IconButton label="插入表格" disabled={!!state.table} onClick={() => setInsertTable(true)}><Table2 size={17} /></IconButton>
      <IconButton label="插入图片" onMouseDown={event => event.preventDefault()} onClick={addImage}><ImagePlus size={17} /></IconButton>
      <button type="button" className="editor-action" onMouseDown={event => event.preventDefault()} onClick={addCitation}><BookMarked size={16} />插入引文</button>
      <IconButton label="链接到笔记" onMouseDown={event => event.preventDefault()} onClick={addNoteLink}><Link2 size={16} /></IconButton>
      {insertTable && <InsertTable editor={editor} close={() => setInsertTable(false)} />}
      <span className="tool-separator" />
      <IconButton label="撤销" disabled={!state.undo} onClick={() => editor.chain().focus().undo().run()}><Undo2 size={17} /></IconButton>
      <IconButton label="重做" disabled={!state.redo} onClick={() => editor.chain().focus().redo().run()}><Redo2 size={17} /></IconButton>
      {linkDialog && <Modal title="编辑链接" onDismiss={() => setLinkDialog(false)}>
        <form className="dialog-body" onSubmit={submitLink}>
          <label className="field">网页地址<input autoFocus value={linkText} onChange={event => setLinkText(event.target.value)} placeholder="https://" /></label>
          {linkError && <p className="form-error" role="alert">{linkError}</p>}
          <div className="dialog-actions">
            {state.link && <button type="button" className="button outline" onClick={() => { editor.chain().focus().extendMarkRange('link').unsetLink().run(); setLinkDialog(false) }}>移除链接</button>}
            <button type="submit" className="button primary">保存链接</button>
          </div>
        </form>
      </Modal>}
    </div>
    {state.table && <TableActions editor={editor} />}
  </>)
}

function headings(body: JSONContent) {
  return (body.content || []).flatMap((node, block) => node.type === 'heading'
    ? [{ block, level: Number(node.attrs?.level || 2), title: node.content?.map(item => item.text || '').join('') || '未命名标题' }]
    : [])
}

export function NotePane(props: NotePaneProps) {
  const { note, libraryTitle, path, reading, setReading, readerSize, setReaderSize, status, saveError, save, onTitle, onBody, onError, onOptions, onGroup, register, focusTitle, workspaceId, openLinkedNote, openReferenceNote, notify, jump } = props
  const scroll = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState(0)
  const [activeHeading, setActiveHeading] = useState<number | null>(null)
  const [picker, setPicker] = useState<{ accept: (cite: Citation) => void; initial?: Citation | null } | null>(null)
  const [citation, setCitation] = useState<{ value: Citation; replace?: (update: Citation) => void } | null>(null)
  const [linkTarget, setLinkTarget] = useState<{ position: number; label: string } | null>(null)
  const [writing, setWriting] = useState<{ fullNote: JSONContent; selected: JSONContent | null } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const readingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const initialPosition = useRef(note.position)
  const restoredPosition = useRef(false)
  const handlers = useRef({
    onBody, onError, insertImages: (_files: File[], _pos?: number) => {},
  })
  handlers.current.onBody = onBody
  handlers.current.onError = onError
  const editor = useEditor({
    extensions: extensionsForWorkspace(workspaceId),
    content: note.body,
    editable: !reading,
    editorProps: {
      attributes: { class: 'prose note-prose', 'aria-label': '笔记正文', spellcheck: 'false' },
      handleClick: (view, _pos, event) => {
        const anchor = (event.target as HTMLElement | null)?.closest('a')
        if (!anchor) return false
        event.preventDefault()
        const url = safeLink(anchor.getAttribute('href') || '')
        if (url && (!view.editable || event.ctrlKey || event.metaKey)) void call('link:open', { url }).catch(error => handlers.current.onError(errorMessage(error)))
        return true
      },
      handlePaste: (view, event, slice) => {
        if (!view.editable) return false
        const files = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'))
        if (files.length) { handlers.current.insertImages(files, view.state.selection.from); return true }
        if (slice.content.firstChild?.type.name === 'table' || /<table\b/i.test(event.clipboardData?.getData('text/html') || '')) return false
        const tsv = event.clipboardData?.getData('text/plain')
        if (!tsv?.includes('\t') || tsv.length > 160000) return false
        const rows = tsv.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map(line => line.split('\t'))
        if (rows.length > 300) return false
        const width = Math.max(...rows.map(row => row.length))
        if (width > 40 || width < 2) return false
        const table = document.createElement('table')
        for (const row of rows) {
          const tr = table.insertRow()
          for (let index = 0; index < width; index++) tr.insertCell().textContent = row[index] || ''
        }
        return view.pasteHTML(table.outerHTML)
      },
      handleDrop: (view, event, _slice, internal) => {
        if (!view.editable || internal) return false
        const files = Array.from(event.dataTransfer?.files || []).filter(file => file.type.startsWith('image/'))
        if (!files.length) return false
        handlers.current.insertImages(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
        return true
      },
    },
    onUpdate: ({ editor: current }) => handlers.current.onBody(current.getJSON(), current.getText({ blockSeparator: '\n' })),
  })

  function insertFigure(assetId: string, position: number) {
    if (!editor || editor.isDestroyed || !editor.isEditable) return
    if (!editor.chain().focus().insertContentAt(Math.min(position, editor.state.doc.content.size), { type: 'figure', attrs: { assetId } }).run()) {
      onError('无法在当前光标位置插入图片。')
    }
  }

  handlers.current.insertImages = (files, position) => {
    if (!editor) return
    void (async () => {
      try {
        const firstPosition = position ?? editor.state.selection.from
        let index = 0
        for (const file of files) {
          if (editor.isDestroyed) break
          if (file.size > 32 * 1024 * 1024) throw new Error('请选择不超过 32 MB 的图片。')
          const id = await call('asset:image-bytes', { bytes: new Uint8Array(await file.arrayBuffer()) })
          insertFigure(id, index++ === 0 ? firstPosition : editor.state.selection.from)
        }
      } catch (issue) { onError(errorMessage(issue)) }
    })()
  }

  async function chooseImage() {
    if (!editor) return
    const position = editor.state.selection.from
    try {
      const id = await call('asset:choose', { kind: 'image' })
      if (id) insertFigure(id, position)
    } catch (issue) { onError(errorMessage(issue)) }
  }

  function insertCitation() {
    if (!editor) return
    const position = editor.state.selection.to
    setPicker({ accept: cite => {
      if (!editor.isDestroyed && !editor.chain().focus().insertContentAt(position, { type: 'citation', attrs: cite }).run()) {
        onError('请将光标放在正文或表格文字内。')
      }
    } })
  }

  function openWriting() {
    if (!editor || editor.isDestroyed) return
    const selected = editor.isEditable && !editor.state.selection.empty
      ? { type: 'doc', content: editor.state.selection.content().content.toJSON() || [] } : null
    setWriting({ fullNote: editor.getJSON(), selected })
  }

  async function savePosition() {
    clearTimeout(readingTimer.current)
    const holder = scroll.current
    if (!holder || !restoredPosition.current) return
    const top = holder.getBoundingClientRect().top
    const headers = Array.from(holder.querySelectorAll<HTMLElement>('.note-prose > [data-note-anchor]'))
    const last = headers.findLast(item => item.getBoundingClientRect().top <= top + 30)
    const position: NotePosition = {
      top: holder.scrollTop, anchor: last?.dataset.noteAnchor || null,
      offset: last ? top - last.getBoundingClientRect().top : 0, reading,
    }
    await call('note:position', { id: note.id, position })
  }

  const latest = useRef({ savePosition, openWriting })
  latest.current = { savePosition, openWriting }
  useEffect(() => { editor?.setEditable(!reading, false) }, [editor, reading])
  useEffect(() => {
    if (focusTitle) { title.current?.focus(); title.current?.select() }
  }, [focusTitle])
  useEffect(() => {
    register(editor ? {
      append: markdown => {
        const content = markdownDocument(markdown).content || []
        return !!content.length && editor.commands.insertContentAt(editor.state.doc.content.size, content)
      },
      focusTitle: () => { title.current?.focus(); title.current?.select() },
      savePosition: () => latest.current.savePosition(), write: () => latest.current.openWriting(),
    } : null)
    return () => { clearTimeout(readingTimer.current); register(null) }
  }, [editor, register])

  useEffect(() => {
    if (!editor || restoredPosition.current) return
    const frame = requestAnimationFrame(() => {
      const holder = scroll.current
      const position = initialPosition.current
      if (holder && position && !focusTitle) {
        const chapter = position.anchor && holder.querySelector<HTMLElement>(`[data-note-anchor="${CSS.escape(position.anchor)}"]`)
        holder.scrollTop = chapter ? holder.scrollTop + chapter.getBoundingClientRect().top - holder.getBoundingClientRect().top + position.offset : position.top
      }
      restoredPosition.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, focusTitle])

  useEffect(() => {
    if (!editor || !jump) return
    const frame = requestAnimationFrame(() => {
      const holder = scroll.current
      if (!holder) return
      const chapter = jump.anchor && holder.querySelector<HTMLElement>(`[data-note-anchor="${CSS.escape(jump.anchor)}"]`)
      holder.scrollTop = chapter ? holder.scrollTop + chapter.getBoundingClientRect().top - holder.getBoundingClientRect().top - 18 : 0
      if (jump.anchor && !chapter) onError('这篇笔记的原章节已不存在，已打开笔记首页。')
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, jump])

  useEffect(() => {
    if (!contextMenu) return
    const dismiss = (event: MouseEvent) => { if (!(event.target as Element).closest('.table-context-menu')) setContextMenu(null) }
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenu(null) }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', esc) }
  }, [contextMenu])

  const toc = reading ? headings(note.body) : []
  const updateProgress = () => {
    const element = scroll.current
    if (!element) return
    const max = element.scrollHeight - element.clientHeight
    setProgress(max > 5 ? Math.round(100 * element.scrollTop / max) : 100)
    const blocks = Array.from(element.querySelectorAll<HTMLElement>('.note-prose > :is(h1,h2,h3)'))
    const top = element.getBoundingClientRect().top + 120
    let active = blocks.findLastIndex(block => block.getBoundingClientRect().top <= top)
    if (active < 0 && blocks.length) active = 0
    setActiveHeading(active !== -1 ? active : null)
  }
  useEffect(() => {
    if (reading) requestAnimationFrame(updateProgress)
  }, [reading, readerSize, editor])
  const goTo = (index: number) => {
    const element = scroll.current
    const target = element?.querySelectorAll('.note-prose > :is(h1,h2,h3)')[index]
    if (element && target) element.scrollTo({ top: element.scrollTop + target.getBoundingClientRect().top - element.getBoundingClientRect().top - 22, behavior: 'smooth' })
  }
  const chars = [...note.contentText.replace(/\s/gu, '')].length

  return (
    <main className={`note-pane ${reading ? 'is-reading' : ''}`} aria-label="笔记工作区">
      <div className="note-nav">
        <div className="breadcrumbs">
          {reading && <IconButton label="退出阅读模式" onClick={() => setReading(false)}><ArrowLeft size={17} /></IconButton>}
          <button onClick={() => onGroup(null)} title={libraryTitle} className="breadcrumb-library">{libraryTitle}</button>
          {path.map(group => <span className="breadcrumb-part" key={group.id}><ChevronRight size={13} /><button title={group.title} onClick={() => onGroup(group.id)}>{group.title}</button></span>)}
        </div>
        <div className="note-nav-actions">
          <div className="mode-switch" aria-label="笔记模式">
            <button aria-pressed={!reading} onClick={() => setReading(false)}><PenLine size={15} /><span>编辑</span></button>
            <button aria-pressed={reading} onClick={() => setReading(true)}><BookOpen size={15} /><span>阅读</span></button>
          </div>
          <IconButton label="笔记选项" onClick={onOptions}><Ellipsis size={21} /></IconButton>
        </div>
      </div>
      {reading ? <div className="reading-bar"><span style={{ width: `${progress}%` }} /></div> : <Toolbar editor={editor}
        addImage={() => void chooseImage()} addCitation={insertCitation} addNoteLink={() => {
          if (!editor) return
          const { from, to } = editor.state.selection
          setLinkTarget({ position: to, label: editor.state.doc.textBetween(from, to, ' ').slice(0, 240) })
        }} />}
      <div className="note-scroll" ref={scroll} onScroll={() => {
        if (reading) updateProgress()
        clearTimeout(readingTimer.current)
        readingTimer.current = setTimeout(() => void latest.current.savePosition().catch(() => {}), 260)
      }}>
        <div className="reading-layout">
          <article className="document" style={{ '--reader-font': `${readerSize}px` } as CSSProperties}>
            {reading
              ? <h1 className="document-title">{note.title || '未命名笔记'}</h1>
              : <input className="document-title document-title-input" ref={title} aria-label="笔记标题" placeholder="未命名笔记" maxLength={120}
                  value={note.title} onChange={event => onTitle(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') editor?.commands.focus('start') }} />}
            <div className="document-meta">
              <span title="最后修改"><CalendarDays size={14} />{longDate(note.updatedAt)}</span>
              <span><Folder size={14} />{path.at(-1)?.title || '未分组'}</span>
            </div>
            <DocumentActions.Provider value={{
              workspaceId, reading, openNote: openLinkedNote, notify,
              openCitation: (value, replace) => { void save(); setCitation({ value, replace }) },
              pickCitation: (accept, initial) => setPicker({ accept, initial }),
            }}>
              <EditorContent editor={editor} className="editable-document" onContextMenu={event => {
                if (!editor || reading || !(event.target as HTMLElement).closest('td,th')) return
                const point = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })
                if (!point) return
                event.preventDefault()
                if (!editor.can().mergeCells()) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(point.pos))))
                setContextMenu({ x: Math.min(event.clientX, window.innerWidth - 180), y: Math.min(event.clientY, window.innerHeight - 386) })
              }} />
            </DocumentActions.Provider>
          </article>
          {reading && <aside className="reading-tools" aria-label="阅读目录">
            <div className="reading-tools-head"><AlignLeft size={16} /><strong>本页目录</strong></div>
            {toc.length ? toc.map((item, index) => <button key={item.block} className={`toc-entry toc-level-${item.level} ${index === activeHeading ? 'active' : ''}`} onClick={() => goTo(index)}>{item.title}</button>)
              : <p>暂无章节标题</p>}
            <div className="reader-size"><span>字号</span><IconButton label="缩小阅读字号" disabled={readerSize <= 15} onClick={() => setReaderSize(readerSize - 1)}><Minus size={15} /></IconButton><span>{readerSize}</span><IconButton label="增大阅读字号" disabled={readerSize >= 23} onClick={() => setReaderSize(readerSize + 1)}><Plus size={15} /></IconButton></div>
          </aside>}
        </div>
      </div>
      <footer className="note-status">
        {status === 'error' ? <button className="save-error" title={saveError} onClick={() => void save()}>保存失败，点击重试</button>
          : <span role="status">{status === 'saved' ? <CircleCheck size={14} /> : <LoaderCircle size={14} className={status === 'saving' ? 'spin' : ''} />}{status === 'saved' ? '已保存到本机' : '正在保存'}</span>}
        <span><ClipboardList size={14} />{chars} 字{reading && ` · 阅读进度 ${progress}%`}</span>
      </footer>
      {contextMenu && editor && <div className="table-context-menu popover" style={{ left: contextMenu.x, top: Math.max(8, contextMenu.y) }}><TableActions editor={editor} context close={() => setContextMenu(null)} /></div>}
      {picker && <SourceCatalog workspaceId={workspaceId} onClose={() => setPicker(null)} initial={picker.initial}
        onOpenNote={openReferenceNote} onChoose={cite => { picker.accept(cite); setPicker(null) }} />}
      {citation && <CitationDetails citation={citation.value} workspaceId={workspaceId} onClose={() => setCitation(null)}
        onOpenNote={target => { setCitation(null); openReferenceNote(target) }}
        onEdit={citation.replace ? () => {
          setPicker({ accept: citation.replace!, initial: citation.value }); setCitation(null)
        } : undefined} />}
      {linkTarget && <LinkNotesDialog initialLabel={linkTarget.label} close={() => setLinkTarget(null)}
        choose={link => {
          if (!editor?.chain().focus().insertContentAt(linkTarget.position, { type: 'noteLink', attrs: link }).run()) onError('无法插入笔记链接。')
          setLinkTarget(null)
        }} />}
      {writing && <WritingDialog workspaceId={workspaceId} fullNote={writing.fullNote} selected={writing.selected} name={note.title} close={() => setWriting(null)} />}
    </main>
  )
}

export function EmptyNote({ groupTitle, canCreate, create }: { groupTitle: string; canCreate: boolean; create: () => void }) {
  return <main className="note-pane empty-note">
    <div className="empty-state"><div className="empty-icon"><BookOpen size={28} /></div>
      <h1>{canCreate ? groupTitle || '全部笔记' : '创建你的知识库'}</h1>
      <p>{canCreate ? '在这里记录新想法、摘录资料和整理学习笔记。' : '先建立一个知识库，再按主题建立分组和笔记。'}</p>
      <button className="button primary" onClick={create}>{canCreate ? <FilePlus2 size={17} /> : <Plus size={17} />}{canCreate ? '新建笔记' : '新建知识库'}</button>
    </div>
  </main>
}
