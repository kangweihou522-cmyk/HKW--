const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const ignored = new Set(['的', '和', '了', '是', '吗', '有', '用', '我', '你', '中', '里', '能', '请', '它', '这', '那', '要', '为', '在', 'how', 'what', 'the', 'a', 'of', 'and', 'to', 'are', 'is', 'for']);

function normalize(text) {
  return String(text ?? '').normalize('NFKC').toLocaleLowerCase('zh-CN');
}

function tokenList(query) {
  const terms = [...segmenter.segment(normalize(query))]
    .filter(item => item.isWordLike && !ignored.has(item.segment))
    .map(item => item.segment);
  return [...new Set(terms)].slice(0, 18);
}

function matchingExcerpt(text, query, limit = 160) {
  if (text.length <= limit) return text;
  const body = normalize(text);
  const phrase = normalize(query).trim();
  const exact = phrase ? body.indexOf(phrase) : -1;
  const terms = tokenList(query);
  const hits = terms.map(term => ({ term, index: body.indexOf(term) })).filter(hit => hit.index >= 0);
  hits.sort((a, b) => b.term.length - a.term.length || a.index - b.index);
  const index = exact >= 0 ? exact : hits[0]?.index ?? 0;
  const start = Math.max(0, Math.min(index - Math.floor(limit / 4), text.length - limit));
  return `${start ? '…' : ''}${text.slice(start, start + limit).trim()}${start + limit < text.length ? '…' : ''}`;
}

function findNotes(notes, query, { limit = 50, conversational = false } = {}) {
  const phrase = normalize(query).trim().replace(/\s+/g, ' ');
  if (!phrase) return [];
  const terms = tokenList(phrase);
  const explicitParts = phrase.split(/\s+/).filter(Boolean);
  const results = [];
  for (const note of notes) {
    const title = normalize(note.title);
    const path = normalize(note.path?.join(' ') || '');
    const text = normalize(note.contentText);
    const fields = [title, text, path];
    const includes = term => fields.some(field => field.includes(term));
    const exactScore = (title.includes(phrase) ? 24 : 0) + (text.includes(phrase) ? 12 : 0) + (path.includes(phrase) ? 8 : 0);
    const matched = terms.filter(includes);
    if (!exactScore && (!matched.length || (!conversational && explicitParts.length > 1 && !explicitParts.every(includes)))) continue;
    const score = exactScore + matched.reduce((sum, term) => sum + (
      (title.includes(term) ? 6 : 0) + (text.includes(term) ? 3 : 0) + (path.includes(term) ? 2 : 0)
    ) * (term.length > 1 ? 1 : 0.35), 0) + (matched.length / Math.max(1, terms.length));
    results.push({ note, score });
  }
  return results
    .sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt)
    .slice(0, limit)
    .map(({ note }) => note);
}

module.exports = { findNotes, matchingExcerpt };
