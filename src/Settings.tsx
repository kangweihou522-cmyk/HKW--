import { useEffect, useState } from 'react'
import { Database, Download, ExternalLink, FolderOpen, LogOut, Plus, RefreshCw, Sparkles, Upload } from 'lucide-react'
import { call, errorMessage } from './api'
import { Modal } from './ui'
import type { Account, Model } from './types'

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
}

export function Settings({ startTab, account, accountError, refresh, login, dismiss, libraryTitle, backup, restore, notify }: Props) {
  const [tab, setTab] = useState(startTab)
  const [models, setModels] = useState<Model[]>([])
  const [location, setLocation] = useState('')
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
    <Modal title="设置与备份" onDismiss={dismiss} className="settings-dialog">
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
                <button className="button outline" disabled={busy} onClick={() => void run(async () => setModels(await call('ai:models', undefined)))}><RefreshCw size={15} />刷新</button>
              </div>
            </label>
            <div className="settings-actions">
              <button className="button primary" disabled={busy} onClick={() => void run(async () => {
                await call('ai:test', undefined)
                await refresh()
                setMessage('已收到 ChatGPT 的完整测试响应。')
              })}>测试连接</button>
              <button className="button outline" disabled={busy || account.connecting} onClick={() => void run(() => login({ newAccount: true }))}><Plus size={15} />添加账户</button>
              <button className="button ghost" disabled={busy || account.connecting} onClick={() => void run(async () => {
                const result = await call('ai:sign-out', undefined)
                await refresh()
                notify(result.remoteRevocationConfirmed ? '已退出当前 ChatGPT 账户。' : '已在本机退出。远程会话的撤销状态未确认。')
              })}><LogOut size={15} />退出账户</button>
            </div>
            {account.inferenceVerified && <p className="settings-feedback">本次运行的推理连接已通过测试。</p>}
          </>}
          <button className="text-link" onClick={() => void run(() => call('link:open', { url: 'https://chatgpt.com/settings/usage' }))}>在 ChatGPT 查看套餐用量 <ExternalLink size={13} /></button>
        </section> : <section className="settings-section">
          <div className="setting-title"><div><h3>知识库文件</h3><p>笔记保存在本机。备份包含分组、笔记和回收站。</p></div></div>
          <div className="data-path" title={location}>{location || '正在查找数据目录…'}</div>
          <div className="settings-actions">
            <button className="button outline" onClick={() => void run(() => call('data:open', undefined))} disabled={busy}><FolderOpen size={16} />打开数据目录</button>
          </div>
          <hr />
          <div className="setting-title"><div><h3>导入与导出</h3><p>{libraryTitle ? `当前知识库为「${libraryTitle}」。` : '选择一个备份文件开始导入。'}导入会新建知识库。</p></div></div>
          <div className="settings-actions">
            <button className="button primary" onClick={() => void run(backup)} disabled={busy || !libraryTitle}><Download size={16} />导出当前知识库</button>
            <button className="button outline" onClick={() => void run(restore)} disabled={busy}><Upload size={16} />从备份导入</button>
          </div>
        </section>}
        {(error || (tab === 'chat' && (accountError || account?.error))) && <p className="form-error" role="alert">{error || accountError || account?.error}</p>}
        {message && <p className="settings-feedback" role="status">{message}</p>}
      </div>
    </Modal>
  )
}
