import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, CornerDownLeft, FileText, Search } from 'lucide-react'
import { call, errorMessage } from './api'
import { Modal } from './ui'
import type { SearchResult } from './types'

function preview(excerpt: string, query: string) {
  const term = query.trim().toLowerCase()
  const index = excerpt.toLowerCase().indexOf(term)
  if (index < 0 || !term) return excerpt || '正文为空'
  return <>{excerpt.slice(0, index)}<mark>{excerpt.slice(index, index + term.length)}</mark>{excerpt.slice(index + term.length)}</>
}

export function SearchDialog({ libraryId, groupId, onDismiss, onOpen }: {
  libraryId: string
  groupId: string | null
  onDismiss: () => void
  onOpen: (result: SearchResult) => void
}) {
  const [query, setQuery] = useState('')
  const [limitGroup, setLimitGroup] = useState(false)
  const [results, setResults] = useState<SearchResult[]>([])
  const [error, setError] = useState('')
  const [active, setActive] = useState(0)
  const focused = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let valid = true
    const timer = setTimeout(() => {
      if (!query.trim()) return
      void call('search', { libraryId, groupId: limitGroup ? groupId : null, query }).then(items => {
        if (!valid) return
        setResults(items)
        setActive(0)
      }).catch(issue => { if (valid) setError(errorMessage(issue)) })
    }, 110)
    return () => { valid = false; clearTimeout(timer) }
  }, [libraryId, groupId, limitGroup, query])

  useEffect(() => { if (active > 0) focused.current?.scrollIntoView({ block: 'nearest' }) }, [active])
  return (
    <Modal title="搜索笔记" onDismiss={onDismiss} className="search-dialog">
      <div className="dialog-body">
        <div className="search-field"><Search size={21} /><input autoFocus maxLength={300} placeholder="输入标题、正文关键词或分组名称"
          aria-label="搜索关键词" aria-controls="search-results" value={query}
          onChange={event => { setQuery(event.target.value); setResults([]); setError('') }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || !results.length) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setActive(current => (current + results.length + (event.key === 'ArrowDown' ? 1 : -1)) % results.length)
            }
            if (event.key === 'Enter') { event.preventDefault(); onOpen(results[active]) }
          }} /></div>
        <div className="search-filters" aria-label="搜索范围">
          <button aria-pressed={!limitGroup} onClick={() => { if (limitGroup) { setLimitGroup(false); setResults([]) } }}>当前知识库</button>
          {groupId && <button aria-pressed={limitGroup} onClick={() => { if (!limitGroup) { setLimitGroup(true); setResults([]) } }}>当前分组及子分组</button>}
        </div>
        <div className="search-results" id="search-results" aria-live="polite">
          {error ? <p className="form-error">{error}</p> : results.length ? results.map((item, index) =>
            <button key={item.id} ref={index === active ? focused : undefined} className={`search-result ${index === active ? 'active' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => onOpen(item)}>
              <FileText size={19} /><span><strong>{item.title}</strong><small>{item.path.join(' / ') || '未分组'}</small><span className="search-excerpt">{preview(item.excerpt, query)}</span></span>
              {index === active && <CornerDownLeft size={15} className="search-enter" />}
            </button>) : <p className="search-empty">{query.trim() ? '没有匹配结果，试试更短或更具体的词。' : '试试「保育」「数据口径」或分组名称。'}</p>}
        </div>
      </div>
      <div className="search-footer"><span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd>选择</span><span><kbd><CornerDownLeft size={11} /></kbd>打开</span><span><kbd>Esc</kbd>关闭</span></div>
    </Modal>
  )
}
