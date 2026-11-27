import { useState } from 'react'
import type { Editor } from '@tiptap/react'
import { Rows2, Merge, Split, Trash2 } from 'lucide-react'
import { Modal } from './ui'

export function TableActions({ editor, close, context = false }: { editor: Editor; close?: () => void; context?: boolean }) {
  const actions = [
    { name: '上方插行', command: () => editor.chain().focus().addRowBefore().run() },
    { name: '下方插行', command: () => editor.chain().focus().addRowAfter().run() },
    { name: '左侧插列', command: () => editor.chain().focus().addColumnBefore().run() },
    { name: '右侧插列', command: () => editor.chain().focus().addColumnAfter().run() },
    { name: '合并单元格', command: () => editor.chain().focus().mergeCells().run(), disabled: !editor.can().mergeCells(), icon: Merge },
    { name: '拆分单元格', command: () => editor.chain().focus().splitCell().run(), disabled: !editor.can().splitCell(), icon: Split },
    { name: '切换表头', command: () => editor.chain().focus().toggleHeaderRow().run(), icon: Rows2 },
    { name: '删除行', command: () => editor.chain().focus().deleteRow().run() },
    { name: '删除列', command: () => editor.chain().focus().deleteColumn().run() },
    { name: '删除表格', command: () => editor.chain().focus().deleteTable().run(), icon: Trash2 },
  ]
  return <div className={context ? 'table-actions-context' : 'table-tools'} role="toolbar" aria-label="表格操作">
    {!context && <strong>表格</strong>}
    {actions.map(({ name, command, disabled, icon: Icon }) => <button type="button" key={name} disabled={disabled}
      onMouseDown={event => event.preventDefault()} onClick={() => { command(); close?.() }}
      className={name === '删除表格' ? 'danger-text' : ''}>{Icon && <Icon size={13} />}{name}</button>)}
  </div>
}

export function InsertTable({ close, editor }: { close: () => void; editor: Editor }) {
  const [rows, setRows] = useState(3)
  const [cols, setCols] = useState(3)
  const [header, setHeader] = useState(true)
  return <Modal title="插入表格" onDismiss={close}><form className="dialog-body" onSubmit={event => {
    event.preventDefault()
    if (editor.chain().focus().insertTable({ rows, cols, withHeaderRow: header }).run()) close()
  }}>
    <div className="source-form-columns"><label className="field">行数<input autoFocus type="number" min={1} max={30} value={rows} onChange={event => setRows(Number(event.target.value))} /></label>
      <label className="field">列数<input type="number" min={1} max={16} value={cols} onChange={event => setCols(Number(event.target.value))} /></label></div>
    <label className="checkbox-field"><input type="checkbox" checked={header} onChange={event => setHeader(event.target.checked)} />首行为表头</label>
    <div className="dialog-actions"><button className="button primary" type="submit" disabled={!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || rows > 30 || cols < 1 || cols > 16}>插入</button></div>
  </form></Modal>
}
