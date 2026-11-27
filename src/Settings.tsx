import { useEffect, useState } from 'react'
import { ArchiveRestore, Copy, Database, Download, ExternalLink, FolderInput, FolderOpen, LogOut, Plus, RefreshCw, Sparkles, Upload } from 'lucide-react'
import { call, errorMessage } from './api'
import { Modal } from './ui'
import type { Account, DataLocation, Model } from './types'

type Props = {
  startTab: 'chat' | 'data'
  account: Account | null
  accountError: string
  refresh: () => Promise<void>
  login: (args: { accountId?: string; newAccount?: boolean }) => Promise<void>
  dismiss: () => void
  libraryTitle: string
  backup: () => Promise<void>
  restore: () => Promise<void>
  notify: (message: string) => void
  beforeStorage: () => Promise<void>
}

export function Settings({ startTab, account, accountError, refresh, login, dismiss, libraryTitle, backup, restore, notify, beforeStorage }: Props) {
  const [tab, setTab] = useState(startTab)
  const [models, setModels] = useState<Model[]>([])
  const [location, setLocation] = useState<DataLocation | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void call('data:location', undefined).then(setLocation).catch(issue => setError(errorMessage(issue)))
  }, [])
  useEffect(() => {
    let valid = true
    if (!account?.connected || tab !== 'chat') return
    void call('ai:models', undefined).then(items => { if (valid) setModels(items) })
      .catch(issue => { if (valid) setError(errorMessage(issue)) })
      .finally(() => { if (valid) void refresh() })
    return () => { valid = false }
  }, [account?.connected, account?.selectedId, tab])

  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setMessage('')
    setError('')
    try { await task() }
    catch (issue) { setError(errorMessage(issue)) }
    finally { setBusy(false) }
  }

  return (
    <Modal title="设置与备份" onDismiss={busy ? () => {} : dismiss} className="settings-dialog">
      <div className="dialog-body">
        <div className="settings-tabs">
          <button aria-pressed={tab === 'chat'} onClick={() => { setTab('chat'); setError(''); setMessage('') }}><Sparkles size={17} />ChatGPT 账户</button>
          <button aria-pressed={tab === 'data'} onClick={() => { setTab('data'); setError(''); setMessage('') }}><Database size={17} />本地数据</button>
        </div>
        {tab === 'chat' ? <section className="settings-section">
          <div className="setting-title">
            <div><h3>连接 ChatGPT</h3><p>在默认浏览器授权，符合条件的 AI 请求使用你的 ChatGPT 套餐。</p></div>
            <span className={`connection-badge ${account?.connected ? 'online' : ''}`}>{account?.connecting ? '等待授权' : account?.connected ? '已授权' : '未授权'}</span>
          </div>
          <ol className="connection-steps" aria-label="连接验证">
            {[
              ['授权', account?.connected],
              ['模型列表', account?.modelsReady],
              ['普通推理', account?.inferenceVerified],
              ['联网检索', account?.webVerified],
            ].map(([label, ready]) => <li key={String(label)} className={ready ? 'verified' : ''}>{label} · {ready ? '通过' : '待验证'}</li>)}
          </ol>
          {!!account?.accounts.length && <label className="field">已添加的账户
            <select value={account.selectedId || ''} disabled={busy || account.connecting} onChange={event => {
              const accountId = event.target.value
              setModels([])
              void run(async () => { await call('ai:select', { accountId }); await refresh() })
            }}>
              {account.accounts.map(item => <option key={item.id} value={item.id}>{item.label}{item.signedIn ? '' : '（待重新授权）'}</option>)}
            </select>
          </label>}
          {account?.connecting && <p className="settings-feedback" role="status">请在浏览器完成登录和授权，然后回到知页。</p>}
          {!account?.connected && <button className="button connect-button" disabled={busy || !!account?.connecting}
            onClick={() => void run(() => login({}))}>Continue with ChatGPT<ExternalLink size={14} /></button>}
          {account?.connected && <>
            <label className="field">账户可用模型
              <div className="field-row">
                <select disabled={busy || !models.length} value={account.selectedModel || ''} onChange={event => {
                  const model = event.target.value
                  void run(async () => { await call('ai:model', { model }); await refresh(); setMessage('已更新模型。') })
                }}>
                  <option value="" disabled>{models.length ? `默认（${models[0].label}）` : account.selectedModel || '正在读取账户模型'}</option>
                  {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select>
                <button className="button outline" disabled={busy} onClick={() => void run(async () => { try { setModels(await call('ai:models', undefined)) } finally { await refresh() } })}><RefreshCw size={15} />刷新</button>
              </div>
            </label>
            <div className="settings-actions">
              <button className="button primary" disabled={busy} onClick={() => void run(async () => {
                try {
                  await call('ai:test', undefined)
                  setMessage('已收到 ChatGPT 的完整测试响应。')
                } finally { await refresh() }
              })}>测试连接</button>
              <button className="button outline" disabled={busy} onClick={() => void run(async () => {
                try {
                  await call('ai:test-web', undefined)
                  setMessage('联网检索已返回可核对的网页来源。')
                } finally { await refresh() }
              })}>测试联网检索</button>
              <button className="button outline" disabled={busy || account.connecting} onClick={() => void run(() => login({ newAccount: true }))}><Plus size={15} />添加账户</button>
              <button className="button ghost" disabled={busy || account.connecting} onClick={() => void run(async () => {
                const result = await call('ai:sign-out', undefined)
                await refresh()
                notify(result.remoteRevocationConfirmed ? '已退出当前 ChatGPT 账户。' : '已在本机退出。远程会话的撤销状态未确认。')
              })}><LogOut size={15} />退出账户</button>
            </div>
            {account.inferenceVerified && <p className="settings-feedback">本次运行的推理连接已通过测试。</p>}
          </>}
          {account?.diagnostic && <div className="ai-diagnostic">
            <small>{account.diagnostic.message}</small>
            <small>{[account.diagnostic.code, account.diagnostic.requestId].filter(Boolean).join(' · ')}</small>
            <button className="button outline" onClick={() => void run(async () => {
              const detail = account.diagnostic!
              await call('clipboard:write', { text: JSON.stringify({
                step: detail.step, stage: detail.stage, http: detail.status, code: detail.code,
                parameter: detail.param, requestId: detail.requestId, time: new Date(detail.at).toISOString(),
              }, null, 2) })
              setMessage('已复制脱敏诊断。')
            })}><Copy size={14} />复制诊断</button>
          </div>}
          <button className="text-link" onClick={() => void run(() => call('link:open', { url: 'https://chatgpt.com/settings/usage' }))}>在 ChatGPT 查看套餐用量 <ExternalLink size={13} /></button>
        </section> : <section className="settings-section">
          <div className="setting-title"><div><h3>工作区保存位置</h3><p>笔记、引文、图片和 PDF 一起保存在此工作区。</p></div></div>
          <div className="data-path" title={location?.location}>{location?.location || '正在查找数据目录…'}</div>
          {location?.error && <p className="form-error">上次工作区未能打开。{location.error}</p>}
          <div className="settings-actions">
            <button className="button primary" disabled={busy || !location?.ready} onClick={() => void run(async () => {
              await beforeStorage()
              await call('workspace:move', undefined)
            })}><FolderInput size={16} />选择保存位置并迁移</button>
            <button className="button outline" disabled={busy} onClick={() => void run(async () => {
              await beforeStorage()
              await call('workspace:open', undefined)
            })}><FolderOpen size={16} />打开已有工作区</button>
            <button className="button outline" disabled={busy} onClick={() => void run(async () => {
              await beforeStorage()
              await call('workspace:new', undefined)
            })}><Plus size={16} />新建工作区</button>
            <button className="button ghost" disabled={busy || !location?.ready} onClick={() => void run(() => call('data:open', undefined))}>打开数据目录</button>
          </div>
          <hr />
          <div className="setting-title"><div><h3>跨电脑续做</h3><p>用一个 .zhiye 文件带走整个工作区及最近编辑或阅读的位置。</p></div></div>
          <div className="settings-actions">
            <button className="button primary" disabled={busy || !location?.ready} onClick={() => void run(async () => {
              await beforeStorage()
              if (await call('workspace:pack', undefined)) setMessage('工作区已打包。')
            })}><Download size={16} />打包迁移</button>
            <button className="button outline" disabled={busy} onClick={() => void run(async () => {
              await beforeStorage()
              await call('workspace:restore', undefined)
            })}><ArchiveRestore size={16} />打开工作区包</button>
          </div>
          <details className="legacy-backup">
            <summary>旧版 JSON 导入与导出</summary>
            <p className="muted">支持旧版单库备份。含附件、引文或笔记链接的库使用工作区包。</p>
            <div className="settings-actions">
              <button className="button outline" onClick={() => void run(backup)} disabled={busy || !libraryTitle}><Download size={15} />导出当前知识库</button>
              <button className="button outline" onClick={() => void run(restore)} disabled={busy || !location?.ready}><Upload size={15} />从备份导入</button>
            </div>
          </details>
        </section>}
        {(error || (tab === 'chat' && (accountError || account?.error))) && <p className="form-error" role="alert">{error || accountError || account?.error}</p>}
        {message && <p className="settings-feedback" role="status">{message}</p>}
      </div>
    </Modal>
  )
}
