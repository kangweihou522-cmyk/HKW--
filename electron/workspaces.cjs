const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { backup, DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const yauzl = require('yauzl');
const yazl = require('yazl');
const { KnowledgeStore, schemaVersion } = require('./store.cjs');
const { WorkspaceAssets, assetIdOf, atomicWrite, hashFile, imageLimit, pdfLimit } = require('./assets.cjs');

const markerFile = 'zhiye.workspace.json';
const databaseFile = 'knowledge.sqlite';
const packageManifest = 'zhiye-package.json';
const pidFile = 'workspace-location.json';
const identifier = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const maxWorkspaceBytes = 32 * 1024 ** 3;

async function plainFile(filename) {
  const info = await fs.lstat(filename);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('工作区文件格式无效。');
  return info;
}

async function exists(filename) {
  try { await fs.access(filename); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function validateMarker(value) {
  if (value?.format !== 'zhiye-workspace' || value.version !== 1 || typeof value.id !== 'string' || !identifier.test(value.id)) {
    throw new Error('无法识别此知页工作区。');
  }
  return { format: value.format, version: value.version, id: value.id };
}

async function readSmallJson(filename) {
  if ((await plainFile(filename)).size > 65536) throw new Error('工作区的配置文件无效。');
  return JSON.parse(await fs.readFile(filename, 'utf8'));
}

async function verifyDatabase(filename) {
  await plainFile(filename);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version < 1 || version > schemaVersion) throw new Error('此数据库需要相应版本的知页。');
    const check = db.prepare('PRAGMA quick_check').get();
    if (check.quick_check !== 'ok') throw new Error('工作区数据库未通过完整性检查。');
    for (const table of ['libraries', 'groups', 'notes', 'preferences', ...(version >= 2 ? ['sources'] : [])]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) throw new Error('此文件不是完整的知页数据库。');
    }
    return version;
  } finally { db.close(); }
}

async function inspectAssets(store, assets, verifyHash = false) {
  const files = [];
  for (const id of store.assetIds()) {
    let file;
    try { file = await assets.locate(id); }
    catch { throw new Error(`有附件缺失或损坏（${id.slice(0, 12)}）。请检查工作区文件夹。`); }
    if (verifyHash && await hashFile(file.filename) !== id.split('.')[0]) throw new Error(`附件校验失败（${id.slice(0, 12)}）。`);
    files.push({ id, ...file });
  }
  return files;
}

async function openFolder(folder, { initialize = false, examples = false, verify = false } = {}) {
  const root = await fs.realpath(folder);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('请选择知页工作区文件夹。');
  const markerPath = path.join(root, markerFile);
  const dbPath = path.join(root, databaseFile);
  const hasMarker = await exists(markerPath);
  let marker = hasMarker ? validateMarker(await readSmallJson(markerPath)) : null;
  const hasDatabase = await exists(dbPath);
  if (!hasDatabase && (!initialize || hasMarker)) throw new Error('所选文件夹里没有完整的知页工作区。');
  if (hasDatabase && !hasMarker && !initialize) throw new Error('请打开包含「zhiye.workspace.json」的工作区文件夹，或使用「打开工作区包」。');
  const oldVersion = hasDatabase ? await verifyDatabase(dbPath) : null;
  if (oldVersion !== null && oldVersion < schemaVersion) {
    const beforeUpgrade = path.join(root, `knowledge.before-v${schemaVersion}.sqlite`);
    if (!await exists(beforeUpgrade)) {
      const old = new DatabaseSync(dbPath, { readOnly: true });
      const temporary = `${beforeUpgrade}.${randomUUID()}.tmp`;
      try {
        await backup(old, temporary);
        await fs.rename(temporary, beforeUpgrade);
      } finally { old.close(); await fs.rm(temporary, { force: true }); }
    }
  }
  const store = new KnowledgeStore(dbPath, { examples });
  const assets = new WorkspaceAssets(root);
  try {
    if (verify) await inspectAssets(store, assets, true);
    if (!marker) {
      marker = { format: 'zhiye-workspace', version: 1, id: randomUUID() };
      await atomicWrite(markerPath, JSON.stringify(marker));
    }
    return { root, marker, store, assets };
  } catch (error) { store.close(); throw error; }
}

