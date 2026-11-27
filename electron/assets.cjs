const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');

const imageLimit = 32 * 1024 * 1024;
const pdfLimit = 256 * 1024 * 1024;
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };

function assetIdOf(value, kind) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}\.(png|jpg|webp|gif|pdf)$/.test(value)) return null;
  const pdf = value.endsWith('.pdf');
  return kind === 'pdf' && !pdf || kind === 'image' && pdf ? null : value;
}

function fileType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'gif';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) return 'pdf';
  return null;
}

async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function atomicWrite(file, content) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

class WorkspaceAssets {
  constructor(root) { this.directory = path.join(root, 'assets'); }

  async verifyDirectory(create = false) {
    if (create) await fs.mkdir(this.directory, { recursive: true });
    const info = await fs.lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('附件目录必须位于工作区内。');
  }

  async locate(id, kind) {
    if (!assetIdOf(id, kind)) throw new Error('附件标识无效。');
    await this.verifyDirectory();
    const filename = path.join(this.directory, id);
    const info = await fs.lstat(filename);
    const ext = id.split('.').at(-1);
    if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size > (ext === 'pdf' ? pdfLimit : imageLimit)) throw new Error('附件文件无效。');
    return { filename, size: info.size, ext, mime: types[ext] };
  }

  async saveImage(value) {
    if (!(value instanceof Uint8Array) || !value.byteLength || value.byteLength > imageLimit) throw new Error('请选择不超过 32 MB 的图片。');
    const bytes = Buffer.from(value);
    const ext = fileType(bytes);
    if (!ext || ext === 'pdf') throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片。');
    await this.verifyDirectory(true);
    const id = `${createHash('sha256').update(bytes).digest('hex')}.${ext}`;
    try { await this.locate(id, 'image'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await atomicWrite(path.join(this.directory, id), bytes);
    }
    return id;
  }

  async importFile(filename, kind) {
    const info = await fs.stat(filename);
    const limit = kind === 'pdf' ? pdfLimit : imageLimit;
    if (!info.isFile() || !info.size || info.size > limit) throw new Error(kind === 'pdf' ? '请选择不超过 256 MB 的 PDF。' : '请选择不超过 32 MB 的图片。');
    if (kind === 'image') return this.saveImage(await fs.readFile(filename));

    await this.verifyDirectory(true);
    const temp = path.join(this.directory, `.${randomUUID()}.tmp`);
    const handle = await fs.open(filename, 'r');
    try {
      const header = Buffer.alloc(1024);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (fileType(header.subarray(0, bytesRead)) !== 'pdf') throw new Error('所选文件不是有效的 PDF。');
      const hash = createHash('sha256');
      let total = 0;
      const checks = new Transform({
        transform(chunk, _encoding, done) {
          total += chunk.length;
          if (total > limit) return done(new Error('PDF 超过 256 MB。'));
          hash.update(chunk);
          done(null, chunk);
        },
      });
      const { createWriteStream } = require('node:fs');
      await pipeline(handle.createReadStream({ start: 0, autoClose: false }), checks, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      const id = `${hash.digest('hex')}.pdf`;
      try { await this.locate(id, 'pdf'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.rename(temp, path.join(this.directory, id));
      }
      return id;
    } finally {
      await handle.close();
      await fs.rm(temp, { force: true });
    }
  }

  async response(request, workspaceId) {
    const missing = () => new Response(null, { status: 404 });
    try {
      const url = new URL(request.url);
      if (request.method !== 'GET' || url.hostname !== workspaceId || url.search || url.hash) return missing();
      const file = await this.locate(url.pathname.slice(1));
      const headers = {
        'Content-Type': file.mime, 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
        'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range',
      };
      const range = request.headers.get('range');
      let start = 0;
      let end = file.size - 1;
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!match) return new Response(null, { status: 416 });
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), end) : end;
        if (!Number.isSafeInteger(start) || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
        headers['Content-Range'] = `bytes ${start}-${end}/${file.size}`;
      }
      headers['Content-Length'] = String(end - start + 1);
      const stream = createReadStream(file.filename, { start, end, signal: request.signal });
      return new Response(Readable.toWeb(stream), { headers, status: range ? 206 : 200 });
    } catch { return missing(); }
  }
}

module.exports = { WorkspaceAssets, assetIdOf, atomicWrite, hashFile, fileType, imageLimit, pdfLimit };
