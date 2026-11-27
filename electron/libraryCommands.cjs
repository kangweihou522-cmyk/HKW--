const fs = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { atomicWrite, imageLimit, fileType } = require('./assets.cjs');
const { parseEndNote, parseRis, normalizeDoi, exportRis } = require('./references.cjs');
const { inspectWriting, outputWriting, writingRis } = require('./writing.cjs');
const { jsonRequest } = require('./remoteHttp.cjs');

const pdfFilter = [{ name: 'PDF 文献', extensions: ['pdf'] }];
const imageFilter = [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }];
const referencesFilter = [{ name: 'RIS 或 EndNote XML', extensions: ['ris', 'xml'] }];
const xmlFilter = [{ name: 'EndNote XML', extensions: ['xml'] }];

async function readReferences(filename) {
  const info = await fs.stat(filename);
  if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new Error('请选择不超过 10 MB 的文献交换文件。');
  const bytes = await fs.readFile(filename);
  return bytes.subarray(0, 2).toString('hex') === 'fffe' ? bytes.subarray(2).toString('utf16le') : bytes.toString('utf8');
}

function inside(base, filename) {
  const relative = path.relative(base, filename);
  return Boolean(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function resolvePdf(base, link) {
  try {
    const local = link.startsWith('internal-pdf://') ? decodeURIComponent(link.slice('internal-pdf://'.length))
      : link.startsWith('file:') ? fileURLToPath(link) : link;
    if (!/\.pdf$/i.test(local) || /\w+:\/\//.test(local)) return null;
    const adjusted = local.replace(/[\\/]/g, path.sep);
    const direct = path.resolve(base, adjusted);
    const inheritedPath = adjusted.split(/[\\/]/).findLastIndex(segment => segment.toLowerCase() === 'pdf');
    const rebased = inheritedPath < 0 ? null : path.resolve(base, ...adjusted.split(/[\\/]/).slice(inheritedPath + 1));
    for (const candidate of [direct, rebased].filter(Boolean)) {
      if (!inside(base, candidate)) continue;
      try {
        const filename = await fs.realpath(candidate);
        if (inside(base, filename) && (await fs.stat(filename)).isFile()) return filename;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return null;
  } catch { return null; }
}

function libraryCommands({ win, dialog, clipboard, ClipboardItem, shell, nativeImage, profile, getWorkspace }) {
  const targetFile = workspace => path.join(profile, `endnote-${workspace.marker.id}.json`);
  async function targetFor(workspace) {
    try { return JSON.parse(await fs.readFile(targetFile(workspace), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  async function chooseFile(title, filters) {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters });
    return canceled ? null : filePaths[0] || null;
  }

  async function outputFile(name, extension, bytes) {
    const title = String(name || '知页').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `${title}.${extension}`, filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (canceled || !filePath) return false;
    if (!filePath.toLowerCase().endsWith('.' + extension)) throw new Error(`请使用 .${extension} 扩展名。`);
    await atomicWrite(filePath, bytes);
    return true;
  }

  async function decodeImage(workspace, id, conversion) {
    const entry = await workspace.assets.locate(id, 'image');
    let data;
    let ext = entry.ext;
    if (ext === 'webp' || ext === 'gif') {
      if (!(conversion instanceof Uint8Array) || !conversion.byteLength || conversion.byteLength > imageLimit) throw new Error('无法转换图片，请重新打开笔记后再试。');
      data = Buffer.from(conversion);
      if (fileType(data) !== 'png') throw new Error('图片转换结果无效。');
      ext = 'png';
    } else data = await fs.readFile(entry.filename);
    const image = nativeImage.createFromBuffer(data);
    if (image.isEmpty()) throw new Error('无法解码图片。');
    const { width, height } = image.getSize();
    return { mime: ext === 'png' ? 'image/png' : 'image/jpeg', ext, image, data, width, height };
  }

  return {
    'asset:image-bytes': async ({ bytes }) => {
      const workspace = getWorkspace();
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > imageLimit) throw new Error('请选择不超过 32 MB 的图片。');
      const image = nativeImage.createFromBuffer(Buffer.from(bytes));
      // Chromium can render GIF/WebP even when the native clipboard decoder does not.
      const { width, height } = image.getSize();
      if (width > 16000 || height > 16000 || width * height > 70000000) throw new Error('图片像素过大，请缩小后再插入。');
      return workspace.assets.saveImage(bytes);
    },
    'asset:choose': async ({ kind }) => {
      const workspace = getWorkspace();
      if (!['image', 'pdf'].includes(kind)) throw new Error('附件类型无效。');
      const filename = await chooseFile(kind === 'pdf' ? '选择本地 PDF' : '插入图片', kind === 'pdf' ? pdfFilter : imageFilter);
      return filename ? workspace.assets.importFile(filename, kind) : null;
    },
    'asset:copy-image': async ({ id, png }) => {
      const { image } = await decodeImage(getWorkspace(), id, png);
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
    },
    'asset:open-pdf': async ({ id }) => {
      const entry = await getWorkspace().assets.locate(id, 'pdf');
      const error = await shell.openPath(entry.filename);
      if (error) throw new Error(error);
    },
    'source:list': ({ query }) => getWorkspace().store.sources(query),
    'source:get': ({ id }) => getWorkspace().store.source(id),
    'source:save': async ({ id, source }) => {
      const workspace = getWorkspace();
      if (source?.pdfId) await workspace.assets.locate(source.pdfId, 'pdf');
      return workspace.store.saveSource(source, id);
    },
    'source:lookup-doi': async ({ value }) => {
      const doi = normalizeDoi(value);
      if (!doi) throw new Error('请输入有效的 DOI。');
      let item;
      try {
        const response = await jsonRequest(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
          timeout: 12000, headers: { Accept: 'application/json', 'User-Agent': 'Zhiye DOI lookup' },
        });
        item = response.message;
      } catch { throw new Error('暂未从 Crossref 读取到此 DOI。可以保留 DOI 并手动录入题名。'); }
      if (!item?.title?.[0]) throw new Error('Crossref 条目缺少题名，请手动补充。');
      return {
        title: item.title[0], authors: (item.author || []).map(author => [author.family, author.given].filter(Boolean).join(', ') || author.name).filter(Boolean),
        year: String(item.published?.['date-parts']?.[0]?.[0] || ''), publication: item['container-title']?.[0] || item.publisher || '',
        volume: item.volume || '', issue: item.issue || '', pages: item.page || item['article-number'] || '', doi,
        url: `https://doi.org/${doi}`,
        kind: ({ 'journal-article': 'JOUR', book: 'BOOK', 'book-chapter': 'CHAP', dissertation: 'THES', 'proceedings-article': 'CPAPER', report: 'RPRT' })[item.type] || 'GEN',
      };
    },
    'source:import': async ({ withPdfs }) => {
      const workspace = getWorkspace();
      const filename = await chooseFile('导入 EndNote / RIS 文献', referencesFilter);
      if (!filename) return null;
      const text = await readReferences(filename);
      const records = /\.xml$/i.test(filename) ? parseEndNote(text).records : parseRis(text);
      let copied = 0;
      let missing = 0;
      if (withPdfs && records.some(record => record.attachments.length)) {
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
          title: '选择 EndNote 的 .Data/PDF 文件夹或附件所在文件夹', properties: ['openDirectory'],
        });
        if (canceled || !filePaths.length) return null;
        const base = await fs.realpath(filePaths[0]);
        for (const record of records) {
          const links = record.attachments.filter(link => /\.pdf$/i.test(link));
          if (!links.length) continue;
          for (const link of links) {
            const resolved = await resolvePdf(base, link);
            if (!resolved) continue;
            try { record.pdfId = await workspace.assets.importFile(resolved, 'pdf'); break; } catch { /* Try the next linked PDF. */ }
          }
          if (record.pdfId) copied++;
          else missing++;
        }
      }
      return { ...workspace.store.importSources(records), copied, missing, linked: records.filter(record => record.attachments.length).length };
    },
    'source:export': ({ id }) => {
      const { store } = getWorkspace();
      const sources = id ? [store.source(id)] : store.sources('', -1);
      if (!sources.length) throw new Error('请先加入文献条目。');
      return outputFile(id ? sources[0].title : '知页文献', 'ris', exportRis(sources));
    },
    'source:backlinks': ({ id }) => getWorkspace().store.backlinks(id, 'source'),
    'note:backlinks': ({ id }) => getWorkspace().store.backlinks(id, 'note'),
    'note:targets': ({ query }) => getWorkspace().store.noteTargets(query),
    'endnote:bind': async () => {
      const workspace = getWorkspace();
      const file = await chooseFile('选择目标 EndNote 库导出的 XML', xmlFilter);
      if (!file) return null;
      const batch = parseEndNote(await readReferences(file));
      if (batch.mixed) throw new Error('请选择从一个目标 EndNote 库导出的 XML。');
      const records = batch.records.filter(record => record.recordNumber).map(({ pdfId, attachments, ...record }) => record);
      if (!records.length || new Set(records.map(record => record.recordNumber)).size !== records.length) {
        throw new Error('此 XML 缺少唯一的 EndNote 记录号，请在目标库中重新导出。');
      }
      const name = batch.library || path.basename(file, path.extname(file));
      await atomicWrite(targetFile(workspace), JSON.stringify({ name, records }));
      return { name, count: records.length };
    },
    'writing:inspect': async ({ body }) => {
      const workspace = getWorkspace();
      const inspection = inspectWriting(body, workspace.store, await targetFor(workspace));
      return { target: inspection.target, unmatched: inspection.unmatched, count: inspection.sources.length };
    },
    'writing:output': async ({ body, name, mode, format, pngImages }) => {
      const workspace = getWorkspace();
      if (!['endnote', 'plain'].includes(mode) || !['clipboard', 'docx', 'ris'].includes(format)) throw new Error('导出格式无效。');
      if (format === 'ris') return outputFile(name, 'ris', writingRis(body, workspace.store));
      const output = await outputWriting({
        body, store: workspace.store, target: await targetFor(workspace), mode, docx: format === 'docx',
        images: id => decodeImage(workspace, id, pngImages && Object.hasOwn(pngImages, id) ? pngImages[id] : undefined),
      });
      if (format === 'docx') return outputFile(name, 'docx', output);
      await clipboard.write([new ClipboardItem({ 'text/plain': output.text, 'text/html': output.html })]);
      return true;
    },
  };
}

module.exports = { libraryCommands };
