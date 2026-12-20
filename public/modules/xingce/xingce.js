ZZQuizPage('books', ({ index, questions, rows, session, clear, el, tabBtn, subBtn, content, filters, subbarMain }) => {
  let selected;
  const books = index.length ? index : [...new Set(questions.map(q => q.book).filter(Boolean))]
    .map(id => ({ id, title: id === 'wen' ? '行测文' : '行测理', raw: {} }));
  const order = (a, b) => a.bookOrder - b.bookOrder;
  for (const b of books) {
    const listed = rows(b.raw);
    const all = (listed.length ? listed : questions.filter(q => q.book === b.id)).sort(order);
    const chapters = b.raw.chapters || [...new Map(all.map(q => [q.chapterId || q.chapterTitle,
      { id: q.chapterId || q.chapterTitle, title: q.chapterTitle || '全册' }])).values()];
    b.chapters = chapters.map(c => {
      const selected = rows(c);
      const group = selected.length ? selected : all.filter(q => (q.chapterId || q.chapterTitle) === (c.id || c.chapterId));
      return { id:c.id || c.chapterId || group[0]?.id, title: c.title || c.name || c.chapterTitle, group };
    });
    b.count = b.chapters.reduce((n, c) => n + c.group.length, 0);
  }
  function open(book = books[0], chapter = book?.chapters[0]) {
    clear('special');
    selected = {bookId:book?.id,chapterId:chapter?.id};
    const tabs = el(subbarMain, 'div', '', 'qz-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '行测册别');
    for (const b of books) tabBtn(tabs, b.title, b.count, () => open(b), b === book);
    if (!chapter) return el(content, 'p', '章节目录正在准备中。', 'empty');
    const toc = el(filters, 'div', '', 'qz-sub-tabs xc-chapters');
    for (const c of book.chapters) subBtn(toc, c.title, c.group.length, () => open(book, c), c === chapter);
    session(chapter.group);
  }
  return { position:() => selected, label: '按书顺序', open: () => open() };
});
