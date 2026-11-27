import { useEffect, useRef, useState } from 'react'
import {
  Archive, BookOpen, ChevronDown, ChevronRight, ChevronsUpDown, CircleCheck, Ellipsis,
  FileText, Folder, FolderOpen, Layers3, LibraryBig, Pencil, Pin, Plus, Settings2, X,
} from 'lucide-react'
import { shortDate } from './api'
import { IconButton } from './ui'
import type { Group, Library, NoteSummary, Workspace } from './types'

type Props = {
  workspace: Workspace | null
  libraries: Library[]
  groupId: string | null
  noteId: string | null
  expanded: ReadonlySet<string>
  onExpand: (id: string) => void
  onLibrary: (id: string) => void
  onLibraryNew: () => void
  onLibraryRename: () => void
  onGroup: (id: string | null) => void
  onGroupNew: () => void
  onGroupOptions: (group: Group) => void
  onNote: (note: NoteSummary) => void
  onNoteNew: () => void
  onTrash: () => void
  onSettings: () => void
  onCloseMobile: () => void
  mobileOpen: boolean
}

export function Sidebar(props: Props) {
  const { workspace, libraries, groupId, noteId, expanded, onExpand, onLibrary, onLibraryNew, onLibraryRename, onGroup, onGroupNew, onGroupOptions, onNote, onNoteNew, onTrash, onSettings, mobileOpen, onCloseMobile } = props
  const [switchOpen, setSwitchOpen] = useState(false)
  const libraryMenu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!switchOpen) return
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !libraryMenu.current?.contains(event.target)) setSwitchOpen(false) }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setSwitchOpen(false) }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', key) }
  }, [switchOpen])

  const groups = workspace?.groups || []
  const allNotes = workspace?.notes || []
  const notes = groupId ? allNotes.filter(note => note.groupId === groupId) : allNotes
  const counts = new Map<string | null, number>()
  for (const note of allNotes) counts.set(note.groupId, (counts.get(note.groupId) || 0) + 1)
  const children = new Map<string | null, Group[]>()
  for (const group of groups) {
    const siblings = children.get(group.parentId)
    if (siblings) siblings.push(group)
    else children.set(group.parentId, [group])
  }

  function branch(parentId: string | null, depth: number) {
    return (children.get(parentId) || []).map(group => {
      const hasChildren = !!children.get(group.id)?.length
      const open = expanded.has(group.id)
      const selected = group.id === groupId
      return <div className="group-branch" key={group.id}>
        <div className={`tree-row ${selected ? 'selected' : ''}`} style={{ paddingInlineStart: `${5 + Math.min(depth, 6) * 13}px` }}>
          {hasChildren
            ? <IconButton className="tree-caret" label={`${open ? '收起' : '展开'}${group.title}`} aria-expanded={open} onClick={() => onExpand(group.id)}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</IconButton>
            : <span className="tree-spacer" />}
          <button className="tree-item" onClick={() => onGroup(group.id)} aria-current={selected ? 'true' : undefined} title={group.title}>
            {open && hasChildren ? <FolderOpen size={16} /> : <Folder size={16} />}
            <span>{group.title}</span>
          </button>
          {counts.has(group.id) && <span className="group-count">{counts.get(group.id)}</span>}
          <IconButton label={`${group.title}选项`} className="group-options" onClick={() => onGroupOptions(group)}><Ellipsis size={16} /></IconButton>
        </div>
        {open && branch(group.id, depth + 1)}
      </div>
    })
  }

  return (
    <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`} aria-label="知识库导航">
      <div className="sidebar-top">
        <div className="sidebar-mobile-title"><strong>知识库导航</strong><IconButton label="关闭导航" onClick={onCloseMobile}><X size={19} /></IconButton></div>
        <div ref={libraryMenu} className="popover-anchor library-picker">
          <button className="library-button" onClick={() => setSwitchOpen(!switchOpen)} aria-expanded={switchOpen} title="切换知识库">
            <span className="library-icon"><BookOpen size={19} /></span>
            <span className="library-label"><span>当前知识库</span><strong>{workspace?.library.title || '选择知识库'}</strong></span>
            <ChevronsUpDown size={15} className="library-arrow" />
          </button>
          {switchOpen && <div className="popover library-popover">
            <span className="popover-label">我的知识库</span>
            {libraries.map(library => <button key={library.id} className={`library-option ${library.id === workspace?.library.id ? 'active' : ''}`}
              onClick={() => { setSwitchOpen(false); onLibrary(library.id) }}><LibraryBig size={16} /><span>{library.title}</span>{library.id === workspace?.library.id && <CircleCheck size={15} />}</button>)}
            <hr />
            <button onClick={() => { setSwitchOpen(false); onLibraryNew() }}><Plus size={16} />新建知识库</button>
            {workspace && <button onClick={() => { setSwitchOpen(false); onLibraryRename() }}><Pencil size={15} />重命名当前知识库</button>}
          </div>}
        </div>
        <button className="button new-note" onClick={workspace ? onNoteNew : onLibraryNew}><Plus size={18} />{workspace ? '新建笔记' : '新建知识库'}</button>
      </div>
      {workspace && <div className="sidebar-scroll">
        <nav className="tree" aria-label="知识库分组">
          <div className="section-label"><h2>分组</h2><IconButton label="新建分组" onClick={onGroupNew}><Plus size={16} /></IconButton></div>
          <div className={`tree-row all-notes ${groupId === null ? 'selected' : ''}`}>
            <span className="tree-spacer" />
            <button className="tree-item" onClick={() => onGroup(null)} aria-current={groupId === null ? 'true' : undefined}><Layers3 size={16} /><span>全部笔记</span></button>
            <span className="group-count">{allNotes.length}</span>
          </div>
          {branch(null, 0)}
        </nav>
        <section className="notes-list" aria-label="笔记列表">
          <div className="section-label"><h2>{groupId ? '本组笔记' : '全部笔记'}</h2><span>{notes.length} 篇</span></div>
          {notes.length ? notes.map(note => <button className={`note-list-item ${noteId === note.id ? 'selected' : ''}`} key={note.id} onClick={() => onNote(note)} aria-current={noteId === note.id ? 'true' : undefined} title={note.title}>
            <FileText size={17} />
            <span className="note-list-info"><strong>{note.title}</strong><span>{note.excerpt || '空白笔记'}</span></span>
            {note.pinned ? <Pin size={13} className="pin-icon" /> : <time dateTime={new Date(note.updatedAt).toISOString()}>{shortDate(note.updatedAt)}</time>}
          </button>) : <p className="nav-empty">此处还没有笔记</p>}
        </section>
      </div>}
      <div className="sidebar-footer">
        <button onClick={onSettings}><Settings2 size={16} />设置与备份</button>
        {workspace && <button onClick={onTrash}><Archive size={16} />回收站</button>}
      </div>
    </aside>
  )
}
