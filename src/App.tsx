import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Archive, BookMarked, BookOpen, Check, ChevronRight, CircleAlert, FileOutput, FolderInput, Link2, Menu, Pencil, Pin, Plus, Search,
  Settings2, Sparkles, Trash2, Undo2, X,
} from 'lucide-react'
import { call, errorMessage, groupPath, shortDate, sortNotes, turnMarkdown } from './api'
import { AiPane } from './AiPane'
import { markdownDocument } from './editorKit'
import { EmptyNote, NotePane } from './NotePane'
import type { EditorHandle } from './NotePane'
import { SearchDialog } from './SearchDialog'
import { Settings } from './Settings'
import { BacklinksDialog, SourceCatalog } from './Sources'
import { Sidebar } from './Sidebar'
import type { Account, Group, Library, LinkedNote, Note, NoteLink, NoteSummary, Selection, Turn, Workspace } from './types'
import { IconButton, Modal } from './ui'
import { useDraft } from './useDraft'

type NameMode =
  | { mode: 'new-library' }
  | { mode: 'rename-library'; library: Library }
  | { mode: 'new-group'; parent: Group | null }
  | { mode: 'rename-group'; group: Group }

type AppDialog =
  | { kind: 'search' }
  | { kind: 'sources' }
  | { kind: 'backlinks' }
  | { kind: 'settings'; startTab: 'chat' | 'data' }
  | { kind: 'name'; params: NameMode }
  | { kind: 'group'; group: Group }
  | { kind: 'note' }
  | { kind: 'move' }
  | { kind: 'trash' }
  | { kind: 'purge'; note: NoteSummary }

const names = {
  'new-library': '新建知识库',
  'rename-library': '重命名知识库',
  'new-group': '新建分组',
  'rename-group': '重命名分组',
}

function NameDialog({ params, save, dismiss }: { params: NameMode; save: (value: string) => Promise<boolean>; dismiss: () => void }) {
  const initial = params.mode === 'rename-library' ? params.library.title : params.mode === 'rename-group' ? params.group.title : ''
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const isSubgroup = params.mode === 'new-group' && !!params.parent
  return <Modal title={isSubgroup ? '新建子分组' : names[params.mode]} onDismiss={dismiss}>
    <form className="dialog-body" onSubmit={event => {
      event.preventDefault()
      if (!name.trim() || busy) return
      setBusy(true)
      void save(name).then(success => { if (!success) setBusy(false) })
    }}>
      {params.mode === 'new-group' && params.parent && <p className="muted">父分组 · {params.parent.title}</p>}
      <label className="field">名称<input autoFocus maxLength={120} value={name} onFocus={event => event.currentTarget.select()}
        placeholder={params.mode.endsWith('library') ? '如：我的学习笔记' : '如：资料摘要'} onChange={event => setName(event.target.value)} /></label>
      <div className="dialog-actions"><button type="button" className="button outline" onClick={dismiss}>取消</button><button className="button primary" disabled={busy || !name.trim()} type="submit">保存</button></div>
    </form>
  </Modal>
}

function MoveDialog({ groups, groupId, onMove, dismiss }: { groups: Group[]; groupId: string | null; onMove: (id: string | null) => void; dismiss: () => void }) {
  const [destination, setDestination] = useState(groupId || '')
  const destinations = groups.map(group => ({ id: group.id, path: groupPath(groups, group.id).map(ancestor => ancestor.title).join(' / ') }))
  return <Modal title="移动笔记" onDismiss={dismiss}>
    <form className="dialog-body" onSubmit={event => { event.preventDefault(); onMove(destination || null) }}>
      <label className="field">目标分组<select autoFocus value={destination} onChange={event => setDestination(event.target.value)}>
        <option value="">未分组</option>
        {destinations.map(item => <option key={item.id} value={item.id}>{item.path}</option>)}
      </select></label>
      <div className="dialog-actions"><button className="button outline" type="button" onClick={dismiss}>取消</button><button className="button primary" type="submit" disabled={(destination || null) === groupId}>移动</button></div>
    </form>
  </Modal>
}

