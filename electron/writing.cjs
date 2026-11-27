const fs = require('node:fs/promises');
const { Document, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, HeadingLevel, WidthType } = require('docx');
const { cleanDocument, visitDocument } = require('./document.cjs');
const { matchingSource, authorName, referenceText, exportRis } = require('./references.cjs');

function selectedSources(body, store) {
  const found = new Map();
  visitDocument(body, node => {
    const citation = node.type === 'citation' ? node.attrs : node.type === 'figure' ? node.attrs.citation : null;
    if (citation && !found.has(citation.refId)) found.set(citation.refId, store.source(citation.refId));
  });
  return [...found.values()];
}

function inspectWriting(body, store, target) {
  const cleaned = cleanDocument(body);
  const sources = selectedSources(cleaned, store);
  const matches = new Map(sources.flatMap(source => {
    const record = target && matchingSource(source, target.records);
    return record?.recordNumber ? [[source.id, record]] : [];
  }));
  return {
    body: cleaned, sources, matches, target: target?.name || '',
    unmatched: sources.filter(source => !matches.has(source.id)).map(source => source.title),
  };
}

const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const endnoteText = value => String(value || '').replace(/[{}@#;,\\\r\n]/g, ' ').trim();

function writingCitation(citation, research, endnote) {
  if (!citation) return '';
  if (endnote) {
    const record = research.matches.get(citation.refId);
    const author = endnoteText(authorName(record.authors[0]));
    const year = endnoteText(record.year);
    const metadata = [author, year].filter(Boolean).join(', ');
    const label = endnoteText(citation.pageLabel);
    return `{${metadata ? metadata + ' ' : ''}#${record.recordNumber}${label ? '@' + label : ''}}${citation.locator ? '（' + citation.locator + '）' : ''}`;
  }
  const index = research.sources.findIndex(source => source.id === citation.refId) + 1;
  const details = [citation.pageLabel || (citation.pageIndex ? `PDF 第 ${citation.pageIndex} 页` : ''), citation.locator].filter(Boolean);
  return `[${index}]${details.length ? `（${details.join(' · ')}）` : ''}`;
}

async function outputWriting({ body, store, target, mode, images, docx = false }) {
  const research = inspectWriting(body, store, target);
  const endnote = mode === 'endnote';
  if (endnote && research.unmatched.length) throw new Error('请先关联目标 EndNote 库，并核对所有引用的记录。');
  const references = endnote ? [] : research.sources.map((source, index) => `[${index + 1}] ${referenceText(source)}`);
  const imageFiles = new Map();
  let imageBytes = 0;
  async function loadImage(id) {
    if (!imageFiles.has(id)) {
      const image = await images(id);
      imageBytes += image.data.length;
      if (imageBytes > (docx ? 120 : 28) * 1024 * 1024) throw new Error(docx ? '本次导出的图片超过 120 MB，请分段导出。' : '本次复制的图片较多，请使用「导出 Word 文件」。');
      imageFiles.set(id, image);
    }
    return imageFiles.get(id);
  }

  function plain(node) {
    if (node.type === 'text') return node.text;
    if (node.type === 'hardBreak') return '\n';
    if (node.type === 'citation') return writingCitation(node.attrs, research, endnote);
    if (node.type === 'noteLink') return node.attrs.label;
    if (node.type === 'figure') return [node.attrs.caption || '〔图片〕', writingCitation(node.attrs.citation, research, endnote)].filter(Boolean).join(' ');
    const pieces = (node.content || []).map(plain);
    return pieces.join(node.type === 'tableRow' ? '\t' : ['paragraph', 'heading', 'codeBlock'].includes(node.type) ? '' : '\n');
  }

  async function html(node) {
    const type = node.type;
    if (type === 'text') {
      let value = escape(node.text);
      const tags = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code', highlight: 'mark' };
      for (const mark of node.marks || []) {
        const tag = tags[mark.type];
        if (tag) value = `<${tag}>${value}</${tag}>`;
        if (mark.type === 'link') value = `<a href="${escape(mark.attrs.href)}">${value}</a>`;
      }
      return value;
    }
    if (type === 'hardBreak') return '<br>';
    if (type === 'horizontalRule') return '<hr>';
    if (type === 'citation') return escape(writingCitation(node.attrs, research, endnote));
    if (type === 'noteLink') return escape(node.attrs.label);
    if (type === 'figure') {
      const file = await loadImage(node.attrs.assetId);
      const width = Math.max(1, Math.round(Math.min(file.width, 640) * node.attrs.width / 100));
      return `<p><img width="${width}" src="data:${file.mime};base64,${file.data.toString('base64')}" alt="${escape(node.attrs.caption)}"></p><p>${escape(plain(node))}</p>`;
    }
    const tags = { paragraph: 'p', heading: `h${node.attrs?.level || 1}`, bulletList: 'ul', orderedList: 'ol', taskList: 'ul',
      listItem: 'li', taskItem: 'li', blockquote: 'blockquote', codeBlock: 'pre', table: 'table', tableRow: 'tr', tableHeader: 'th', tableCell: 'td' };
    const tag = tags[type];
    const children = [];
    for (const child of node.content || []) children.push(await html(child));
    const attrs = type === 'tableCell' || type === 'tableHeader' ? ` colspan="${node.attrs.colspan}" rowspan="${node.attrs.rowspan}"`
      : type === 'table' ? ' border="1" cellspacing="0" cellpadding="5"' : '';
    return tag ? `<${tag}${attrs}>${children.join('')}</${tag}>` : children.join('');
  }

  function runs(node) {
    if (node.type === 'text') {
      const marks = new Set((node.marks || []).map(mark => mark.type));
      return [new TextRun({ text: node.text, bold: marks.has('bold'), italics: marks.has('italic'), strike: marks.has('strike'),
        ...(marks.has('underline') ? { underline: {} } : {}), ...(marks.has('highlight') ? { highlight: 'yellow' } : {}) })];
    }
    if (node.type === 'hardBreak') return [new TextRun({ break: 1 })];
    if (node.type === 'citation' || node.type === 'noteLink') return [new TextRun(plain(node))];
    return (node.content || []).flatMap(runs);
  }

  async function blocks(nodes, depth = 0) {
    const result = [];
    for (const node of nodes) {
      if (node.type === 'figure') {
        const image = await loadImage(node.attrs.assetId);
        const ratio = Math.min(1, 580 / image.width, 700 / image.height) * node.attrs.width / 100;
        result.push(new Paragraph({ children: [new ImageRun({ data: image.data, type: image.ext, altText: {
          title: node.attrs.caption || '图片', description: node.attrs.caption || '图片', name: '图片',
        }, transformation: { width: Math.max(1, Math.round(image.width * ratio)), height: Math.max(1, Math.round(image.height * ratio)) } })] }),
        new Paragraph(plain(node)));
      } else if (node.type === 'table') {
        const rows = [];
        for (const row of node.content) {
          const children = [];
          for (const cell of row.content) children.push(new TableCell({
            children: await blocks(cell.content, depth + 1), columnSpan: cell.attrs.colspan, rowSpan: cell.attrs.rowspan,
            ...(cell.type === 'tableHeader' ? { shading: { fill: 'E9F0E4' } } : {}),
          }));
          rows.push(new TableRow({ children }));
        }
        result.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
      } else if (['orderedList', 'taskList', 'bulletList', 'blockquote'].includes(node.type)) {
        if (node.type === 'blockquote') result.push(...await blocks(node.content, depth + 1));
        else for (const [index, item] of node.content.entries()) {
          const [first, ...rest] = item.content;
          const prefix = node.type === 'orderedList' ? `${(node.attrs.start || 1) + index}. ` : node.type === 'taskList' ? item.attrs.checked ? '☑ ' : '☐ ' : '• ';
          result.push(new Paragraph({ children: [new TextRun(prefix), ...runs(first)], indent: { left: (depth + 1) * 280 } }));
          result.push(...await blocks(rest, depth + 1));
        }
      } else if (node.type === 'horizontalRule') {
        result.push(new Paragraph('────────────────'));
      } else {
        const heading = node.type === 'heading' ? [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][node.attrs.level - 1] : undefined;
        result.push(new Paragraph({ children: runs(node), heading, ...(depth ? { indent: { left: 180 * depth } } : {}) }));
      }
    }
    return result;
  }

  if (docx) {
    const children = await blocks(research.body.content);
    if (references.length) children.push(new Paragraph({ text: '参考文献', heading: HeadingLevel.HEADING_2 }), ...references.map(value => new Paragraph(value)));
    return Packer.toBuffer(new Document({ sections: [{ children }] }));
  }
  return {
    text: [plain(research.body), ...(references.length ? ['参考文献', ...references] : [])].join('\n'),
    html: `<!doctype html><html><head><meta charset="UTF-8"></head><body>${await html(research.body)}${references.length ? '<h2>参考文献</h2>' : ''}${references.map(value => `<p>${escape(value)}</p>`).join('')}</body></html>`,
  };
}

function writingRis(body, store) {
  const sources = selectedSources(cleanDocument(body), store);
  if (!sources.length) throw new Error('这段内容还没有可导出的文献引文。');
  return exportRis(sources);
}

module.exports = { inspectWriting, outputWriting, writingRis };
