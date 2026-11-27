import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowDownLeft, ArrowUp, BookOpen, CircleHelp, Copy, ExternalLink, FileCheck2, FilePlus2, Globe2,
  History, Layers3, ListTree, MessageSquarePlus, PenLine, Sparkles, Square, X,
} from 'lucide-react'
import { call, errorMessage, shortDate } from './api'
import { safeLink } from './editorKit'
import { IconButton, Modal } from './ui'
import type { Account, Action, Ask, Group, Note, NoteSource, Scope, Session, Turn } from './types'

const scopes: Record<Scope, string> = { note: '当前笔记', group: '当前分组及子分组', library: '全知识库', web: '联网检索' }
const quickActions = [
  { id: 'outline', label: '逻辑梳理', detail: '提炼要点与结构', icon: ListTree },
  { id: 'proofread', label: '校对润色', detail: '修正用字和表述', icon: PenLine },
  { id: 'review', label: '检查内容', detail: '查找矛盾与缺漏', icon: FileCheck2 },
  { id: 'integrate', label: '分组整合', detail: '汇总本组及子组', icon: Layers3 },
] as const

type Props = {
  visible: boolean
  libraryId: string
  note: Note | null
  group: Group | null
  account: Account | null
  beforeSend: () => Promise<boolean>
  onConnect: () => void
  onLogin: () => void
  onClose: () => void
  onSource: (note: NoteSource) => void
  onAppend: (turn: Turn) => Promise<void>
  onNewNote: (turn: Turn) => Promise<void>
  onCopy: (turn: Turn) => void
  onError: (message: string) => void
}

type Pending = { requestId: string; question: string; answer: string; action: Action; scope: Scope }

