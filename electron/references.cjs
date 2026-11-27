// File exchange follows the PaperDesk reference importer. EndNote libraries are accessed via exports.
const { DOMParser } = require('@xmldom/xmldom');
const { assetIdOf } = require('./assets.cjs');
const { webUrl } = require('./document.cjs');

const kinds = { JOUR: '期刊论文', BOOK: '图书', CHAP: '章节', THES: '学位论文', RPRT: '报告', WEB: '网页', CPAPER: '会议论文', GEN: '其他' };
const text = (value, limit) => typeof value === 'string' ? value.replace(/[\p{Cc}]/gu, ' ').trim().slice(0, limit) : '';
const yearOf = value => text(value, 40).match(/\b(?:1[5-9]|20|21)\d\d\b/)?.[0] || '';

function normalizeDoi(value) {
  const doi = text(value, 1000).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').toLowerCase();
  return /^10\.\d{4,9}\/[^\s]+$/u.test(doi) ? doi : '';
}

function cleanSource(input = {}) {
  const title = text(input.title, 600);
  if (!title) throw new Error('请填写文献或网页标题。');
  const doi = normalizeDoi(input.doi);
  if (!doi && text(input.doi, 1000)) throw new Error('请输入有效的 DOI，例如 10.1000/example。');
  return {
    kind: Object.hasOwn(kinds, input.kind) ? input.kind : 'GEN',
    title,
    authors: [...new Set((Array.isArray(input.authors) ? input.authors : []).map(value => text(value, 240)).filter(Boolean))].slice(0, 150),
    year: yearOf(input.year),
    publication: text(input.publication, 500),
    volume: text(input.volume, 60), issue: text(input.issue, 60), pages: text(input.pages, 100),
    doi, url: webUrl(input.url) || '', pdfId: assetIdOf(input.pdfId, 'pdf'),
  };
}

const normalize = value => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function sourceKey(source) {
  return [normalize(source.title), source.year, normalize(source.authors?.[0])].join('|');
}

function matchesSource(left, right) {
  if (left.doi && right.doi) return left.doi === right.doi;
  return Boolean(left.title && left.year && left.authors?.[0]) && sourceKey(left) === sourceKey(right);
}

function matchingSource(source, candidates) {
  if (source.doi) {
    const byDoi = candidates.filter(candidate => candidate.doi === source.doi);
    if (byDoi.length) return byDoi.length === 1 ? byDoi[0] : null;
  }
  const byDetails = candidates.filter(candidate => matchesSource(source, candidate));
  return byDetails.length === 1 ? byDetails[0] : null;
}

function boundedText(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('请选择有内容的 RIS 或 EndNote XML。');
  if (Buffer.byteLength(input) > 10 * 1024 * 1024) throw new Error('文献交换文件超过 10 MB，请分批导入。');
  return input.replace(/^\uFEFF/, '');
}

function parseRis(input) {
  const entries = [];
  let fields;
  let previous;
  for (const line of boundedText(input).split(/\r\n?|\n/)) {
    const match = /^([A-Z0-9]{2})\s{2}-\s?(.*)$/.exec(line);
    if (!match) {
      if (fields && previous && line.trim()) fields[previous].push(line.trim());
      continue;
    }
    const [, tag, value] = match;
    if (tag === 'TY') {
      if (fields) throw new Error('RIS 上一条记录缺少 ER 结束标记。');
      fields = { TY: [value.trim()] };
    } else if (tag === 'ER') {
      if (!fields) throw new Error('RIS 记录缺少 TY 起始标记。');
      const first = (...tags) => tags.map(tag => fields[tag]?.[0]).find(Boolean) || '';
      entries.push({
        ...cleanSource({
          kind: first('TY'), title: first('TI', 'T1', 'CT'), authors: [...(fields.AU || []), ...(fields.A1 || [])],
          year: first('PY', 'Y1', 'DA'), publication: first('JO', 'JF', 'T2', 'PB'),
          volume: first('VL'), issue: first('IS'), pages: [first('SP'), first('EP')].filter(Boolean).join('–'),
          doi: normalizeDoi(first('DO')), url: first('UR'),
        }),
        attachments: (fields.L1 || []).filter(Boolean),
      });
      if (entries.length > 10000) throw new Error('请分批导入，每次最多 10000 条文献。');
      fields = null;
    } else if (fields) (fields[tag] ||= []).push(value.trim());
    previous = tag;
  }
  if (fields || !entries.length) throw new Error('未找到完整的 RIS 记录。');
  return entries;
}

