const { app, BrowserWindow, ClipboardItem, clipboard, dialog, ipcMain, Menu, nativeImage, net, protocol, shell } = require('electron');
const fs = require('node:fs/promises');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ChatGptPlan } = require('./chatGptPlan.cjs');
const { createFetchTransport } = require('./remoteHttp.cjs');
const { KnowledgeAssistant } = require('./assistant.cjs');
const { webUrl } = require('./document.cjs');
const { libraryCommands } = require('./libraryCommands.cjs');
const { openFolder, rememberedWorkspace, rememberWorkspace, createWorkspace, relocateWorkspace, restoreWorkspace, packageWorkspace } = require('./workspaces.cjs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'zhiye-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

app.setName('Zhiye');
const profile = path.resolve(process.env.ZHIYE_DATA_DIR || path.join(app.getPath('appData'), 'Zhiye'));
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);

let mainWindow;
let currentWorkspace;
let failedWorkspace;
let plan;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(launch).catch(error => {
    dialog.showErrorBox('知页无法启动', error.message);
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    plan?.close();
    currentWorkspace?.store.close();
  });
}

async function launch() {
  let location = profile;
  try {
    const saved = await rememberedWorkspace(profile);
    if (saved) location = saved;
    currentWorkspace = await openFolder(location, {
      initialize: path.resolve(location) === profile,
      examples: !saved,
    });
  } catch (error) {
    failedWorkspace = { location, error: error.message };
  }
  const network = createFetchTransport(net.fetch);
  plan = new ChatGptPlan({
    appPaths: { dataDir: profile },
    planJsonRequest: network.jsonRequest,
    planRequest: network.request,
  });
  protocol.handle('zhiye-media', request => currentWorkspace
    ? currentWorkspace.assets.response(request, currentWorkspace.marker.id)
    : new Response(null, { status: 404 }));
  Menu.setApplicationMenu(null);

  const win = new BrowserWindow({
    title: '知页 · 个人知识库',
    width: 1450, height: 930, minWidth: 720, minHeight: 590,
    show: false,
    backgroundColor: '#f6f7f3',
    icon: path.join(__dirname, '../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: false, webviewTag: false,
    },
  });
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  bindCommands(win);
  confirmClose(win);
  await win.loadFile(path.join(__dirname, '../dist/index.html'));
}

function isMainFrame(win, event) {
  const frame = event.senderFrame;
  return frame && event.sender === win.webContents
    && frame.routingId === win.webContents.mainFrame.routingId
    && frame.processId === win.webContents.mainFrame.processId;
}

