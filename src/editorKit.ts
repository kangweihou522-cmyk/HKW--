import { StarterKit } from '@tiptap/starter-kit'
import { Highlight } from '@tiptap/extension-highlight'
import { Placeholder } from '@tiptap/extension-placeholder'
import { TableKit } from '@tiptap/extension-table'
import { TaskList } from '@tiptap/extension-task-list'
import { TaskItem } from '@tiptap/extension-task-item'
import { AnchoredHeading, CitationNode, FigureNode, NoteLinkNode } from './documentNodes'
import { Markdown, MarkdownManager } from '@tiptap/markdown'

export function safeLink(raw: string | undefined) {
  if (!raw) return ''
  try {
    const url = new URL(raw)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* The address is not an absolute link. */ }
  return ''
}

export const editorExtensions = [
  StarterKit.configure({
    heading: false,
    link: { openOnClick: false, defaultProtocol: 'https', isAllowedUri: url => Boolean(safeLink(url)) },
  }),
  AnchoredHeading.configure({ levels: [1, 2, 3] }),
  Highlight,
  Placeholder.configure({ placeholder: '开始写下你的想法和资料…' }),
  TableKit.configure({ table: { resizable: true, renderWrapper: true, allowTableNodeSelection: true } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Markdown,
]

const markdown = new MarkdownManager({ extensions: editorExtensions })
export function markdownDocument(text: string) {
  return markdown.parse(text)
}

export function extensionsForWorkspace(workspaceId: string) {
  return [
    ...editorExtensions, CitationNode.configure({ workspaceId }),
    NoteLinkNode.configure({ workspaceId }), FigureNode.configure({ workspaceId }),
  ]
}
