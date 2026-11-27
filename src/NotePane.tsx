import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import type { Editor, JSONContent } from '@tiptap/react'
import {
  AlignLeft, ArrowLeft, Bold, BookOpen, CalendarDays, ChevronRight, CircleCheck, ClipboardList,
  Ellipsis, FilePlus2, Folder, Highlighter, Italic, Link2, List, ListChecks, ListOrdered, LoaderCircle,
  Minus, PenLine, Plus, Quote, Redo2, Table2, Undo2,
} from 'lucide-react'
import { call, errorMessage, longDate } from './api'
import { editorExtensions, markdownDocument, safeLink } from './editorKit'
import { IconButton, Modal } from './ui'
import type { Group, Note } from './types'

export type EditorHandle = { append: (markdown: string) => boolean; focusTitle: () => void }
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
}

function Toolbar({ editor }: { editor: Editor | null }) {
  const [linkDialog, setLinkDialog] = useState(false)
  const [linkText, setLinkText] = useState('')
  const [linkError, setLinkError] = useState('')
  const [tableMenu, setTableMenu] = useState(false)
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      heading: [1, 2, 3].find(level => current?.isActive('heading', { level })) || 0,
      bold: current?.isActive('bold'), italic: current?.isActive('italic'), highlight: current?.isActive('highlight'),
      bullet: current?.isActive('bulletList'), ordered: current?.isActive('orderedList'), task: current?.isActive('taskList'),
      quote: current?.isActive('blockquote'), link: current?.isActive('link'), table: current?.isActive('table'),
      undo: current?.can().undo(), redo: current?.can().redo(),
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

  return (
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
      <div className="popover-anchor">
        <IconButton label="表格" aria-pressed={!!state.table} aria-expanded={tableMenu} onClick={() => {
          if (!state.table) editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          else setTableMenu(!tableMenu)
        }}><Table2 size={16} /></IconButton>
        {tableMenu && <div className="popover toolbar-popover">
          <button onClick={() => { editor.chain().focus().addRowAfter().run(); setTableMenu(false) }}>在下方插入行</button>
          <button onClick={() => { editor.chain().focus().addColumnAfter().run(); setTableMenu(false) }}>在右侧插入列</button>
          <button onClick={() => { editor.chain().focus().deleteRow().run(); setTableMenu(false) }}>删除当前行</button>
          <button onClick={() => { editor.chain().focus().deleteColumn().run(); setTableMenu(false) }}>删除当前列</button>
          <button className="danger-text" onClick={() => { editor.chain().focus().deleteTable().run(); setTableMenu(false) }}>删除表格</button>
        </div>}
      </div>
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
  )
}

function headings(body: JSONContent) {
  return (body.content || []).flatMap((node, block) => node.type === 'heading'
    ? [{ block, level: Number(node.attrs?.level || 2), title: node.content?.map(item => item.text || '').join('') || '未命名标题' }]
    : [])
}

export function NotePane(props: NotePaneProps) {
  const { note, libraryTitle, path, reading, setReading, readerSize, setReaderSize, status, saveError, save, onTitle, onBody, onError, onOptions, onGroup, register, focusTitle } = props
  const scroll = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState(0)
  const [activeHeading, setActiveHeading] = useState<number | null>(null)
  const handlers = useRef({ onBody, onError })
  handlers.current = { onBody, onError }
  const editor = useEditor({
    extensions: editorExtensions,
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
    },
    onUpdate: ({ editor: current }) => handlers.current.onBody(current.getJSON(), current.getText({ blockSeparator: '\n' })),
  })

  useEffect(() => { editor?.setEditable(!reading, false) }, [editor, reading])
  useEffect(() => {
    if (focusTitle) {
      title.current?.focus()
      title.current?.select()
    }
  }, [focusTitle])
  useEffect(() => {
    register(editor ? {
      append: markdown => {
        const content = markdownDocument(markdown).content || []
        return !!content.length && editor.commands.insertContentAt(editor.state.doc.content.size, content)
      },
      focusTitle: () => { title.current?.focus(); title.current?.select() },
    } : null)
    return () => register(null)
  }, [editor, register])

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
      {reading ? <div className="reading-bar"><span style={{ width: `${progress}%` }} /></div> : <Toolbar editor={editor} />}
      <div className="note-scroll" ref={scroll} onScroll={reading ? updateProgress : undefined}>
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
            <EditorContent editor={editor} className="editable-document" />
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
