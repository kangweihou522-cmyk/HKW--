import { createContext, useContext, useState } from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { Heading } from '@tiptap/extension-heading'
import { Plugin } from '@tiptap/pm/state'
import { NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import type { NodeViewProps } from '@tiptap/react'
import { BookOpen, Copy, Link2, Pencil } from 'lucide-react'
import { call, errorMessage } from './api'
import { citationText } from './Sources'
import { Modal } from './ui'
import { assetUrl, imageAsPng, needsImageConversion } from './media'
import type { Citation, Figure, NoteLink } from './types'

type NodeActions = {
  workspaceId: string
  reading: boolean
  openCitation: (cite: Citation, replace?: (next: Citation) => void) => void
  pickCitation: (accept: (cite: Citation) => void, initial?: Citation | null) => void
  openNote: (link: NoteLink) => void
  notify: (message: string, error?: boolean) => void
}
export const DocumentActions = createContext<NodeActions | null>(null)

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const assetPattern = /^[a-f0-9]{64}\.(png|jpg|webp|gif)$/

export const AnchoredHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      anchor: {
        default: null,
        parseHTML: element => element.getAttribute('data-note-anchor'),
        renderHTML: ({ anchor }) => uuid.test(String(anchor)) ? { 'data-note-anchor': anchor } : {},
      },
    }
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() || []),
      new Plugin({
        appendTransaction(transactions, _previous, state) {
          if (!transactions.some(change => change.docChanged)) return null
          const result = state.tr
          const used = new Set<string>()
          state.doc.descendants((node, pos) => {
            if (node.type.name !== 'heading') return
            let anchor = node.attrs.anchor
            if (typeof anchor !== 'string' || !uuid.test(anchor) || used.has(anchor)) {
              anchor = crypto.randomUUID()
              result.setNodeMarkup(pos, undefined, { ...node.attrs, anchor }, node.marks)
            }
            used.add(anchor)
          })
          return result.docChanged ? result : null
        },
      }),
    ]
  },
})

function readPayload(element: HTMLElement) {
  try { return JSON.parse(element.dataset.zhiyePayload || '') }
  catch { return null }
}

function CitationView({ node, updateAttributes }: NodeViewProps) {
  const actions = useContext(DocumentActions)!
  const cite = node.attrs as Citation
  return <NodeViewWrapper as="span" className="document-citation" contentEditable={false}>
    <button type="button" title={citationText(cite)} onClick={() => actions.openCitation(cite, actions.reading ? undefined : replacement => updateAttributes(replacement))}>
      <BookOpen size={13} /><span>{citationText(cite)}</span>
    </button>
  </NodeViewWrapper>
}

function NoteLinkView({ node }: NodeViewProps) {
  const actions = useContext(DocumentActions)!
  const link = node.attrs as NoteLink
  return <NodeViewWrapper as="span" className="document-citation note-reference" contentEditable={false}>
    <button type="button" title={link.label} onClick={() => actions.openNote(link)}><Link2 size={13} /><span>{link.label}</span></button>
  </NodeViewWrapper>
}

function FigureView({ node, updateAttributes }: NodeViewProps) {
  const actions = useContext(DocumentActions)!
  const figure = node.attrs as Figure
  const [form, setForm] = useState(false)
  const [caption, setCaption] = useState(figure.caption)
  const [width, setWidth] = useState(figure.width)
  async function copyImage() {
    try {
      const png = needsImageConversion(figure.assetId) ? await imageAsPng(actions.workspaceId, figure.assetId) : undefined
      await call('asset:copy-image', { id: figure.assetId, png })
      actions.notify('图片已复制。')
    } catch (issue) { actions.notify(errorMessage(issue), true) }
  }
  return <NodeViewWrapper as="figure" className="note-figure" contentEditable={false} style={{ width: `${figure.width}%` }}>
    <img src={assetUrl(actions.workspaceId, figure.assetId)} alt={figure.caption || '笔记图片'} draggable={false} loading="lazy" />
    <figcaption>
      {figure.caption && <span>{figure.caption}</span>}
      {figure.citation && <button className="inline-citation" type="button" onClick={() => actions.openCitation(figure.citation!, actions.reading ? undefined : cite => updateAttributes({ citation: cite }))}>
        <BookOpen size={14} />{citationText(figure.citation)}
      </button>}
    </figcaption>
    <div className="figure-actions">
      <button type="button" onClick={() => void copyImage()}><Copy size={14} />复制图片</button>
      {!actions.reading && <>
        <button type="button" onClick={() => { setCaption(figure.caption); setWidth(figure.width); setForm(true) }}><Pencil size={14} />图题与大小</button>
        <button type="button" onClick={() => actions.pickCitation(cite => updateAttributes({ citation: cite }), figure.citation)}><BookOpen size={14} />{figure.citation ? '编辑图片出处' : '关联图片出处'}</button>
      </>}
    </div>
    {form && <Modal title="图题与大小" onDismiss={() => setForm(false)}>
      <form className="dialog-body" onSubmit={event => { event.preventDefault(); updateAttributes({ caption: caption.trim(), width }); setForm(false) }}>
        <label className="field">图题<input autoFocus value={caption} maxLength={600} onChange={event => setCaption(event.target.value)} /></label>
        <label className="field">显示宽度 {width}%<input type="range" min={25} max={100} step={5} value={width} onChange={event => setWidth(Number(event.target.value))} /></label>
        <div className="dialog-actions"><button className="button primary" type="submit">保存图片设置</button></div>
      </form>
    </Modal>}
  </NodeViewWrapper>
}

