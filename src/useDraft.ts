import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSONContent } from '@tiptap/react'
import { call, errorMessage } from './api'
import type { Note, NoteSummary } from './types'

type SaveStatus = 'saved' | 'pending' | 'saving' | 'error'
type Draft = { note: Note; change: number; saved: number }

export function useDraft(onSaved: (note: NoteSummary) => void, beforeClose: () => Promise<void>) {
  const current = useRef<Draft | null>(null)
  const running = useRef<Promise<boolean> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [note, setNote] = useState<Note | null>(null)
  const [status, setStatus] = useState<SaveStatus>('saved')
  const [saveError, setSaveError] = useState('')

  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current)
    if (running.current) return running.current
    const task = (async () => {
      const draft = current.current
      if (!draft || draft.saved === draft.change) return true
      setStatus('saving')
      try {
        while (draft.saved !== draft.change) {
          const change = draft.change
          const { id, revision, title, body } = draft.note
          const saved = await call('note:save', { id, revision, title, body })
          draft.saved = change
          draft.note = { ...draft.note, revision: saved.revision, updatedAt: saved.updatedAt }
          setNote(draft.note)
          onSaved(saved)
        }
        setStatus('saved')
        setSaveError('')
        return true
      } catch (error) {
        setStatus('error')
        setSaveError(errorMessage(error))
        return false
      }
    })()
    running.current = task
    void task.then(() => { if (running.current === task) running.current = null })
    return task
  }, [onSaved])

  const load = useCallback((loaded: Note | null) => {
    clearTimeout(timer.current)
    current.current = loaded ? { note: loaded, change: 0, saved: 0 } : null
    setNote(loaded)
    setStatus('saved')
    setSaveError('')
  }, [])

  function update(patch: { title?: string; body?: JSONContent; contentText?: string }) {
    const draft = current.current
    if (!draft) return
    draft.change++
    draft.note = { ...draft.note, ...patch }
    setNote(draft.note)
    setStatus('pending')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush() }, 350)
  }

  function patchMetadata(meta: NoteSummary) {
    const draft = current.current
    if (!draft || draft.note.id !== meta.id) return
    draft.note = { ...draft.note, groupId: meta.groupId, pinned: meta.pinned }
    setNote(draft.note)
  }

  useEffect(() => window.zhiye.onClose(() => {
    void beforeClose().catch(() => {}).then(flush).then(saved => window.zhiye.finishClose(saved))
  }), [flush, beforeClose])

  useEffect(() => () => clearTimeout(timer.current), [])
  return { note, status, saveError, load, update, patchMetadata, flush }
}
