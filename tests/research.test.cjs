const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const yazl = require('yazl');
const yauzl = require('yauzl');
const { KnowledgeStore } = require('../electron/store.cjs');
const { openFolder, packageWorkspace, restoreWorkspace } = require('../electron/workspaces.cjs');
const { cleanDocument } = require('../electron/document.cjs');
const { parseEndNote, parseRis, exportRis } = require('../electron/references.cjs');
const { inspectWriting, outputWriting } = require('../electron/writing.cjs');
const { responseError, diagnose } = require('../electron/chatGptDiagnostics.cjs');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j+LsAAAAASUVORK5CYII=', 'base64');
const basicSource = { kind: 'JOUR', title: '饲喂试验资料', authors: ['Chen, Alice'], year: '2024', publication: '实验周报', doi: '10.1000/example' };
const citationFor = source => ({ refId: source.id, label: 'Chen 2024', pageIndex: 3, pageLabel: '8', locator: '表 2', excerpt: '记录同一批次。' });
const paragraph = (...content) => ({ type: 'paragraph', content });
const text = value => ({ type: 'text', text: value });
const document = (...content) => ({ type: 'doc', content });

async function folderFor(t) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'zhiye-research-'));
  return folder;
}

test('schema upgrade saves a legacy snapshot and adds durable heading anchors without changing the note identity', async t => {
  const folder = await folderFor(t);
  const filename = path.join(folder, 'knowledge.sqlite');
  const initial = new KnowledgeStore(filename, { examples: false });
  const library = initial.createLibrary('旧知识库');
  const note = initial.createNote(library.id, null, '旧笔记', document(
    { type: 'heading', attrs: { level: 2 }, content: [text('生产记录')] },
    paragraph(text('保存的旧资料')),
  ));
  initial.setPreference('selection', { libraryId: library.id, groupId: null, noteId: note.id });
  initial.close();
  const legacy = new DatabaseSync(filename);
  const body = note.body;
  delete body.content[0].attrs.anchor;
  legacy.prepare('UPDATE notes SET body = ? WHERE id = ?').run(JSON.stringify(body), note.id);
  legacy.exec('DROP TABLE sources; PRAGMA user_version = 1');
  legacy.close();

  const current = await openFolder(folder, { initialize: true });
  t.after(async () => { current.store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const original = new DatabaseSync(path.join(folder, 'knowledge.before-v2.sqlite'), { readOnly: true });
  assert.equal(original.prepare('PRAGMA user_version').get().user_version, 1);
  original.close();
  assert.equal(current.store.bootstrap().selection.noteId, note.id);
  const restored = current.store.note(note.id);
  assert.equal(restored.revision, note.revision);
  assert.equal(restored.updatedAt, note.updatedAt);
  assert.match(restored.body.content[0].attrs.anchor, /^[a-f0-9-]{36}$/);
});

test('workspace package restores figures, PDFs, citations, note links, last position and history without including machine settings', async t => {
  const folder = await folderFor(t);
  const active = path.join(folder, 'active');
  const destination = path.join(folder, 'new-machine');
  await fs.mkdir(active);
  await fs.mkdir(destination);
  const workspace = await openFolder(active, { initialize: true });
  t.after(async () => { workspace.store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const pdfFile = path.join(folder, 'local-paper.pdf');
  await fs.writeFile(pdfFile, '%PDF-1.7\n% Synthetic test file.');
  const pdfId = await workspace.assets.importFile(pdfFile, 'pdf');
  const imageId = await workspace.assets.saveImage(png);
  const lib = workspace.store.createLibrary('畜牧资料');
  const source = workspace.store.saveSource({ ...basicSource, pdfId }).item;
  const related = workspace.store.createNote(lib.id, null, '资料入口', document({ type: 'heading', attrs: { level: 2 }, content: [text('采食记录')] }));
  const cite = citationFor(source);
  const note = workspace.store.createNote(lib.id, null, '有来源的笔记', document(
    paragraph(text('试验记录'), { type: 'citation', attrs: cite }),
    { type: 'figure', attrs: { assetId: imageId, caption: '饲喂流程', width: 60, citation: cite } },
    paragraph({ type: 'noteLink', attrs: { noteId: related.id, anchor: related.body.content[0].attrs.anchor, label: '资料入口 · 采食记录' } }),
  ));
  workspace.store.setPreference('selection', { libraryId: lib.id, groupId: null, noteId: note.id });
  workspace.store.setNotePosition(note.id, { top: 260, offset: 8, reading: true });
  const chat = workspace.store.recordTurn(lib.id, null, { scopeKey: 'library', action: 'ask', question: '例子', answer: '本地历史', notes: [], webSources: [] });
  await fs.mkdir(path.join(active, '.settings'));
  await fs.writeFile(path.join(active, '.settings', 'token-test.enc'), 'fixture-credential');
  const file = path.join(folder, 'workspace.zhiye');
  await packageWorkspace(workspace, file);
  const restoredPath = await restoreWorkspace(file, destination);
  const restored = await openFolder(restoredPath, { verify: true });
  try {
    assert.equal(restored.marker.id, workspace.marker.id);
    assert.equal(restored.store.bootstrap().selection.noteId, note.id);
    assert.equal(restored.store.note(note.id).position.top, 260);
    assert.equal(restored.store.note(note.id).position.reading, true);
    assert.equal(restored.store.note(note.id).body.content[1].attrs.citation.pageIndex, 3);
    assert.equal(restored.store.source(source.id).pdfId, pdfId);
    assert.deepEqual(await fs.readFile((await restored.assets.locate(imageId)).filename), png);
    assert.match(await fs.readFile((await restored.assets.locate(pdfId)).filename, 'utf8'), /^%PDF-/);
    assert.equal(restored.store.backlinks(source.id, 'source')[0].id, note.id);
    assert.equal(restored.store.backlinks(related.id, 'note')[0].id, note.id);
    assert.equal(restored.store.conversation(lib.id, chat.session.id).turns[0].answer, '本地历史');
    await assert.rejects(fs.stat(path.join(restoredPath, '.settings')), { code: 'ENOENT' });
  } finally { restored.store.close(); }
});

test('corrupt or unexpected package entries are rejected before changing the destination', async t => {
  const folder = await folderFor(t);
  const destination = path.join(folder, 'destination');
  await fs.mkdir(destination);
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const input = path.join(folder, 'broken.zhiye');
  const zip = new yazl.ZipFile();
  const written = pipeline(zip.outputStream, createWriteStream(input));
  zip.addBuffer(Buffer.from('unexpected'), '.settings/secrets.txt');
  zip.end();
  await written;
  await assert.rejects(restoreWorkspace(input, destination), /未知文件/);
  assert.deepEqual(await fs.readdir(destination), []);
});

test('RIS round trip and EndNote mapping only output verified record numbers and the cited printed page', async t => {
  const store = new KnowledgeStore(':memory:', { examples: false });
  t.after(() => store.close());
  const parsed = parseRis(exportRis([{ ...basicSource, volume: '12', issue: '3', pages: '17–23', url: '' }]));
  assert.equal(parsed[0].title, basicSource.title);
  assert.equal(parsed[0].pages, '17–23');
  const source = store.saveSource(parsed[0]).item;
  assert.equal(store.importSources(parsed).duplicates, 1);
  const xml = `<xml><records><record><database name="Fixture.enl"/><rec-number>44</rec-number><ref-type name="Journal Article">17</ref-type>
    <titles><title>饲喂试验资料</title></titles><contributors><authors><author>Chen, Alice</author></authors></contributors>
    <dates><year>2024</year></dates><electronic-resource-num>10.1000/example</electronic-resource-num></record></records></xml>`;
  const target = { name: 'Fixture.enl', records: parseEndNote(xml).records };
  const body = document(paragraph(text('结果'), { type: 'citation', attrs: citationFor(source) }));
  assert.equal(inspectWriting(body, store, target).matches.get(source.id).recordNumber, '44');
  assert.equal(inspectWriting(body, store, { ...target, records: [...target.records, ...target.records] }).unmatched.length, 1);
  const clipboard = await outputWriting({ body, store, target, mode: 'endnote' });
  assert.match(clipboard.text, /\{Chen, 2024 #44@8\}/);
  assert.match(clipboard.html, /#44@8/);
  const issue = { body, store, target: null, mode: 'endnote' };
  await assert.rejects(outputWriting(issue), /关联目标 EndNote 库/);
  const ordinary = await outputWriting({ ...issue, mode: 'plain' });
  assert.match(ordinary.text, /参考文献/);
  assert.match(ordinary.text, /10\.1000\/example/);
  const docx = await outputWriting({ body, store, target, mode: 'endnote', docx: true });
  const zip = await new Promise((resolve, reject) => yauzl.fromBuffer(docx, { lazyEntries: true }, (error, zip) => error ? reject(error) : resolve(zip)));
  const xmlDoc = await new Promise((resolve, reject) => {
    zip.once('error', reject);
    zip.on('entry', entry => {
      if (entry.fileName !== 'word/document.xml') { zip.readEntry(); return; }
      zip.openReadStream(entry, (error, stream) => {
        if (error) { reject(error); return; }
        const chunks = [];
        stream.on('data', value => chunks.push(value));
        stream.once('error', reject);
        stream.once('end', () => { zip.close(); resolve(Buffer.concat(chunks).toString('utf8')); });
      });
    });
    zip.readEntry();
  });
  assert.match(xmlDoc, /#44@8/);
});

test('research node validation rejects external attachment paths and serializes independent page locators', () => {
  assert.throws(() => cleanDocument(document({ type: 'figure', attrs: { assetId: '../../private.png' } })), /图片附件标识/);
  const body = cleanDocument(document(paragraph({ type: 'citation', attrs: citationFor({ id: '8d96955a-5e29-42df-bc66-293f5131a21a' }) })));
  assert.equal(body.content[0].content[0].attrs.pageIndex, 3);
  assert.equal(body.content[0].content[0].attrs.pageLabel, '8');
});

test('403 diagnostics preserve the real stage, status and request ID without including response text or authorization', () => {
  const error = responseError(403, { 'x-request-id': 'req_test', authorization: 'Bearer secret' },
    JSON.stringify({ error: { code: 'subscription_sharing_user_not_eligible', message: 'private body content' } }));
  const result = diagnose('models', error);
  assert.equal(result.status, 403);
  assert.equal(result.stage, 'models');
  assert.equal(result.requestId, 'req_test');
  assert.match(result.message, /读取模型列表失败/);
  assert.match(result.message, /工作区/);
  assert.doesNotMatch(JSON.stringify(result), /private body|Bearer secret/);
});
