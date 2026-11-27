const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { blankDocument, cleanDocument, documentText, visitDocument, recordId } = require('./document.cjs');
const { findNotes, matchingExcerpt } = require('./search.cjs');
const { seed } = require('./sample.cjs');
const { cleanSource, matchingSource, normalizeDoi } = require('./references.cjs');

const schemaVersion = 2;

const schema = `
  CREATE TABLE libraries (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE groups (
    id TEXT PRIMARY KEY, library_id TEXT NOT NULL REFERENCES libraries(id),
    parent_id TEXT REFERENCES groups(id), title TEXT NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX groups_library ON groups(library_id, parent_id);
  CREATE TABLE notes (
    id TEXT PRIMARY KEY, library_id TEXT NOT NULL REFERENCES libraries(id),
    group_id TEXT REFERENCES groups(id), title TEXT NOT NULL, body TEXT NOT NULL, body_text TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    trash_at INTEGER, pinned INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE INDEX notes_library ON notes(library_id, group_id, trash_at);
  CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, library_id TEXT NOT NULL REFERENCES libraries(id),
    title TEXT NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_library ON sessions(library_id, updated_at);
  CREATE TABLE turns (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), scope_key TEXT NOT NULL,
    action TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL,
    notes TEXT NOT NULL, web_sources TEXT NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX turns_session ON turns(session_id);
`;

const sourcesSchema = `
  CREATE TABLE sources (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sources_title ON sources(title);
`;

const noteColumns = `id, library_id AS libraryId, group_id AS groupId, title, body_text AS contentText,
  created_at AS createdAt, updated_at AS updatedAt, trash_at AS trashAt, pinned, revision`;
const noteSummaryColumns = `id, library_id AS libraryId, group_id AS groupId, title, substr(body_text, 1, 150) AS excerpt,
  created_at AS createdAt, updated_at AS updatedAt, trash_at AS trashAt, pinned, revision`;
const groupColumns = 'id, library_id AS libraryId, parent_id AS parentId, title';
const sorting = 'pinned DESC, updated_at DESC, rowid DESC';
const libraryColumns = 'id, title, created_at AS createdAt';
const sessionColumns = 'id, library_id AS libraryId, title, updated_at AS updatedAt';

function titleOf(value, fallback = '') {
  if (typeof value !== 'string') throw new Error('请输入名称。');
  const title = value.trim() || fallback;
  if (!title || title.length > 120 || /[\u0000-\u001f]/.test(title)) throw new Error('名称应为 1–120 个字，且不能包含换行。');
  return title;
}

function summary(row) {
  return { ...row, pinned: row.pinned === 1 };
}

function decodeTurn(row) {
  return {
    id: row.id, action: row.action, scope: row.scope_key.split(':')[0],
    question: row.question, answer: row.answer, notes: JSON.parse(row.notes),
    webSources: JSON.parse(row.web_sources), createdAt: row.created_at,
  };
}

