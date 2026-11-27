import type { Commands, Group, NoteSummary, Turn } from './types'

declare global {
  interface Window {
    zhiye: {
      invoke<K extends keyof Commands>(method: K, data: Commands[K][0]): Promise<{ ok: true; value: Commands[K][1] } | { ok: false; error: string }>
      onAiDelta(listener: (value: { requestId: string; delta: string }) => void): () => void
      onClose(listener: () => void): () => void
      finishClose(saved: boolean): void
    }
  }
}

export async function call<K extends keyof Commands>(method: K, data: Commands[K][0]): Promise<Commands[K][1]> {
  const result = await window.zhiye.invoke(method, data)
  if (!result.ok) throw new Error(result.error)
  return result.value
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
const shortDateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
export const longDate = (value: number) => dateFormat.format(value)
export const shortDate = (value: number) => shortDateFormat.format(value)

export function groupPath(groups: Group[], id: string | null) {
  const path: Group[] = []
  const map = new Map(groups.map(group => [group.id, group]))
  for (let current = id ? map.get(id) : undefined; current; current = current.parentId ? map.get(current.parentId) : undefined) {
    path.unshift(current)
  }
  return path
}

export function sortNotes(notes: NoteSummary[]) {
  return [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

const markdownLabel = (label: string) => label.replace(/[\[\]\\\r\n]/g, ' ').trim()

export function turnMarkdown(turn: Turn) {
  const text = turn.answer.replace(/\[笔记(\d+)\]/g, '〔笔记$1〕')
  const sources = turn.webSources.map(source => `- [${markdownLabel(source.title)}](<${source.url}>)`)
  const notes = turn.notes.map(note => `- 〔笔记${note.label}〕${[...note.path, note.title].map(markdownLabel).join(' / ')}`)
  return [
    text,
    ...(notes.length ? ['### 参考笔记', ...notes] : []),
    ...(sources.length ? ['### 网页来源', ...sources] : []),
  ].join('\n\n')
}
