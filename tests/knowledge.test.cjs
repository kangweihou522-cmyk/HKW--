const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { KnowledgeStore } = require('../electron/store.cjs');
const { KnowledgeAssistant } = require('../electron/assistant.cjs');
const { cleanDocument, documentText } = require('../electron/document.cjs');

const doc = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

function fixture(t) {
  const store = new KnowledgeStore(':memory:', { examples: false });
  t.after(() => store.close());
  const library = store.createLibrary('畜牧笔记');
  const parent = store.createGroup(library.id, null, '猪生产学');
  const child = store.createGroup(library.id, parent.id, '饲喂');
  return { store, library, parent, child };
}

test('a nested Chinese notebook survives reopen, guards stale edits and restores trashed pages', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'zhiye-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'knowledge.sqlite');
  let store = new KnowledgeStore(file);
  const seeded = store.bootstrap();
  assert.equal(seeded.workspace.library.title, '畜牧产业知识合辑');
  store.createLibrary('新知识库');
  const group = store.createGroup(seeded.workspace.library.id, seeded.selection.groupId, '我自己的子分组');
  store.renameGroup(group.libraryId, group.id, '追踪指标');
  store.renameLibrary(group.libraryId, '畜牧产业资料库');
  const original = store.createNote(group.libraryId, group.id, '记录');
  const saved = store.saveNote({ id: original.id, title: '育肥批次', body: doc('今天记录饲料转化效率。'), revision: original.revision });
  assert.throws(() => store.saveNote({ ...original, title: '旧版本' }), /版本已变更/);
  assert.equal(saved.revision, original.revision + 1);
  store.close();
  store = new KnowledgeStore(file);
  try {
    assert.equal(store.libraries().length, 2);
    assert.equal(store.library(group.libraryId).title, '畜牧产业资料库');
    assert.equal(store.note(original.id).title, '育肥批次');
    assert.deepEqual(store.search(group.libraryId, '转化效率', seeded.selection.groupId)[0].path, ['猪生产学', '追踪指标']);
    store.trashNote(original.id);
    assert.equal(store.search(group.libraryId, '转化效率').length, 0);
    assert.equal(store.trash(group.libraryId)[0].id, original.id);
    store.restoreNote(original.id);
    assert.equal(store.search(group.libraryId, '转化效率')[0].id, original.id);
  } finally { store.close(); }
});

test('full-width and multi-term search return useful long-note excerpts without crossing the selected group', t => {
  const { store, library, parent, child } = fixture(t);
  const other = store.createGroup(library.id, null, '牛羊生产');
  const first = store.createNote(library.id, child.id, 'FCR 指标', doc('常规记录段落。'.repeat(150) + '育肥统计中的ＦＣＲ和采食量须注明单位。'));
  store.createNote(library.id, other.id, '牛羊采食量', doc('这里的 FCR 数据来自另一个组。'));
  const matches = store.search(library.id, 'fcr 采食量', parent.id);
  assert.deepEqual(matches.map(item => item.id), [first.id]);
  assert.match(matches[0].excerpt, /ＦＣＲ和采食量/);
  assert.equal(store.search(library.id, 'FCR').length, 2);
  assert.equal(store.search(library.id, '蜘蛛').length, 0);
});

test('backup imports new IDs and keeps tables, group paths, pinned pages and trash without overwriting existing notes', t => {
  const { store, library, parent, child } = fixture(t);
  const pinned = store.createNote(library.id, child.id, '饲喂记录', doc('第一条记录'));
  store.setPinned(pinned.id, true);
  const trashed = store.createNote(library.id, parent.id, '旧记录', doc('旧值'));
  store.trashNote(trashed.id);
  const dump = store.exportLibrary(library.id);
  dump.groups.reverse();
  const restored = store.importLibrary(dump);
  assert.equal(restored.library.title, '畜牧笔记（导入）');
  assert.equal(restored.groups.length, 2);
  assert.equal(restored.notes[0].pinned, true);
  assert.notEqual(restored.notes[0].id, pinned.id);
  assert.deepEqual(store.note(restored.notes[0].id).body, store.note(pinned.id).body);
  assert.equal(store.trash(restored.library.id)[0].title, '旧记录');
  const count = store.libraries().length;
  dump.groups = [{ id: 'a', parentId: 'b', title: '甲' }, { id: 'b', parentId: 'a', title: '乙' }];
  assert.throws(() => store.importLibrary(dump), /循环分组/);
  assert.equal(store.libraries().length, count);
  assert.equal(store.note(pinned.id).title, '饲喂记录');
});

