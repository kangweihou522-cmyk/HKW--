import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink } from 'lucide-react'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { call, errorMessage } from './api'
import { IconButton, Modal } from './ui'
import type { PDFDocumentProxy } from 'pdfjs-dist'

GlobalWorkerOptions.workerSrc = worker

export default function PdfViewer({ workspaceId, id, title, page, onClose }: { workspaceId: string; id: string; title: string; page: number; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [current, setCurrent] = useState(page)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  useEffect(() => {
    const directory = new URL('./pdfjs/', document.baseURI).href
    const loading = getDocument({
      url: `zhiye-media://${workspaceId}/${id}`, cMapUrl: directory + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: directory + 'standard_fonts/', wasmUrl: directory + 'wasm/', iccUrl: directory + 'iccs/',
      // PDF data is local. Fetch its supporting resources in the same renderer.
      useWorkerFetch: false, useSystemFonts: true, enableXfa: false,
    })
    let alive = true
    void loading.promise.then(document => {
      if (!alive) return
      setCurrent(Math.min(Math.max(1, page), document.numPages))
      setPdf(document)
    }).catch(issue => { if (alive) { setError(errorMessage(issue)); setBusy(false) } })
    return () => {
      alive = false
      void loading.destroy().catch(() => {})
    }
  }, [workspaceId, id, page])
  useEffect(() => {
    if (!pdf || !canvas.current) return
    let alive = true
    let painting: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined
    setBusy(true)
    setError('')
    void pdf.getPage(current).then(sheet => {
      if (!alive || !canvas.current) return
      const base = sheet.getViewport({ scale: 1 })
      const scale = Math.min(1.9, 1100 / base.width, 2600 / base.height)
      const viewport = sheet.getViewport({ scale })
      const surface = canvas.current
      surface.width = Math.ceil(viewport.width)
      surface.height = Math.ceil(viewport.height)
      painting = sheet.render({ canvas: surface, viewport })
      return painting.promise
    }).then(() => { if (alive) setBusy(false) })
      .catch(issue => { if (alive) { setBusy(false); setError(errorMessage(issue)) } })
    return () => { alive = false; painting?.cancel() }
  }, [pdf, current])
  return <Modal title={title} onDismiss={onClose} className="pdf-dialog">
    <div className="pdf-controls">
      <IconButton label="PDF 上一页" disabled={!pdf || current <= 1} onClick={() => setCurrent(value => value - 1)}><ArrowLeft size={17} /></IconButton>
      <label>页序 <input aria-label="PDF 页序" type="number" key={current} defaultValue={current} min={1} max={pdf?.numPages || 1} disabled={!pdf}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
        onBlur={event => { if (pdf) setCurrent(Math.min(Math.max(1, Number(event.currentTarget.value) || 1), pdf.numPages)) }} /> / {pdf?.numPages || '—'}</label>
      <IconButton label="PDF 下一页" disabled={!pdf || current >= pdf.numPages} onClick={() => setCurrent(value => value + 1)}><ArrowRight size={17} /></IconButton>
      <button className="button outline pdf-external" onClick={() => void call('asset:open-pdf', { id }).catch(issue => setError(errorMessage(issue)))}><ExternalLink size={14} />用系统查看器打开</button>
    </div>
    <div className="pdf-sheet">
      {busy && <p className="muted" role="status">正在读取 PDF…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <canvas ref={canvas} aria-label={`PDF 第 ${current} 页`} hidden={busy || !!error} />
    </div>
  </Modal>
}