function parseEndNote(input) {
  const xml = boundedText(input);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('请使用 EndNote 直接导出的标准 XML 文件。');
  let doc;
  try {
    doc = new DOMParser({ onError(level, message) { if (level !== 'warning') throw new Error(message); } }).parseFromString(xml, 'text/xml');
  } catch { throw new Error('EndNote XML 格式无效。'); }
  const records = Array.from(doc.getElementsByTagName('record'));
  if (!records.length || records.length > 10000) throw new Error('XML 应包含 1–10000 条 EndNote 文献。');
  const typeNames = { 'Journal Article': 'JOUR', Book: 'BOOK', 'Book Section': 'CHAP', Thesis: 'THES', Report: 'RPRT', 'Web Page': 'WEB', 'Conference Paper': 'CPAPER' };
  const entries = records.map(record => {
    const texts = tag => Array.from(record.getElementsByTagName(tag)).map(element => element.textContent.trim()).filter(Boolean);
    const first = (...tags) => tags.map(tag => texts(tag)[0]).find(Boolean) || '';
    const urls = texts('url');
    return {
      ...cleanSource({
        kind: typeNames[record.getElementsByTagName('ref-type')[0]?.getAttribute('name')],
        title: first('title'), authors: texts('author'), year: first('year', 'date'),
        publication: first('secondary-title', 'full-title', 'periodical', 'publisher'),
        volume: first('volume'), issue: first('number', 'issue'), pages: first('pages'),
        doi: normalizeDoi(first('electronic-resource-num', 'doi')), url: urls.find(webUrl) || '',
      }),
      attachments: urls.filter(value => /^(?:internal-pdf:|file:|[A-Za-z]:[\\/]|\/)/i.test(value)),
      recordNumber: /^[1-9]\d{0,9}$/.test(first('rec-number')) ? first('rec-number') : '',
    };
  });
  const names = [...new Set(Array.from(doc.getElementsByTagName('database'))
    .map(node => text(node.getAttribute('name') || node.textContent, 160)).filter(Boolean))];
  return { records: entries, library: names.length === 1 ? names[0] : '', mixed: names.length > 1 };
}

function exportRis(sources) {
  return sources.map(item => {
    const fields = [['TY', item.kind], ['TI', item.title], ...item.authors.map(author => ['AU', author]),
      ['PY', item.year], [item.kind === 'JOUR' ? 'JO' : 'T2', item.publication], ['VL', item.volume],
      ['IS', item.issue], ['SP', item.pages.split(/[–-]/)[0]], ['EP', item.pages.split(/[–-]/)[1]],
      ['DO', item.doi], ['UR', item.url]];
    return fields.filter(([, value]) => value).map(([tag, value]) => `${tag}  - ${value}`).concat('ER  -').join('\r\n');
  }).join('\r\n\r\n') + '\r\n';
}

function authorName(value) {
  if (!value) return '';
  if (value.includes(',')) return value.split(',')[0].trim();
  const parts = value.trim().split(/\s+/);
  return parts.at(-1);
}

function referenceText(source) {
  return [source.authors.join(', '), source.year, source.title, source.publication,
    [source.volume, source.issue ? `(${source.issue})` : '', source.pages ? `:${source.pages}` : ''].join(''),
    source.doi ? `https://doi.org/${source.doi}` : source.url].filter(Boolean).join('. ');
}

module.exports = { cleanSource, parseRis, parseEndNote, exportRis, matchingSource, normalizeDoi, authorName, referenceText };