class KnowledgeStore {
  constructor(filename, { examples = true, readonly = false } = {}) {
    this.db = new DatabaseSync(filename, { readOnly: readonly, allowExtension: false });
    try {
      const { user_version: version } = this.db.prepare('PRAGMA user_version').get();
      if (version > schemaVersion || readonly && version !== schemaVersion) throw new Error('请使用适合此数据库版本的知页。');
      if (readonly) return;
      this.db.exec('PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
      if (version < schemaVersion) this.transaction(() => {
        if (!version) this.db.exec(schema);
        this.db.exec(sourcesSchema);
        if (!version && examples) seed(this);
        if (version === 1) {
          const update = this.db.prepare('UPDATE notes SET body = ? WHERE id = ?');
          for (const item of this.db.prepare('SELECT id, body FROM notes').iterate()) {
            // Keep note IDs, timestamps, pin state and revision unchanged on upgrade.
            const body = cleanDocument(JSON.parse(item.body));
            update.run(JSON.stringify(body), item.id);
          }
        }
        this.db.exec(`PRAGMA user_version = ${schemaVersion}`);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  transaction(task) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = task();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() { this.db.close(); }

  getPreference(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM preferences WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }

  setPreference(key, value) {
    this.db.prepare('INSERT INTO preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  library(id) {
    const library = this.db.prepare(`SELECT ${libraryColumns} FROM libraries WHERE id = ?`).get(id);
    if (!library) throw new Error('知识库不存在。');
    return { ...library };
  }

  createLibrary(title) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO libraries VALUES (?, ?, ?)').run(id, titleOf(title), Date.now());
    return this.library(id);
  }

  renameLibrary(id, title) {
    this.library(id);
    this.db.prepare('UPDATE libraries SET title = ? WHERE id = ?').run(titleOf(title), id);
    return this.library(id);
  }

  groups(libraryId) {
    return this.db.prepare(`SELECT ${groupColumns} FROM groups WHERE library_id = ? ORDER BY rowid`).all(libraryId);
  }

  group(id, libraryId) {
    const group = this.db.prepare(`SELECT ${groupColumns} FROM groups WHERE id = ? AND library_id = ?`).get(id, libraryId);
    if (!group) throw new Error('分组不存在或属于另一个知识库。');
    return { ...group };
  }

  createGroup(libraryId, parentId, title) {
    this.library(libraryId);
    if (parentId !== null) this.group(parentId, libraryId);
    const id = randomUUID();
    this.db.prepare('INSERT INTO groups VALUES (?, ?, ?, ?, ?)').run(id, libraryId, parentId, titleOf(title), Date.now());
    return this.group(id, libraryId);
  }

  renameGroup(libraryId, id, title) {
    this.group(id, libraryId);
    this.db.prepare('UPDATE groups SET title = ? WHERE id = ?').run(titleOf(title), id);
    return this.group(id, libraryId);
  }

  deleteGroup(libraryId, id) {
    this.group(id, libraryId);
    const hasChildren = this.db.prepare('SELECT 1 FROM groups WHERE parent_id = ? LIMIT 1').get(id);
    const hasNotes = this.db.prepare('SELECT 1 FROM notes WHERE group_id = ? LIMIT 1').get(id);
    if (hasChildren || hasNotes) throw new Error('请先移出分组内的笔记、清理回收站并删除子分组。');
    this.db.prepare('DELETE FROM groups WHERE id = ?').run(id);
  }

  libraries() {
    return this.db.prepare(`SELECT ${libraryColumns} FROM libraries ORDER BY rowid`).all();
  }

  workspace(libraryId) {
    const library = this.library(libraryId);
    const notes = this.db.prepare(`SELECT ${noteSummaryColumns} FROM notes WHERE library_id = ? AND trash_at IS NULL ORDER BY ${sorting}`).all(libraryId).map(summary);
    return { library, groups: this.groups(libraryId), notes };
  }

  bootstrap() {
    const libraries = this.libraries();
    const selection = this.getPreference('selection');
    const library = libraries.find(item => item.id === selection?.libraryId) || libraries[0];
    return { libraries, workspace: library ? this.workspace(library.id) : null, selection };
  }

  note(id, { includeTrash = false } = {}) {
    const row = this.db.prepare(`SELECT ${noteColumns}, body FROM notes WHERE id = ? AND (trash_at IS NULL OR ? = 1)`).get(id, includeTrash ? 1 : 0);
    if (!row) throw new Error('这篇笔记不存在或已移至回收站。');
    return { ...summary(row), body: JSON.parse(row.body), position: this.getPreference(`position:${id}`) };
  }

  noteSummary(id) {
    return summary(this.db.prepare(`SELECT ${noteSummaryColumns} FROM notes WHERE id = ?`).get(id));
  }

  createNote(libraryId, groupId, title = '未命名笔记', body = blankDocument()) {
    this.library(libraryId);
    if (groupId !== null) this.group(groupId, libraryId);
    const id = randomUUID();
    const now = Date.now();
    const cleaned = this.noteBody(body);
    this.db.prepare(`INSERT INTO notes
      (id, library_id, group_id, title, body, body_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, libraryId, groupId, titleOf(title, '未命名笔记'), JSON.stringify(cleaned), documentText(cleaned), now, now);
    return this.note(id);
  }

  noteBody(body) {
    const cleaned = cleanDocument(body);
    const references = new Set();
    visitDocument(cleaned, node => {
      if (node.type === 'citation') references.add(node.attrs.refId);
      if (node.type === 'figure' && node.attrs.citation) references.add(node.attrs.citation.refId);
    });
    for (const id of references) this.source(id);
    return cleaned;
  }

  saveNote({ id, title, body, revision }) {
    const cleaned = this.noteBody(body);
    const updated = this.db.prepare(`UPDATE notes SET title = ?, body = ?, body_text = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND trash_at IS NULL`)
      .run(titleOf(title, '未命名笔记'), JSON.stringify(cleaned), documentText(cleaned), Date.now(), id, revision);
    if (!updated.changes) throw new Error('笔记版本已变更，当前编辑未覆盖本地笔记。');
    return this.noteSummary(id);
  }

  moveNote(id, groupId) {
    const note = this.note(id);
    if (groupId !== null) this.group(groupId, note.libraryId);
    this.db.prepare('UPDATE notes SET group_id = ? WHERE id = ?').run(groupId, id);
    return this.noteSummary(id);
  }

  setPinned(id, pinned) {
    this.note(id);
    this.db.prepare('UPDATE notes SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
    return this.noteSummary(id);
  }

  trashNote(id) {
    this.note(id);
    this.db.prepare('UPDATE notes SET trash_at = ? WHERE id = ?').run(Date.now(), id);
  }

  trash(libraryId) {
    this.library(libraryId);
    return this.db.prepare(`SELECT ${noteSummaryColumns} FROM notes WHERE library_id = ? AND trash_at IS NOT NULL ORDER BY trash_at DESC`).all(libraryId).map(summary);
  }

  restoreNote(id) {
    this.note(id, { includeTrash: true });
    this.db.prepare('UPDATE notes SET trash_at = NULL WHERE id = ?').run(id);
    return this.noteSummary(id);
  }

  purgeNote(id) {
    this.db.prepare('DELETE FROM notes WHERE id = ? AND trash_at IS NOT NULL').run(id);
  }

  materials(libraryId, groupId = null) {
    const groups = this.groups(libraryId);
    const parents = new Map(groups.map(group => [group.id, group]));
    const paths = new Map([[null, []]]);
    function ancestors(id) {
      if (paths.has(id)) return paths.get(id);
      const path = [];
      for (let cursor = parents.get(id); cursor; cursor = parents.get(cursor.parentId)) path.unshift(cursor);
      paths.set(id, path);
      return path;
    }
    const notes = this.db.prepare(`SELECT ${noteColumns} FROM notes WHERE library_id = ? AND trash_at IS NULL ORDER BY ${sorting}`).all(libraryId);
    return notes
      .filter(note => !groupId || ancestors(note.groupId).some(group => group.id === groupId))
      .map(note => ({ ...summary(note), path: ancestors(note.groupId).map(group => group.title) }));
  }

  search(libraryId, query, groupId = null) {
    this.library(libraryId);
    if (groupId) this.group(groupId, libraryId);
    return findNotes(this.materials(libraryId, groupId), query).map(note => ({
      id: note.id, groupId: note.groupId, title: note.title, path: note.path, updatedAt: note.updatedAt,
      excerpt: matchingExcerpt(note.contentText, query),
    }));
  }

  sessions(libraryId) {
    return this.db.prepare(`SELECT ${sessionColumns} FROM sessions WHERE library_id = ? ORDER BY updated_at DESC, rowid DESC`).all(libraryId);
  }

  session(libraryId, id) {
    const row = this.db.prepare(`SELECT ${sessionColumns} FROM sessions WHERE library_id = ? AND id = ?`).get(libraryId, id);
    if (!row) throw new Error('对话不存在或属于另一个知识库。');
    return { ...row };
  }

  conversation(libraryId, id) {
    const session = this.session(libraryId, id);
    const turns = this.db.prepare('SELECT * FROM turns WHERE session_id = ? ORDER BY rowid').all(id).map(decodeTurn);
    return { session, turns };
  }

  history(sessionId, scopeKey) {
    if (!sessionId) return [];
    return this.db.prepare('SELECT * FROM turns WHERE session_id = ? AND scope_key = ? AND action = ? ORDER BY rowid DESC LIMIT 3')
      .all(sessionId, scopeKey, 'ask').map(decodeTurn).reverse();
  }

  recordTurn(libraryId, sessionId, turn) {
    return this.transaction(() => {
      const now = Date.now();
      if (sessionId) {
        this.session(libraryId, sessionId);
        this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
      } else {
        sessionId = randomUUID();
        const label = turn.question.replace(/\s+/g, ' ').slice(0, 42);
        this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(sessionId, libraryId, label, now);
      }
      const id = randomUUID();
      this.db.prepare('INSERT INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, sessionId, turn.scopeKey, turn.action, turn.question, turn.answer, JSON.stringify(turn.notes), JSON.stringify(turn.webSources), now);
      return {
        session: this.session(libraryId, sessionId),
        turn: decodeTurn(this.db.prepare('SELECT * FROM turns WHERE id = ?').get(id)),
      };
    });
  }

  sources(query = '', limit = 80) {
    const term = typeof query === 'string' ? query.trim().slice(0, 300) : '';
    const canonical = normalizeDoi(term);
    return this.db.prepare(`SELECT id, data FROM sources
      WHERE ? = '' OR instr(lower(title), lower(?)) > 0 OR instr(lower(data), lower(?)) > 0 OR (? != '' AND json_extract(data, '$.doi') = ?)
      ORDER BY updated_at DESC, title LIMIT ?`).all(term, term, term, canonical, canonical, limit)
      .map(item => ({ id: item.id, ...JSON.parse(item.data) }));
  }

  source(id) {
    const row = this.db.prepare('SELECT data FROM sources WHERE id = ?').get(id);
    if (!row) throw new Error('文献条目不存在。');
    return { id, ...JSON.parse(row.data) };
  }

  saveSource(input, id = null, candidates) {
    const source = cleanSource(input);
    if (id) this.source(id);
    else {
      const found = matchingSource(source, candidates ?? this.sources('', -1));
      if (found) return { item: found, duplicate: true };
      id = randomUUID();
    }
    this.db.prepare(`INSERT INTO sources VALUES (?, ?, ?, ?) ON CONFLICT(id)
      DO UPDATE SET title = excluded.title, data = excluded.data, updated_at = excluded.updated_at`)
      .run(id, source.title, JSON.stringify(source), Date.now());
    return { item: { id, ...source }, duplicate: false };
  }

  importSources(records) {
    return this.transaction(() => {
      const candidates = this.sources('', -1);
      let imported = 0;
      let attached = 0;
      for (const input of records) {
        const result = this.saveSource(input, null, candidates);
        if (!result.duplicate) {
          candidates.push(result.item);
          imported++;
        } else if (input.pdfId && !result.item.pdfId) {
          const updated = this.saveSource({ ...result.item, pdfId: input.pdfId }, result.item.id);
          Object.assign(result.item, updated.item);
          attached++;
        }
      }
      return { imported, duplicates: records.length - imported, attached };
    });
  }

  backlinks(id, kind) {
    const field = kind === 'source' ? 'refId' : 'noteId';
    const statement = this.db.prepare(`SELECT id, title, library_id AS libraryId, group_id AS groupId
      FROM notes WHERE trash_at IS NULL AND EXISTS (
        SELECT 1 FROM json_tree(notes.body) WHERE type = 'text' AND key = ? AND atom = ?
      ) ORDER BY updated_at DESC LIMIT 150`);
    return statement.all(field, id);
  }

  noteTargets(query) {
    const term = String(query ?? '').trim().slice(0, 300);
    return this.db.prepare(`SELECT notes.id, notes.title, notes.library_id AS libraryId, libraries.title AS libraryTitle
      FROM notes JOIN libraries ON libraries.id = notes.library_id WHERE trash_at IS NULL
      AND (? = '' OR instr(lower(notes.title), lower(?)) > 0) ORDER BY notes.updated_at DESC LIMIT 80`).all(term, term);
  }

  assetIds() {
    const files = new Set();
    for (const row of this.db.prepare('SELECT body FROM notes').iterate()) {
      visitDocument(JSON.parse(row.body), node => {
        const cite = node.type === 'citation' ? node.attrs : node.type === 'figure' ? node.attrs.citation : null;
        if (node.type === 'figure') files.add(node.attrs.assetId);
        if (cite?.pdfId) files.add(cite.pdfId);
      });
    }
    for (const row of this.db.prepare("SELECT json_extract(data, '$.pdfId') AS asset FROM sources").iterate()) {
      if (row.asset) files.add(row.asset);
    }
    return files;
  }

  setNotePosition(id, input) {
    if (!recordId(id)) return;
    const position = {
      top: Math.min(10000000, Math.max(0, Number(input.top) || 0)),
      anchor: recordId(input.anchor), offset: Math.min(50000, Math.max(-1000, Number(input.offset) || 0)),
      reading: input.reading === true,
    };
    this.setPreference(`position:${id}`, position);
  }

  exportLibrary(libraryId) {
    const notes = this.db.prepare('SELECT id FROM notes WHERE library_id = ? ORDER BY rowid').all(libraryId)
      .map(({ id }) => this.note(id, { includeTrash: true }))
      .map(({ id, title, groupId, body, pinned, createdAt, updatedAt, trashAt }) => ({ id, title, groupId, body, pinned, createdAt, updatedAt, trashAt }));
    for (const note of notes) visitDocument(note.body, node => {
      if (['figure', 'citation', 'noteLink'].includes(node.type)) throw new Error('此知识库包含图片、引文或笔记链接，请使用「打包迁移」保留它们。');
    });
    return { format: 'zhiye-notebook', version: 1, library: this.library(libraryId), groups: this.groups(libraryId), notes };
  }

  importLibrary(backup) {
    if (backup?.format !== 'zhiye-notebook' || backup.version !== 1 || !Array.isArray(backup.groups) || !Array.isArray(backup.notes)
      || backup.groups.length > 10000 || backup.notes.length > 30000) throw new Error('此文件不是支持的知页知识库备份。');
    return this.transaction(() => {
      const name = titleOf(backup.library?.title);
      const titles = new Set(this.libraries().map(item => item.title));
      let title = name;
      for (let index = 1; titles.has(title); index++) title = `${name.slice(0, 105)}（导入${index === 1 ? '' : index}）`;
      const library = this.createLibrary(title);
      const groupIds = new Map([[null, null]]);
      const source = new Map();
      const children = new Map();
      for (const group of backup.groups) {
        if (typeof group?.id !== 'string' || !group.id || source.has(group.id)) throw new Error('备份分组标识无效。');
        source.set(group.id, group);
        if (!children.has(group.parentId)) children.set(group.parentId, []);
        children.get(group.parentId).push(group);
      }
      const parents = [null];
      for (let index = 0; index < parents.length; index++) {
        const parent = parents[index];
        for (const group of children.get(parent) || []) {
          const created = this.createGroup(library.id, groupIds.get(parent), group.title);
          groupIds.set(group.id, created.id);
          parents.push(group.id);
        }
      }
      if (groupIds.size !== source.size + 1) throw new Error('备份分组包含缺失父项或循环分组。');
      const restoreMeta = this.db.prepare('UPDATE notes SET created_at = ?, updated_at = ?, trash_at = ?, pinned = ? WHERE id = ?');
      const timestamp = (value, fallback) => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000 ? value : fallback;
      for (const note of backup.notes) {
        if (!note || typeof note.title !== 'string' || !note.body) throw new Error('备份笔记缺少标题或正文。');
        if (!groupIds.has(note.groupId)) throw new Error('备份笔记所在分组不存在。');
        const created = this.createNote(library.id, groupIds.get(note.groupId), note.title, note.body);
        restoreMeta.run(timestamp(note.createdAt, created.createdAt), timestamp(note.updatedAt, created.updatedAt), timestamp(note.trashAt, null), note.pinned === true ? 1 : 0, created.id);
      }
      return this.workspace(library.id);
    });
  }
}

module.exports = { KnowledgeStore, titleOf, schemaVersion };