test('note parsing retains supported text and removes unsafe link attributes', () => {
  const cleaned = cleanDocument({
    type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '甲', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
      { type: 'text', text: '乙', marks: [{ type: 'bold' }] },
    ] }],
  });
  assert.equal(documentText(cleaned), '甲乙');
  assert.equal(cleaned.content[0].content[0].marks, undefined);
  assert.equal(cleaned.content[0].content[1].marks[0].type, 'bold');
});

test('assistant scopes outbound text, records original note references and keeps original pages unchanged', async t => {
  const { store, library, parent, child } = fixture(t);
  const mine = store.createNote(library.id, parent.id, '主题', doc('本组内容。'));
  const descendant = store.createNote(library.id, child.id, '配方', doc('子组记录蛋白质口径。'));
  const out = store.createNote(library.id, null, '私密', doc('绝不能提交的无关材料。'));
  const calls = [];
  const ai = new KnowledgeAssistant(store, {
    async complete(prompt, options) {
      calls.push({ prompt, options });
      return { text: '测试结果 [笔记1]', webSources: options.webSearch ? [{ title: '资料', url: 'https://example.com/' }] : [] };
    },
  });
  const input = { requestId: 'one', libraryId: library.id, noteId: mine.id, groupId: parent.id, scope: 'group', sessionId: null, question: '' };
  const integrated = await ai.ask({ ...input, action: 'integrate' });
  assert.deepEqual(new Set(integrated.turn.notes.map(note => note.id)), new Set([mine.id, descendant.id]));
  assert.match(calls[0].prompt, /子组记录蛋白质口径/);
  assert.doesNotMatch(calls[0].prompt, /绝不能提交/);
  assert.equal(store.note(mine.id).contentText, '本组内容。');
  const answered = await ai.ask({ ...input, requestId: 'two', sessionId: integrated.session.id, action: 'ask', question: '蛋白质口径如何记录？' });
  assert.deepEqual(answered.turn.notes.map(note => note.id), [descendant.id]);
  const web = await ai.ask({ ...input, requestId: 'three', sessionId: integrated.session.id, action: 'ask', scope: 'web', noteId: out.id, question: '本月食品价格' });
  assert.equal(web.turn.webSources.length, 1);
  assert.equal(calls[2].options.webSearch, true);
  assert.doesNotMatch(calls[2].prompt, /蛋白质|绝不能提交|本组内容/);
  assert.equal(store.conversation(library.id, integrated.session.id).turns.length, 3);
  const noMatch = await ai.ask({ ...input, requestId: 'four', action: 'ask', question: '蜘蛛' });
  assert.match(noMatch.turn.answer, /没有找到/);
  assert.equal(calls.length, 3);
});

test('assistant rejects oversized full integration and does not persist a canceled request', async t => {
  const { store, library, parent } = fixture(t);
  const note = store.createNote(library.id, parent.id, '长文', doc('内容'.repeat(30300)));
  let onStart;
  const started = new Promise(resolve => { onStart = resolve; });
  const ai = new KnowledgeAssistant(store, {
    async complete(_prompt, { signal }) {
      onStart();
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('已取消')), { once: true }));
      return { text: '未送达', webSources: [] };
    },
  });
  const input = { requestId: 'first', libraryId: library.id, noteId: note.id, groupId: parent.id, sessionId: null, scope: 'note', question: '' };
  await assert.rejects(ai.ask({ ...input, action: 'outline' }), /超过单次完整整理容量/);
  const request = ai.ask({ ...input, requestId: 'second', scope: 'web', action: 'ask', question: '市场价格' });
  await started;
  ai.cancel('second');
  await assert.rejects(request, /已取消/);
  assert.deepEqual(store.sessions(library.id), []);
});