export function App() {
  const [libraries, setLibraries] = useState<Library[]>([])
  const [workspaceId, setWorkspaceId] = useState('')
  const [jump, setJump] = useState<{ anchor: string | null; request: number } | null>(null)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [groupId, setGroupId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [reading, setReading] = useState(false)
  const [readerSize, setReaderSize] = useState(17)
  const [aiOpen, setAiOpen] = useState(true)
  const [mobileNav, setMobileNav] = useState(false)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [accountError, setAccountError] = useState('')
  const [dialog, setDialog] = useState<AppDialog | null>(null)
  const [trash, setTrash] = useState<NoteSummary[]>([])
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [startupError, setStartupError] = useState('')
  const handling = useRef(false)
  const selection = useRef(new Map<string, Selection>())
  const editor = useRef<EditorHandle | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const notify = useCallback((text: string, error = false) => {
    clearTimeout(toastTimer.current)
    setToast({ text, error })
    toastTimer.current = setTimeout(() => setToast(null), error ? 6500 : 3200)
  }, [])
  const notifyError = useCallback((text: string) => notify(text, true), [notify])
  const updateSummary = useCallback((item: NoteSummary) => {
    setWorkspace(current => current?.library.id === item.libraryId
      ? { ...current, notes: sortNotes([...current.notes.filter(note => note.id !== item.id), item]) }
      : current)
  }, [])
  const rememberPosition = useCallback(async () => { await editor.current?.savePosition() }, [])
  const draft = useDraft(updateSummary, rememberPosition)
  const { note, load, flush } = draft
  const libraryId = workspace?.library.id
  const currentGroup = workspace?.groups.find(group => group.id === groupId) || null
  const dismiss = useCallback(() => setDialog(null), [])
  const registerEditor = useCallback((handle: EditorHandle | null) => { editor.current = handle }, [])

  const refreshAccount = useCallback(async () => {
    try { setAccount(await call('ai:status', undefined)) }
    catch (issue) { setAccountError(errorMessage(issue)); return }
    setAccountError('')
  }, [])

  async function runLogin(args: { accountId?: string; newAccount?: boolean }) {
    setAccountError('')
    try {
      await call('ai:login', args)
      await refreshAccount()
    } catch (issue) { setAccountError(errorMessage(issue)); throw issue }
  }

  useEffect(() => { void refreshAccount() }, [refreshAccount])
  useEffect(() => {
    if (!account?.connecting) return
    const poll = setInterval(() => void refreshAccount(), 1000)
    return () => clearInterval(poll)
  }, [account?.connecting, refreshAccount])
  useEffect(() => {
    if (window.matchMedia('(max-width: 1030px)').matches) setAiOpen(false)
    void call('ui:reader', undefined).then(setReaderSize).catch(() => {})
    async function start() {
      try {
        const result = await call('bootstrap', undefined)
        setWorkspaceId(result.workspaceId)
        setLibraries(result.libraries)
        if (result.workspace) {
          const current = result.workspace
          const group = result.selection?.groupId && current.groups.some(item => item.id === result.selection?.groupId) ? result.selection.groupId : null
          const id = current.notes.find(item => item.id === result.selection?.noteId)?.id
            || current.notes.find(item => group ? item.groupId === group : true)?.id
            || null
          const opened = id ? await call('note:open', { noteId: id }) : null
          updateSelection(current, group, opened)
          if (opened?.position?.reading) setReading(true)
        }
      } catch (issue) { setStartupError(errorMessage(issue)) }
      finally { setLoaded(true) }
    }
    void start()
  }, [])

  function updateSelection(next: Workspace, group: string | null, opened: Note | null, newTitle = false) {
    setWorkspace(next)
    setJump(null)
    setGroupId(group)
    load(opened)
    setFocusId(newTitle ? opened?.id || null : null)
    if (!opened || newTitle) setReading(false)
    setExpanded(current => new Set([
      ...(next.library.id === libraryId ? current : []),
      ...groupPath(next.groups, group).map(item => item.id),
    ]))
    const value = { libraryId: next.library.id, groupId: group, noteId: opened?.id || null }
    selection.current.set(next.library.id, value)
    void call('ui:selection', value).catch(issue => notifyError(errorMessage(issue)))
  }

  async function choose(next: Workspace, group: string | null, noteId?: string | null) {
    const id = noteId !== undefined ? noteId : next.notes.find(item => !group || item.groupId === group)?.id || null
    const opened = id ? await call('note:open', { noteId: id }) : null
    if (!await flush()) throw new Error('请先重新保存当前笔记。')
    updateSelection(next, group, opened)
  }

  async function run(task: () => Promise<void>) {
    if (handling.current) return false
    handling.current = true
    try {
      if (!await flush()) throw new Error('请先解决笔记保存错误。')
      await rememberPosition()
      await task()
      return true
    } catch (issue) {
      notifyError(errorMessage(issue))
      return false
    } finally { handling.current = false }
  }

  function openGroup(group: string | null) {
    if (!workspace) return
    if (group === groupId) { setMobileNav(false); return }
    void run(async () => {
      await choose(await call('workspace', { libraryId: workspace.library.id }), group)
      setMobileNav(false)
    })
  }

  function openNote(id: string, group: string | null) {
    if (!workspace) return
    if (note?.id === id && group === groupId) { setMobileNav(false); dismiss(); return }
    void run(async () => {
      await choose(await call('workspace', { libraryId: workspace.library.id }), group, id)
      dismiss()
      setMobileNav(false)
    })
  }

  function openReferenceNote(link: LinkedNote | NoteLink) {
    void run(async () => {
      const id = 'noteId' in link ? link.noteId : link.id
      const target = await call('note:open', { noteId: id })
      if (id !== note?.id) await choose(await call('workspace', { libraryId: target.libraryId }), target.groupId, id)
      setJump({ anchor: 'anchor' in link ? link.anchor : null, request: Date.now() })
      dismiss()
      setMobileNav(false)
    })
  }

  async function beforeStorage() {
    if (!await flush()) throw new Error('请先保存当前笔记，再操作工作区。')
    await rememberPosition()
  }

  function openLibrary(id: string) {
    if (id === libraryId) return
    void run(async () => {
      const current = await call('workspace', { libraryId: id })
      const previous = selection.current.get(id)
      const group = previous?.groupId && current.groups.some(item => item.id === previous.groupId) ? previous.groupId : null
      await choose(current, group, current.notes.some(item => item.id === previous?.noteId) ? previous?.noteId : undefined)
      setReading(false)
      setMobileNav(false)
    })
  }

  function createNote() {
    if (!workspace) return
    void run(async () => {
      const opened = await call('note:create', { libraryId: workspace.library.id, groupId })
      const next = await call('workspace', { libraryId: workspace.library.id })
      if (!await flush()) throw new Error('新笔记已建立。请先解决当前笔记的保存错误，再打开新笔记。')
      updateSelection(next, groupId, opened, true)
      setMobileNav(false)
    })
  }

  async function saveName(params: NameMode, title: string) {
    return run(async () => {
      if (params.mode === 'new-library') {
        const created = await call('library:create', { title })
        setLibraries(items => [...items, created])
        await choose(await call('workspace', { libraryId: created.id }), null, null)
      } else if (params.mode === 'rename-library') {
        const item = await call('library:rename', { libraryId: params.library.id, title })
        setLibraries(items => items.map(library => library.id === item.id ? item : library))
        setWorkspace(current => current?.library.id === item.id ? { ...current, library: item } : current)
      } else if (libraryId && workspace) {
        if (params.mode === 'new-group') {
          const item = await call('group:create', { libraryId, title, parentId: params.parent?.id || null })
          await choose(await call('workspace', { libraryId }), item.id, null)
        } else {
          const item = await call('group:rename', { libraryId, title, groupId: params.group.id })
          setWorkspace(current => current && { ...current, groups: current.groups.map(group => group.id === item.id ? item : group) })
        }
      }
      setMobileNav(false)
      dismiss()
    })
  }

  async function showTrash() {
    if (!libraryId) return
    try { setTrash(await call('trash:list', { libraryId })); setDialog({ kind: 'trash' }) }
    catch (issue) { notifyError(errorMessage(issue)) }
  }

  async function backup() {
    if (!libraryId) return
    if (!await flush()) throw new Error('请先保存当前笔记，再导出。')
    if (await call('data:backup', { libraryId })) notify('知识库备份已导出。')
  }

  async function restore() {
    if (!await flush()) throw new Error('请先保存当前笔记，再导入。')
    const result = await call('data:restore', undefined)
    if (!result) return
    setLibraries(current => [...current, result.library])
    await choose(result, null)
    setMobileNav(false)
    dismiss()
    notify('备份已导入为新的知识库。')
  }

  const changeSize = (size: number) => {
    setReaderSize(size)
    void call('ui:reader-size', { size }).catch(issue => notifyError(errorMessage(issue)))
  }

  async function showSearch() {
    if (!libraryId) return
    if (!await flush()) {
      notifyError('请先解决笔记保存错误，再搜索最新内容。')
      return
    }
    setDialog({ kind: 'search' })
  }

  async function appendResult(turn: Turn) {
    if (!note || !editor.current) return
    try {
      const heading = turn.action === 'ask' ? 'ChatGPT 回答' : `ChatGPT · ${turn.question}`
      if (!editor.current.append(`## ${heading}\n\n${turnMarkdown(turn)}`)) throw new Error('无法追加生成的内容。')
      setReading(false)
      if (await flush()) notify(`已追加到「${note.title || '未命名笔记'}」。`)
      else notifyError('内容已追加，请重试保存。')
    } catch (issue) { notifyError(errorMessage(issue)) }
  }

  async function saveResultAsNote(turn: Turn) {
    if (!libraryId) return
    await run(async () => {
      const questionTitle = turn.question.trim().replace(/\s+/g, ' ').slice(0, 42)
      const title = turn.action === 'ask' ? questionTitle : `${questionTitle} · ${turn.action === 'integrate' ? currentGroup?.title || '分组' : note?.title || '笔记'}`.slice(0, 120)
      const body = markdownDocument(turnMarkdown(turn))
      const newNote = await call('note:create', { libraryId, groupId, title, body })
      const next = await call('workspace', { libraryId })
      if (!await flush()) throw new Error('AI 笔记已建立。请先解决当前笔记的保存错误，再打开新笔记。')
      updateSelection(next, groupId, newNote)
      notify('已另存为新笔记。')
    })
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.isComposing) return
      const command = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (command && key === 's') { event.preventDefault(); void flush(); return }
      if (dialog) return
      if (command && key === 'k' && libraryId) { event.preventDefault(); void showSearch() }
      if (command && key === 'n' && workspace) { event.preventDefault(); createNote() }
      if (event.key === 'Escape') { setReading(false); setMobileNav(false) }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })

  const showSettings = (startTab: 'chat' | 'data') => setDialog({ kind: 'settings', startTab })
  const newLibrary = () => setDialog({ kind: 'name', params: { mode: 'new-library' } })
  const launchLogin = () => {
    showSettings('chat')
    void runLogin({}).catch(() => {})
  }
  const notePath = workspace && note ? groupPath(workspace.groups, note.groupId) : []
  const showAi = aiOpen && !reading
  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <IconButton className="mobile-menu-button" label="打开知识库导航" onClick={() => setMobileNav(true)}><Menu size={21} /></IconButton>
          <span className="brand-mark"><BookOpen size={22} /></span>
          <div><strong>知页</strong><span>个人知识库</span></div>
        </div>
        <button className="global-search" disabled={!workspace} onClick={() => void showSearch()}>
          <Search size={18} /><span>搜索笔记</span><kbd>Ctrl K</kbd>
        </button>
        <div className="header-actions">
          {workspaceId && <button className="button outline sources-toggle" onClick={() => setDialog({ kind: 'sources' })}><BookMarked size={17} /><span>文献</span></button>}
          <button className="button ai-toggle" aria-pressed={showAi} onClick={() => {
            if (reading) { setReading(false); setAiOpen(true) }
            else setAiOpen(current => !current)
          }} disabled={!workspace}><Sparkles size={17} /><span>AI 助手</span></button>
          <IconButton label="打开设置与备份" className="top-settings" onClick={() => showSettings('data')}><Settings2 size={19} /></IconButton>
        </div>
      </header>
      {startupError ? <div className="startup"><CircleAlert size={30} /><h1>知识库无法打开</h1><p>{startupError}</p><button className="button outline" onClick={() => showSettings('data')}>打开数据设置</button></div>
        : !loaded ? <div className="startup" role="status">正在打开知识库…</div>
        : <div className={`desktop ${reading ? 'focus-layout' : ''} ${showAi ? 'assistant-open' : ''}`}>
          {mobileNav && !reading && <button className="mobile-scrim" aria-label="关闭导航遮罩" onClick={() => setMobileNav(false)} />}
          {!reading && <Sidebar workspace={workspace} libraries={libraries} groupId={groupId} noteId={note?.id || null} expanded={expanded}
            onExpand={id => setExpanded(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })}
            onLibrary={openLibrary} onLibraryNew={newLibrary}
            onLibraryRename={() => { if (workspace) setDialog({ kind: 'name', params: { mode: 'rename-library', library: workspace.library } }) }}
            onGroup={openGroup} onGroupNew={() => setDialog({ kind: 'name', params: { mode: 'new-group', parent: null } })}
            onGroupOptions={group => setDialog({ kind: 'group', group })}
            onNote={item => openNote(item.id, groupId)} onNoteNew={createNote}
            onTrash={() => void showTrash()} onSettings={() => showSettings('data')}
            onCloseMobile={() => setMobileNav(false)} mobileOpen={mobileNav} />}
          {workspace && note
            ? <NotePane key={note.id} note={note} libraryTitle={workspace.library.title} path={notePath}
                reading={reading} setReading={setReading} readerSize={readerSize} setReaderSize={changeSize}
                status={draft.status} saveError={draft.saveError} save={flush}
                onTitle={title => draft.update({ title })} onBody={(body, contentText) => draft.update({ body, contentText })}
                onError={notifyError} onOptions={() => setDialog({ kind: 'note' })} onGroup={openGroup}
                register={registerEditor} focusTitle={focusId === note.id}
                workspaceId={workspaceId} openLinkedNote={openReferenceNote} openReferenceNote={openReferenceNote} notify={notify} jump={jump} />
            : <EmptyNote groupTitle={currentGroup?.title || ''} canCreate={!!workspace} create={workspace ? createNote : newLibrary} />}
          {workspace && <AiPane key={workspace.library.id} visible={showAi} libraryId={workspace.library.id} note={note} group={currentGroup} account={account}
            beforeSend={flush} onConnect={() => showSettings('chat')} onLogin={launchLogin} onClose={() => setAiOpen(false)}
            onSource={source => {
              const item = workspace.notes.find(candidate => candidate.id === source.id)
              if (item) openNote(item.id, item.groupId)
              else notifyError('引用的笔记已移出当前知识库或进入回收站。')
            }}
            onAppend={appendResult} onNewNote={saveResultAsNote}
            onCopy={turn => { void call('clipboard:write', { text: turnMarkdown(turn) }).then(() => notify('已复制回答和来源。')).catch(issue => notifyError(errorMessage(issue))) }}
            onError={notifyError} />}
        </div>}

      {dialog?.kind === 'search' && workspace && <SearchDialog libraryId={workspace.library.id} groupId={groupId} onDismiss={dismiss} onOpen={result => openNote(result.id, result.groupId)} />}
      {dialog?.kind === 'sources' && workspaceId && <SourceCatalog workspaceId={workspaceId} onClose={dismiss} onOpenNote={openReferenceNote} />}
      {dialog?.kind === 'backlinks' && note && <BacklinksDialog noteId={note.id} onClose={dismiss} onOpen={openReferenceNote} />}
      {dialog?.kind === 'settings' && <Settings startTab={dialog.startTab} account={account} accountError={accountError}
        refresh={refreshAccount} login={runLogin} dismiss={dismiss} backup={backup} restore={restore} libraryTitle={workspace?.library.title || ''} notify={notify} beforeStorage={beforeStorage} />}
      {dialog?.kind === 'name' && <NameDialog params={dialog.params} save={title => saveName(dialog.params, title)} dismiss={dismiss} />}
      {dialog?.kind === 'group' && workspace && <Modal title={dialog.group.title} onDismiss={dismiss}>
        <div className="dialog-body dialog-menu">
          <button onClick={() => setDialog({ kind: 'name', params: { mode: 'new-group', parent: dialog.group } })}><Plus size={17} />新建子分组<ChevronRight size={15} /></button>
          <button onClick={() => setDialog({ kind: 'name', params: { mode: 'rename-group', group: dialog.group } })}><Pencil size={16} />重命名分组<ChevronRight size={15} /></button>
          <button className="danger-text" onClick={() => void run(async () => {
            await call('group:delete', { libraryId: workspace.library.id, groupId: dialog.group.id })
            const next = await call('workspace', { libraryId: workspace.library.id })
            if (groupId === dialog.group.id) await choose(next, dialog.group.parentId)
            else setWorkspace(next)
            dismiss()
            notify('空分组已删除。')
          })}><Trash2 size={16} />删除空分组</button>
        </div>
      </Modal>}
      {dialog?.kind === 'note' && note && workspace && <Modal title="笔记选项" onDismiss={dismiss}>
        <div className="dialog-body dialog-menu">
          <button onClick={() => { dismiss(); editor.current?.write() }}><FileOutput size={17} />复制或导出到 Word</button>
          <button onClick={() => setDialog({ kind: 'backlinks' })}><Link2 size={16} />查看引用关系</button>
          <button onClick={() => { dismiss(); setReading(false); requestAnimationFrame(() => editor.current?.focusTitle()) }}><Pencil size={16} />重命名笔记</button>
          <button onClick={() => void run(async () => {
            const next = await call('note:pin', { noteId: note.id, pinned: !note.pinned })
            updateSummary(next)
            draft.patchMetadata(next)
            dismiss()
          })}><Pin size={16} />{note.pinned ? '取消置顶' : '置顶笔记'}</button>
          <button onClick={() => setDialog({ kind: 'move' })}><FolderInput size={17} />移动到其他分组<ChevronRight size={15} /></button>
          <button className="danger-text" onClick={() => void run(async () => {
            await call('note:trash', { noteId: note.id })
            const next = await call('workspace', { libraryId: workspace.library.id })
            await choose(next, groupId)
            dismiss()
            notify('已移至回收站。')
          })}><Archive size={16} />移至回收站</button>
        </div>
      </Modal>}
      {dialog?.kind === 'move' && note && workspace && <MoveDialog groups={workspace.groups} groupId={note.groupId} dismiss={dismiss} onMove={target => void run(async () => {
        await call('note:move', { noteId: note.id, groupId: target })
        const next = await call('workspace', { libraryId: workspace.library.id })
        await choose(next, target, note.id)
        dismiss()
        notify('笔记已移动。')
      })} />}
      {dialog?.kind === 'trash' && libraryId && <Modal title="回收站" onDismiss={dismiss}>
        <div className="dialog-body">
          {trash.length ? <div className="trash-list">{trash.map(item => <div key={item.id}>
            <Archive size={17} /><span><strong>{item.title}</strong><small>{item.trashAt && shortDate(item.trashAt)}</small></span>
            <IconButton label={`恢复 ${item.title}`} onClick={() => void run(async () => {
              const restored = await call('note:restore', { noteId: item.id })
              updateSummary(restored)
              setTrash(current => current.filter(note => note.id !== item.id))
              notify('笔记已恢复。')
            })}><Undo2 size={17} /></IconButton>
            <IconButton label={`永久删除 ${item.title}`} className="danger-text" onClick={() => setDialog({ kind: 'purge', note: item })}><Trash2 size={16} /></IconButton>
          </div>)}</div> : <p className="muted">回收站是空的。</p>}
        </div>
      </Modal>}
      {dialog?.kind === 'purge' && <Modal title="永久删除笔记？" onDismiss={() => setDialog({ kind: 'trash' })}>
        <div className="dialog-body">
          <p className="muted">「{dialog.note.title}」将从回收站永久删除，此操作无法撤销。</p>
          <div className="dialog-actions"><button className="button outline" onClick={() => setDialog({ kind: 'trash' })}>取消</button>
            <button className="button danger" onClick={() => void run(async () => {
              await call('note:purge', { noteId: dialog.note.id })
              setTrash(current => current.filter(item => item.id !== dialog.note.id))
              setDialog({ kind: 'trash' })
            })}>永久删除</button></div>
        </div>
      </Modal>}
      {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <CircleAlert size={18} /> : <Check size={18} />}<span>{toast.text}</span><IconButton label="关闭通知" onClick={() => setToast(null)}><X size={15} /></IconButton></div>}
    </div>
  )
}
