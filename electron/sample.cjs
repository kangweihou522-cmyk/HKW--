const text = (value, mark) => ({ type: 'text', text: value, ...(mark ? { marks: [{ type: mark }] } : {}) });
const p = value => ({ type: 'paragraph', content: [text(value)] });
const h = value => ({ type: 'heading', attrs: { level: 2 }, content: [text(value)] });
const listItem = value => ({ type: 'listItem', content: [p(value)] });
const cell = (value, header) => ({ type: header ? 'tableHeader' : 'tableCell', content: [p(value)] });
const row = (values, header = false) => ({ type: 'tableRow', content: values.map(value => cell(value, header)) });

function seed(store) {
  const library = store.createLibrary('畜牧产业知识合辑');
  const pigs = store.createGroup(library.id, null, '猪生产学');
  store.createGroup(library.id, pigs.id, '营养与饲喂');
  store.createGroup(library.id, pigs.id, '生产指标');
  for (const title of ['牛羊生产学', '家禽生产学', '猪产业发展', '牛羊产业发展', '家禽产业发展', '饲料工业产业发展', '食品价格']) {
    store.createGroup(library.id, null, title);
  }
  const note = store.createNote(library.id, pigs.id, '生猪生产管理笔记', {
    type: 'doc',
    content: [
      { type: 'blockquote', content: [p('示例笔记｜把生产知识整理成一套可补充、可复盘的记录框架。')] },
      h('按生产阶段建立记录'),
      p('以批次为单位记录。同一阶段沿用统一的字段，方便回看资料、横向比较和追溯异常。'),
      { type: 'table', content: [
        row(['生产阶段', '建议记录', '复盘问题'], true),
        row(['配种与妊娠', '配种日期、胎次、妊娠检查', '不同胎次的表现是否一致？']),
        row(['分娩与哺乳', '产仔记录、初生与断奶记录', '异常集中在哪些批次？']),
        row(['保育与育肥', '采食、体重、转群与出栏', '变化出现在什么阶段？']),
      ] },
      h('复盘时先看这三个问题'),
      { type: 'orderedList', content: [
        listItem('记录对象和统计周期是否一致？'),
        listItem('变化可能受哪些管理条件影响，有没有缺失的数据？'),
        listItem('判断是否有原始记录或文献支持，哪些还需要核对？'),
      ] },
      h('资料和待查问题'),
      p('补充资料时记下出处、日期和适用条件。把待核实的判断单独列出，下次学习时继续追踪。'),
    ],
  });
  store.setPinned(note.id, true);
  store.createNote(library.id, pigs.id, '养殖数据记录模板', {
    type: 'doc',
    content: [h('批次基础信息'), p('时间、场区、批次、生产阶段、负责人员。'), h('生产数据与异常'), p('填入数据口径、单位、数据来源和现场观察。')],
  });
  store.createNote(library.id, pigs.id, '分阶段学习清单', {
    type: 'doc',
    content: [h('阅读计划'), { type: 'taskList', content: [
      { type: 'taskItem', attrs: { checked: false }, content: [p('了解繁殖与生产周期')] },
      { type: 'taskItem', attrs: { checked: false }, content: [p('整理营养与饲喂资料')] },
      { type: 'taskItem', attrs: { checked: false }, content: [p('建立常用生产指标清单')] },
    ] }],
  });
  store.setPreference('selection', { libraryId: library.id, groupId: pigs.id, noteId: note.id });
}

module.exports = { seed };