function confirmClose(win) {
  let approved = false;
  let waiting = false;
  let timer;
  let ask;
  async function finish(saved) {
    if (!waiting || win.isDestroyed()) return;
    clearTimeout(timer);
    if (!saved) {
      const choice = await dialog.showMessageBox(win, {
        type: 'warning', title: '笔记尚未保存', message: '还有内容未保存。要返回知页重试保存吗？',
        buttons: ['返回', '仍然退出'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (choice.response === 0) { waiting = false; return; }
    }
    approved = true;
    win.close();
  }
  function onResult(event, saved) {
    if (!isMainFrame(win, event) || !waiting || ask) return;
    ask = true;
    void finish(saved === true).finally(() => { ask = false; });
  }
  win.on('close', event => {
    if (approved) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    timer = setTimeout(() => {
      if (ask) return;
      ask = true;
      void finish(false).finally(() => { ask = false; });
    }, 7000);
    win.webContents.send('zhiye:close-request');
  });
  ipcMain.on('zhiye:close-result', onResult);
  win.once('closed', () => {
    clearTimeout(timer);
    ipcMain.removeListener('zhiye:close-result', onResult);
    mainWindow = null;
  });
}

function bindCommands(win) {
  const getWorkspace = () => {
    if (!currentWorkspace) throw new Error(failedWorkspace?.error || '请先打开知页工作区。');
    return currentWorkspace;
  };
  const store = () => getWorkspace().store;
  let knowledgeAi = currentWorkspace ? new KnowledgeAssistant(store(), plan) : null;
  let switching = false;
  let jobs = 0;
  const directory = async title => {
    const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0] || null;
  };
  async function changeWorkspace(operation) {
    if (jobs > 1 || knowledgeAi?.active) throw new Error('请等待当前操作完成，再切换工作区。');
    switching = true;
    try {
      const root = await operation();
      if (!root) { switching = false; return false; }
      const candidate = await openFolder(root, { verify: true });
      try { await rememberWorkspace(profile, candidate.root); }
      catch (error) { candidate.store.close(); throw error; }
      currentWorkspace?.store.close();
      currentWorkspace = candidate;
      failedWorkspace = null;
      knowledgeAi = new KnowledgeAssistant(candidate.store, plan);
      win.webContents.once('did-start-loading', () => { switching = false; });
      setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 150);
      return true;
    } catch (error) { switching = false; throw error; }
  }
  const mutatingSelection = ({ libraryId, groupId, noteId }) => {
    store().library(libraryId);
    if (groupId) store().group(groupId, libraryId);
    if (noteId && store().note(noteId).libraryId !== libraryId) throw new Error('笔记属于另一个知识库。');
    store().setPreference('selection', { libraryId, groupId, noteId });
  };
  const commands = new Map(Object.entries({
    bootstrap: () => ({ ...store().bootstrap(), workspaceId: getWorkspace().marker.id }),
    workspace: ({ libraryId }) => store().workspace(libraryId),
    'library:create': ({ title }) => store().createLibrary(title),
    'library:rename': ({ libraryId, title }) => store().renameLibrary(libraryId, title),
    'group:create': ({ libraryId, parentId, title }) => store().createGroup(libraryId, parentId, title),
    'group:rename': ({ libraryId, groupId, title }) => store().renameGroup(libraryId, groupId, title),
    'group:delete': ({ libraryId, groupId }) => store().deleteGroup(libraryId, groupId),
    'note:open': ({ noteId }) => store().note(noteId),
    'note:create': ({ libraryId, groupId, title, body }) => store().createNote(libraryId, groupId, title, body),
    'note:save': args => store().saveNote(args),
    'note:position': ({ id, position }) => store().setNotePosition(id, position),
    'note:move': ({ noteId, groupId }) => store().moveNote(noteId, groupId),
    'note:pin': ({ noteId, pinned }) => store().setPinned(noteId, pinned),
    'note:trash': ({ noteId }) => store().trashNote(noteId),
    'note:restore': ({ noteId }) => store().restoreNote(noteId),
    'note:purge': ({ noteId }) => store().purgeNote(noteId),
    'trash:list': ({ libraryId }) => store().trash(libraryId),
    search: ({ libraryId, groupId, query }) => {
      if (typeof query !== 'string' || query.length > 300) throw new Error('搜索词最多 300 字。');
      return store().search(libraryId, query, groupId);
    },
    'ui:selection': mutatingSelection,
    'ui:reader': () => store().getPreference('readerSize', 17),
    'ui:reader-size': ({ size }) => {
      if (Number.isInteger(size) && size >= 15 && size <= 23) store().setPreference('readerSize', size);
    },
    'ai:status': () => plan.account(),
    'ai:login': args => plan.login(shell, args),
    'ai:sign-out': () => plan.logout(),
    'ai:select': ({ accountId }) => plan.select(accountId),
    'ai:models': () => plan.models(),
    'ai:model': ({ model }) => plan.setModel(model),
    'ai:test': async () => {
      if (knowledgeAi?.active) throw new Error('请等待当前 AI 请求完成。');
      return plan.complete('请只回复「知页连接成功」。');
    },
    'ai:test-web': async () => {
      if (knowledgeAi?.active) throw new Error('请等待当前 AI 请求完成。');
      return plan.complete('请联网查找 OpenAI 官方首页，给出一个可验证的网页来源。', { webSearch: true });
    },
    'ai:sessions': ({ libraryId }) => store().sessions(libraryId),
    'ai:conversation': ({ libraryId, sessionId }) => store().conversation(libraryId, sessionId),
    'ai:ask': args => knowledgeAi.ask(args, delta => {
      if (!win.isDestroyed()) win.webContents.send('zhiye:ai-delta', { requestId: args.requestId, delta });
    }),
    'ai:cancel': ({ requestId }) => knowledgeAi?.cancel(requestId),
    'ai:web-handoff': async args => {
      if (args.question?.trim() || args.action !== 'ask') await clipboard.writeText(knowledgeAi.webPrompt(args));
      await shell.openExternal('https://chatgpt.com/');
    },
    'clipboard:write': async ({ text }) => {
      if (typeof text !== 'string' || text.length > 250000) throw new Error('要复制的文字过长。');
      await clipboard.writeText(text);
    },
    'link:open': async ({ url }) => {
      const target = webUrl(url);
      if (!target) throw new Error('仅支持打开 HTTP 或 HTTPS 网页。');
      await shell.openExternal(target);
    },
    'data:location': () => ({
      location: currentWorkspace?.root || failedWorkspace?.location || profile,
      ready: Boolean(currentWorkspace),
      error: failedWorkspace?.error || '',
    }),
    'data:open': async () => {
      const error = await shell.openPath(getWorkspace().root);
      if (error) throw new Error(error);
    },
    'data:backup': ({ libraryId }) => exportBackup(win, store(), libraryId),
    'data:restore': () => importBackup(win, store()),
    'workspace:new': () => changeWorkspace(async () => {
      const folder = await directory('选择新工作区的保存位置');
      return folder && createWorkspace(folder);
    }),
    'workspace:move': () => changeWorkspace(async () => {
      const workspace = getWorkspace();
      const folder = await directory('选择资料要迁移到的位置');
      return folder && relocateWorkspace(workspace, folder);
    }),
    'workspace:open': () => changeWorkspace(() => directory('选择已有的知页工作区文件夹')),
    'workspace:pack': async () => {
      const workspace = getWorkspace();
      const result = await dialog.showSaveDialog(win, {
        title: '打包知页工作区', defaultPath: '知页工作区.zhiye', filters: workspaceFilter,
      });
      if (result.canceled || !result.filePath) return false;
      if (!result.filePath.toLowerCase().endsWith('.zhiye')) throw new Error('请使用 .zhiye 扩展名。');
      await packageWorkspace(workspace, result.filePath);
      return true;
    },
    'workspace:restore': () => changeWorkspace(async () => {
      const result = await dialog.showOpenDialog(win, { title: '打开知页工作区包', properties: ['openFile'], filters: workspaceFilter });
      if (result.canceled || !result.filePaths.length) return null;
      const folder = await directory('选择恢复后的本地保存位置');
      return folder && restoreWorkspace(result.filePaths[0], folder);
    }),
    ...libraryCommands({ win, dialog, clipboard, ClipboardItem, shell, nativeImage, profile, getWorkspace }),
  }));
  ipcMain.handle('zhiye:request', async (event, method, data) => {
    if (!isMainFrame(win, event) || !commands.has(method)) throw new Error('此操作不可用。');
    if (switching) return { ok: false, error: '正在切换工作区。' };
    jobs++;
    try { return { ok: true, value: await commands.get(method)(data || {}) }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    finally { jobs--; }
  });
}

const workspaceFilter = [{ name: '知页工作区包', extensions: ['zhiye'] }];
const backupLimit = 64 * 1024 * 1024;
const filters = [{ name: '知页知识库备份', extensions: ['json'] }];
async function exportBackup(win, store, libraryId) {
  const backup = store.exportLibrary(libraryId);
  const safeTitle = backup.library.title.replace(/[<>:"/\\|?*]/g, '_').slice(0, 60);
  const date = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出当前知识库', defaultPath: `${safeTitle}-${date}.zhiye.json`, filters,
  });
  if (canceled || !filePath) return false;
  const content = JSON.stringify(backup, null, 2);
  if (Buffer.byteLength(content) > backupLimit) throw new Error('备份超出 64 MB，请先拆分知识库。');
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, content, { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, filePath);
  } finally { await fs.rm(temp, { force: true }); }
  return true;
}

async function importBackup(win, store) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: '从备份导入新知识库', properties: ['openFile'], filters,
  });
  if (canceled || !filePaths.length) return null;
  const file = filePaths[0];
  if ((await fs.stat(file)).size > backupLimit) throw new Error('备份文件超过 64 MB。');
  let backup;
  try { backup = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw new Error('无法读取知页备份文件。'); }
  return store.importLibrary(backup);
}
