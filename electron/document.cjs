const blocks = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'horizontalRule', 'table']);
const inline = new Set(['text', 'hardBreak']);
const paragraph = new Set(['paragraph']);
const rows = new Set(['tableRow']);
const cells = new Set(['tableCell', 'tableHeader']);
const marks = new Set(['bold', 'italic', 'strike', 'underline', 'code', 'highlight', 'link']);
const contentTypes = {
  doc: blocks, paragraph: inline, heading: inline, codeBlock: new Set(['text']),
  blockquote: blocks, bulletList: new Set(['listItem']), orderedList: new Set(['listItem']),
  taskList: new Set(['taskItem']), listItem: blocks, taskItem: blocks,
  table: rows, tableRow: cells, tableCell: blocks, tableHeader: blocks,
};

function webUrl(value) {
  if (typeof value !== 'string' || value.length > 2500) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function blankDocument() {
  return { type: 'doc', content: [{ type: 'paragraph' }] };
}

function cleanDocument(document) {
  if (document?.type !== 'doc') throw new Error('笔记正文格式无效。');
  let count = 0;
  let length = 0;
  function node(value, allowed, depth) {
    const type = value?.type;
    if (depth > 36 || ++count > 24000 || !allowed.has(type)) throw new Error('笔记包含不支持的格式或层级过深。');
    if (type === 'text') {
      if (typeof value.text !== 'string' || !value.text || (length += value.text.length) > 160000) throw new Error('单篇笔记最多支持 16 万字。');
      const accepted = new Map();
      for (const mark of Array.isArray(value.marks) ? value.marks : []) {
        if (!marks.has(mark?.type)) continue;
        if (mark.type === 'link') {
          const href = webUrl(mark.attrs?.href);
          if (href) accepted.set('link', { type: 'link', attrs: { href } });
        } else accepted.set(mark.type, { type: mark.type });
      }
      return { type, text: value.text, ...(accepted.size ? { marks: [...accepted.values()] } : {}) };
    }

    const result = { type };
    const attrs = value.attrs || {};
    const positive = (number, maximum) => Number.isInteger(number) && number > 0 && number <= maximum ? number : 1;
    if (type === 'heading') result.attrs = { level: positive(attrs.level, 3) };
    if (type === 'orderedList') result.attrs = { start: positive(attrs.start, 1000000) };
    if (type === 'taskItem') result.attrs = { checked: attrs.checked === true };
    if (cells.has(type)) {
      result.attrs = {
        colspan: positive(attrs.colspan, 40),
        rowspan: positive(attrs.rowspan, 200),
        colwidth: Array.isArray(attrs.colwidth) && attrs.colwidth.length <= 40
          ? attrs.colwidth.map(width => Number.isInteger(width) && width >= 0 && width <= 2000 ? width : 0)
          : null,
      };
    }

    const childTypes = contentTypes[type];
    if (!childTypes) return result;
    if (value.content != null && !Array.isArray(value.content)) throw new Error('笔记正文格式无效。');
    const children = (value.content || []).map(child => node(child, childTypes, depth + 1));
    if (type === 'listItem' || type === 'taskItem') {
      if (!paragraph.has(children[0]?.type)) children.unshift({ type: 'paragraph' });
    }
    if (!children.length && ['doc', 'blockquote', 'tableCell', 'tableHeader'].includes(type)) children.push({ type: 'paragraph' });
    if (!children.length && ['bulletList', 'orderedList', 'taskList', 'table', 'tableRow'].includes(type)) throw new Error('列表或表格结构无效。');
    if (children.length) result.content = children;
    return result;
  }
  return node(document, new Set(['doc']), 0);
}

function documentText(document) {
  function render(node) {
    if (node.type === 'text') return node.text;
    if (node.type === 'hardBreak') return '\n';
    const children = (node.content || []).map(render);
    if (node.type === 'tableRow') return children.join(' | ');
    if (['heading', 'paragraph', 'codeBlock'].includes(node.type)) return children.join('');
    return children.join('\n');
  }
  return render(document).trim();
}

module.exports = { blankDocument, cleanDocument, documentText, webUrl };