async function withSnapshot(workspace, directory, use, verifyAssets = true) {
  const staging = await fs.mkdtemp(path.join(directory, '.zhiye-snapshot-'));
  try {
    const filename = path.join(staging, databaseFile);
    await backup(workspace.store.db, filename);
    const snapshot = new KnowledgeStore(filename, { examples: false, readonly: true });
    try {
      const files = await inspectAssets(snapshot, workspace.assets, verifyAssets);
      return await use(filename, files);
    } finally { snapshot.close(); }
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}

async function packageWorkspace(workspace, output) {
  const directory = path.dirname(output);
  const temp = `${output}.${randomUUID()}.tmp`;
  try {
    await withSnapshot(workspace, directory, async (filename, assets) => {
      const total = (await fs.stat(filename)).size + assets.reduce((size, file) => size + file.size, 0);
      if (total > maxWorkspaceBytes) throw new Error('工作区包超过 32 GB。请先将大型资料拆分到其他工作区。');
      const manifest = { ...workspace.marker, databaseHash: await hashFile(filename) };
      const zip = new yazl.ZipFile();
      zip.on('error', error => zip.outputStream.destroy(error));
      const writing = pipeline(zip.outputStream, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      zip.addBuffer(Buffer.from(JSON.stringify(manifest)), packageManifest);
      zip.addFile(filename, databaseFile);
      for (const file of assets) zip.addFile(file.filename, `assets/${file.id}`, { compress: false });
      zip.end();
      await writing;
    });
    await fs.rename(temp, output);
  } finally { await fs.rm(temp, { force: true }); }
}

const openZip = filename => new Promise((resolve, reject) => {
  yauzl.open(filename, { lazyEntries: true, autoClose: false, strictFileNames: true }, (error, zip) => error ? reject(error) : resolve(zip));
});

async function unpackWorkspace(input, stage) {
  const zip = await openZip(input);
  const found = new Set();
  let size = 0;
  try {
    if (zip.entryCount > 50002) throw new Error('工作区包包含过多附件。');
    await new Promise((resolve, reject) => {
      zip.once('end', resolve);
      zip.once('error', reject);
      zip.on('entry', entry => {
        void (async () => {
          const key = entry.fileName;
          const id = key.startsWith('assets/') ? assetIdOf(key.slice(7)) : null;
          const limit = key === packageManifest ? 65536 : key === databaseFile ? maxWorkspaceBytes
            : id?.endsWith('.pdf') ? pdfLimit : id ? imageLimit : 0;
          size += entry.uncompressedSize;
          if (!limit || found.has(key) || entry.uncompressedSize <= 0 || entry.uncompressedSize > limit || size > maxWorkspaceBytes + 65536) {
            throw new Error('工作区包包含未知文件、重复文件或大小超出限制。');
          }
          found.add(key);
          if (id) await fs.mkdir(path.join(stage, 'assets'), { recursive: true });
          const stream = await new Promise((ready, fail) => zip.openReadStream(entry, (error, value) => error ? fail(error) : ready(value)));
          const file = path.join(stage, key);
          await pipeline(stream, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
          if (id && await hashFile(file) !== id.split('.')[0]) throw new Error('工作区包里的附件校验失败。');
          zip.readEntry();
        })().catch(reject);
      });
      zip.readEntry();
    });
    if (!found.has(packageManifest) || !found.has(databaseFile)) throw new Error('工作区包缺少必要文件。');
    const manifest = await readSmallJson(path.join(stage, packageManifest));
    const marker = validateMarker(manifest);
    if (typeof manifest.databaseHash !== 'string' || await hashFile(path.join(stage, databaseFile)) !== manifest.databaseHash) throw new Error('工作区数据库校验失败。');
    await fs.unlink(path.join(stage, packageManifest));
    await atomicWrite(path.join(stage, markerFile), JSON.stringify(marker));
    const candidate = await openFolder(stage, { verify: true });
    candidate.store.close();
  } finally { zip.close(); }
}

async function installWorkspace(parent, name, prepare) {
  const base = await fs.realpath(parent);
  if (!(await fs.stat(base)).isDirectory()) throw new Error('请选择本地文件夹。');
  const stage = await fs.mkdtemp(path.join(base, '.zhiye-transfer-'));
  try {
    await prepare(stage);
    let suffix = 0;
    let target;
    do {
      target = path.join(base, suffix ? `${name} (${suffix + 1})` : name);
      suffix++;
    } while (await exists(target));
    await fs.rename(stage, target);
    return target;
  } finally { await fs.rm(stage, { recursive: true, force: true }); }
}

async function relocateWorkspace(workspace, parent) {
  return installWorkspace(parent, '知页工作区', async stage => {
    await withSnapshot(workspace, stage, async (filename, assets) => {
      await fs.copyFile(filename, path.join(stage, databaseFile));
      if (assets.length) await fs.mkdir(path.join(stage, 'assets'));
      for (const file of assets) await fs.copyFile(file.filename, path.join(stage, 'assets', file.id));
    });
    await atomicWrite(path.join(stage, markerFile), JSON.stringify(workspace.marker));
    const candidate = await openFolder(stage, { verify: true });
    candidate.store.close();
  });
}

async function restoreWorkspace(input, parent) {
  return installWorkspace(parent, '知页工作区', stage => unpackWorkspace(input, stage));
}

async function createWorkspace(parent) {
  return installWorkspace(parent, '知页工作区', async stage => {
    const candidate = await openFolder(stage, { initialize: true });
    candidate.store.close();
  });
}

async function rememberedWorkspace(profile) {
  try {
    const settings = await readSmallJson(path.join(profile, pidFile));
    if (typeof settings.location !== 'string' || !path.isAbsolute(settings.location)) throw new Error('工作区位置配置无效。');
    return settings.location;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

const rememberWorkspace = (profile, root) => atomicWrite(path.join(profile, pidFile), JSON.stringify({ location: root }));

module.exports = { openFolder, rememberedWorkspace, rememberWorkspace, createWorkspace, relocateWorkspace, restoreWorkspace, packageWorkspace, markerFile };