export function AiPane({ visible, libraryId, note, group, account, beforeSend, onConnect, onLogin, onClose, onSource, onAppend, onNewNote, onCopy, onError }: Props) {
  const [selectedScope, setSelectedScope] = useState<Scope>('note')
  const [draft, setDraft] = useState('')
  const [sessions, setSessions] = useState<Session[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [loading, setLoading] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [error, setError] = useState('')
  const [failedAction, setFailedAction] = useState<Action>('ask')
  const request = useRef<{ id: string; canceled: boolean } | null>(null)
  const [canceling, setCanceling] = useState(false)
  const alive = useRef(true)
  const feed = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const scrollLatest = useRef(true)
  const scope = selectedScope === 'note' && !note ? (group ? 'group' : 'library') : selectedScope === 'group' && !group ? 'library' : selectedScope
  const busy = !!pending

  useEffect(() => {
    alive.current = true
    async function load() {
      try {
        const items = await call('ai:sessions', { libraryId })
        if (!alive.current) return
        setSessions(items)
        if (items.length) {
          const latest = await call('ai:conversation', { libraryId, sessionId: items[0].id })
          if (!alive.current) return
          setSessionId(latest.session.id)
          setTurns(latest.turns)
        }
      } catch (issue) {
        if (alive.current) setError(errorMessage(issue))
      } finally {
        if (alive.current) setLoading(false)
      }
    }
    void load()
    const unlisten = window.zhiye.onAiDelta(({ requestId, delta }) => {
      if (request.current?.id === requestId && !request.current.canceled) {
        setPending(item => item?.requestId === requestId ? { ...item, answer: item.answer + delta } : item)
      }
    })
    return () => {
      alive.current = false
      if (request.current) {
        request.current.canceled = true
        void call('ai:cancel', { requestId: request.current.id }).catch(() => {})
      }
      unlisten()
    }
  }, [libraryId])

  useEffect(() => {
    if (visible && scrollLatest.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [turns, pending, visible])

  function input(action: Action, question = draft): Ask {
    return { libraryId, groupId: group?.id || null, noteId: note?.id || null, sessionId, scope, action, question }
  }

  async function newRequest(action: Action) {
    if (request.current || loading || (action === 'ask' && !draft.trim())) return
    setError('')
    setFailedAction(action)
    if (!account?.connected) { onConnect(); return }
    const args = input(action)
    const question = action === 'ask' ? draft.trim() : quickActions.find(item => item.id === action)!.label
    const requestId = crypto.randomUUID()
    const job = { id: requestId, canceled: false }
    request.current = job
    scrollLatest.current = true
    setPending({ requestId, question, answer: '', action, scope: action === 'integrate' ? 'group' : action === 'ask' ? scope : 'note' })
    try {
      if (args.scope !== 'web' || action !== 'ask') {
        if (!await beforeSend()) throw new Error('请先保存当前笔记，再提交给 ChatGPT。')
      }
      if (!alive.current || job.canceled) return
      const result = await call('ai:ask', { ...args, requestId })
      if (!alive.current) return
      setSessionId(result.session.id)
      setTurns(current => [...current, result.turn])
      setSessions(current => [result.session, ...current.filter(item => item.id !== result.session.id)])
      if (action === 'ask') setDraft('')
    } catch (issue) {
      if (alive.current && !job.canceled) setError(errorMessage(issue))
    } finally {
      if (alive.current) { setPending(null); setCanceling(false) }
      if (request.current === job) request.current = null
    }
  }

  async function handoff() {
    try {
      if (draft.trim() || failedAction !== 'ask') {
        if ((scope !== 'web' || failedAction !== 'ask') && !await beforeSend()) throw new Error('请先保存当前笔记。')
      }
      await call('ai:web-handoff', input(failedAction))
    } catch (issue) { setError(errorMessage(issue)) }
  }

  async function selectSession(id: string) {
    setHistoryOpen(false)
    setLoading(true)
    setError('')
    try {
      const active = await call('ai:conversation', { libraryId, sessionId: id })
      scrollLatest.current = true
      setSessionId(active.session.id)
      setTurns(active.turns)
    } catch (issue) { setError(errorMessage(issue)) }
    finally { setLoading(false) }
  }

  function newConversation() {
    setSessionId(null)
    setTurns([])
    setError('')
    setDraft('')
    setFailedAction('ask')
    composer.current?.focus()
  }

  const websiteLink = (href: string) => {
    void call('link:open', { url: href }).catch(issue => onError(errorMessage(issue)))
  }
  const hasContext = scope === 'web'
    ? '发送问题和同一对话的联网上下文。'
    : '按所选范围发送相关笔记给 ChatGPT。'
  return (
    <aside className="ai-pane" hidden={!visible} aria-label="AI 助手">
      <div className="ai-header">
        <div className="ai-symbol"><Sparkles size={20} /></div>
        <div className="ai-title"><h2>AI 助手</h2><span><i className={account?.connected ? 'connected' : ''} />ChatGPT · {account?.connected ? '已连接' : '未连接'}</span></div>
        <IconButton label="新对话" disabled={busy || loading || (!turns.length && !draft)} onClick={newConversation}><MessageSquarePlus size={17} /></IconButton>
        <IconButton label="对话历史" disabled={busy || loading} onClick={() => setHistoryOpen(true)}><History size={17} /></IconButton>
        <IconButton label="收起 AI 助手" onClick={onClose}><X size={18} /></IconButton>
      </div>
      <div className="ai-feed" ref={feed} onScroll={event => {
        const el = event.currentTarget
        scrollLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
      }}>
        {!account?.connected && <div className="ai-connect">
          <div className="ai-connect-top"><span className="connect-dot" /><strong>连接你的 ChatGPT</strong></div>
          <p>使用账户套餐，检索资料、检查和整理你的笔记。</p>
          <button type="button" className="button connect-button" onClick={onLogin} disabled={!!account?.connecting}>Continue with ChatGPT<ExternalLink size={13} /></button>
        </div>}
        <section className={`quick-tools ${turns.length || pending ? 'compact' : ''}`} aria-label="笔记处理">
          <h3>处理笔记</h3>
          <div className="quick-grid">
            {quickActions.map(({ id, label, detail, icon: Icon }) => <button key={id} disabled={busy || loading || (id === 'integrate' ? !group : !note)}
              onClick={() => void newRequest(id)} title={detail}>
              <span className="quick-icon"><Icon size={17} /></span><strong>{label}</strong><small>{detail}</small>
            </button>)}
          </div>
        </section>
        {!turns.length && !pending && <section className="suggestions" aria-label="提问建议">
          <h3>试着问</h3>
          {(note ? ['这篇笔记有哪些学习重点？', '列出接下来值得查证的问题'] : ['有哪些关于生产管理的笔记？']).map(question =>
            <button key={question} onClick={() => { setDraft(question); setFailedAction('ask'); composer.current?.focus() }}><CircleHelp size={15} /><span>{question}</span><ArrowDownLeft size={14} /></button>)}
        </section>}
        {!!turns.length && <div className="turns">
          {turns.map(turn => {
            const offline = !turn.notes.length && !turn.webSources.length && turn.scope !== 'web'
            return <section className="turn" key={turn.id}>
              <div className="question-bubble"><small>{scopes[turn.scope]}</small><p>{turn.question}</p></div>
              <div className="answer">
                <div className="answer-label"><Sparkles size={15} />{offline ? '本地搜索' : 'ChatGPT'}</div>
                <div className="answer-text prose">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={url => safeLink(url)} skipHtml
                    components={{
                      a: ({ href, children }) => href ? <a href={href} onClick={event => { event.preventDefault(); websiteLink(href) }}>{children}</a> : <span>{children}</span>,
                      img: ({ alt }) => alt ? <span>{alt}</span> : null,
                    }}>{turn.answer}</ReactMarkdown>
                </div>
                {turn.notes.length > 0 && <div className="answer-sources"><h4>参考笔记</h4>{turn.notes.map(source => <button key={source.id} onClick={() => onSource(source)}
                  title={[...source.path, source.title].join(' / ')}><BookOpen size={14} /><span>{source.label}. {source.title}</span></button>)}</div>}
                {turn.webSources.length > 0 && <div className="answer-sources"><h4>网页来源</h4>{turn.webSources.map(source => <button key={source.url} onClick={() => websiteLink(source.url)} title={source.url}>
                  <ExternalLink size={14} /><span>{source.title}</span></button>)}</div>}
                {!offline && <div className="answer-actions">
                  <IconButton label="复制回答" onClick={() => onCopy(turn)}><Copy size={15} /></IconButton>
                  <button title={note?.title} disabled={!note} onClick={() => void onAppend(turn)}><PenLine size={14} />追加到笔记</button>
                  <button onClick={() => void onNewNote(turn)}><FilePlus2 size={14} />另存笔记</button>
                </div>}
              </div>
            </section>
          })}
        </div>}
        {pending && <section className="turn" aria-busy="true">
          <div className="question-bubble"><small>{scopes[pending.scope]}</small><p>{pending.question}</p></div>
          <div className="answer">
            <div className="answer-label"><Sparkles size={15} />{canceling ? '正在停止' : 'ChatGPT 正在处理'}</div>
            <p className="streamed-text">{pending.answer || '正在准备相关资料…'}</p>
          </div>
        </section>}
        {error && <p className="ai-error" role="alert">{error}</p>}
      </div>
      <div className="ai-bottom">
        <form className="composer" onSubmit={event => { event.preventDefault(); void newRequest('ask') }}>
          <div className="composer-scope">
            {scope === 'web' ? <Globe2 size={15} /> : <BookOpen size={15} />}
            <select aria-label="AI 提问范围" value={scope} disabled={busy} onChange={event => setSelectedScope(event.target.value as Scope)}>
              <option value="note" disabled={!note}>{scopes.note}</option>
              <option value="group" disabled={!group}>{scopes.group}</option>
              <option value="library">{scopes.library}</option>
              <option value="web">{scopes.web}</option>
            </select>
          </div>
          <textarea ref={composer} aria-label="向 ChatGPT 提问" value={draft} onChange={event => { setDraft(event.target.value); setFailedAction('ask') }}
            disabled={busy} rows={2} maxLength={4000} placeholder={scope === 'web' ? '输入要查找的公开资料…' : '问一个问题，或让 AI 帮你提炼重点…'}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void newRequest('ask')
              }
            }} />
          <div className="composer-actions">
            <button type="button" className="web-handoff" title="复制当前问题及相关资料到剪贴板，打开 ChatGPT 网页后可手动粘贴" disabled={busy || loading} onClick={() => void handoff()}>
              <ExternalLink size={13} />网页继续
            </button>
            {pending
              ? <IconButton className="send-button" label="停止生成" disabled={canceling} onClick={() => {
                if (!request.current) return
                request.current.canceled = true
                setCanceling(true)
                void call('ai:cancel', { requestId: request.current.id }).catch(issue => setError(errorMessage(issue)))
              }}><Square size={15} /></IconButton>
              : <button type="submit" className="icon-button send-button" aria-label="发送问题" disabled={loading || !draft.trim()}><ArrowUp size={19} /></button>}
          </div>
        </form>
        <p className="ai-disclosure">{hasContext}</p>
      </div>
      {historyOpen && <Modal title="对话历史" onDismiss={() => setHistoryOpen(false)}>
        <div className="dialog-body">
          {sessions.length ? <div className="dialog-list">{sessions.map(item => <button key={item.id} className={item.id === sessionId ? 'active' : ''}
            onClick={() => void selectSession(item.id)}><History size={16} /><span>{item.title}</span><small>{shortDate(item.updatedAt)}</small></button>)}</div> : <p className="muted">还没有保存的对话。</p>}
        </div>
      </Modal>}
    </aside>
  )
}
