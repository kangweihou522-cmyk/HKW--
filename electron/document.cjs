const { randomUUID } = require('node:crypto');
const { assetIdOf } = require('./assets.cjs');

const recordId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ? value : null;
const shortText = (value, limit) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, limit) : '';
const blocks = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'horizontalRule', 'table', 'figure']);
const inline = new Set(['text', 'hardBreak', 'citation', 'noteLink']);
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

function cleanCitation(value) {
  if (!recordId(value?.refId)) throw new Error('引文缺少有效的来源。');
  return {
    refId: value.refId, label: shortText(value.label, 160), pdfId: assetIdOf(value.pdfId, 'pdf'),
    pageIndex: Number.isInteger(value.pageIndex) && value.pageIndex >= 1 && value.pageIndex <= 100000 ? value.pageIndex : null,
    pageLabel: shortText(value.pageLabel, 68), locator: shortText(value.locator, 160),
    excerpt: typeof value.excerpt === 'string' ? value.excerpt.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim().slice(0, 2800) : '',
  };
}

function visitDocument(node, visit) {
  visit(node);
  for (const child of node.content || []) visitDocument(child, visit);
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
    if (type === 'heading') {
      result.attrs = { level: positive(attrs.level, 3), anchor: recordId(attrs.anchor) || randomUUID() };
    }
    if (type === 'figure') {
      const assetId = assetIdOf(attrs.assetId, 'image');
      if (!assetId) throw new Error('图片附件标识无效。');
      return { type, attrs: {
        assetId, caption: shortText(attrs.caption, 600),
        width: Number.isInteger(attrs.width) && attrs.width >= 25 && attrs.width <= 100 ? attrs.width : 100,
        citation: attrs.citation ? cleanCitation(attrs.citation) : null,
      } };
    }
    if (type === 'citation') return { type, attrs: cleanCitation(attrs) };
    if (type === 'noteLink') {
      if (!recordId(attrs.noteId)) throw new Error('关联笔记标识无效。');
      return { type, attrs: { noteId: attrs.noteId, anchor: recordId(attrs.anchor), label: shortText(attrs.label, 240) } };
    }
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
    if (node.type === 'citation' || node.type === 'noteLink') return node.attrs.label ? `〔${node.attrs.label}〕` : '';
    if (node.type === 'figure') return [node.attrs.caption, node.attrs.citation?.label].filter(Boolean).join(' ');
    const children = (node.content || []).map(render);
    if (node.type === 'tableRow') return children.join(' | ');
    if (['heading', 'paragraph', 'codeBlock'].includes(node.type)) return children.join('');
    return children.join('\n');
  }
  return render(document).trim();
}

module.exports = { blankDocument, cleanDocument, documentText, webUrl, visitDocument, recordId, cleanCitation };