export const CitationNode = Node.create<{ workspaceId: string }>({
  name: 'citation',
  inline: true,
  group: 'inline',
  atom: true,
  addOptions: () => ({ workspaceId: '' }),
  addAttributes() {
    return { refId: { default: null }, label: { default: '' }, pdfId: { default: null }, pageIndex: { default: null }, pageLabel: { default: '' }, locator: { default: '' }, excerpt: { default: '' } }
  },
  parseHTML() {
    return [{
      tag: 'span[data-zhiye-citation]',
      getAttrs: element => {
        const value = readPayload(element)
        return element.dataset.zhiyeCitation === this.options.workspaceId && uuid.test(value?.refId) ? value : false
      },
    }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-zhiye-citation': this.options.workspaceId, 'data-zhiye-payload': JSON.stringify(node.attrs) }, `〔${citationText(node.attrs as Citation)}〕`]
  },
  renderText({ node }) { return `〔${citationText(node.attrs as Citation)}〕` },
  addNodeView: () => ReactNodeViewRenderer(CitationView),
})

export const NoteLinkNode = Node.create<{ workspaceId: string }>({
  name: 'noteLink',
  inline: true,
  group: 'inline',
  atom: true,
  addOptions: () => ({ workspaceId: '' }),
  addAttributes() { return { noteId: { default: null }, anchor: { default: null }, label: { default: '' } } },
  parseHTML() {
    return [{
      tag: 'span[data-zhiye-note-link]',
      getAttrs: element => {
        const value = readPayload(element)
        return element.dataset.zhiyeNoteLink === this.options.workspaceId && uuid.test(value?.noteId) ? value : false
      },
    }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-zhiye-note-link': this.options.workspaceId, 'data-zhiye-payload': JSON.stringify(node.attrs) }, node.attrs.label]
  },
  renderText({ node }) { return node.attrs.label },
  addNodeView: () => ReactNodeViewRenderer(NoteLinkView),
})

export const FigureNode = Node.create<{ workspaceId: string }>({
  name: 'figure',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions: () => ({ workspaceId: '' }),
  addAttributes() {
    return { assetId: { default: null }, caption: { default: '' }, width: { default: 100 }, citation: { default: null } }
  },
  parseHTML() {
    return [{
      tag: 'figure[data-zhiye-figure]',
      getAttrs: element => {
        const value = readPayload(element)
        return element.dataset.zhiyeFigure === this.options.workspaceId && assetPattern.test(value?.assetId) ? value : false
      },
    }]
  },
  renderHTML({ node }) {
    const item = node.attrs as Figure
    const url = assetPattern.test(item.assetId) ? `zhiye-media://${this.options.workspaceId}/${item.assetId}` : ''
    return ['figure', mergeAttributes({ 'data-zhiye-figure': this.options.workspaceId, 'data-zhiye-payload': JSON.stringify(item) }),
      ['img', { src: url, alt: item.caption }], ['figcaption', {}, item.caption || '图片']]
  },
  renderText({ node }) { return [node.attrs.caption, node.attrs.citation?.label].filter(Boolean).join(' ') },
  addNodeView: () => ReactNodeViewRenderer(FigureView),
})
