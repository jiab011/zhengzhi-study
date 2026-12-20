ZZQuizPage('books', ({ index, questions, rows, session, clear, el, btn, content, filters }) => {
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
      return { title: c.title || c.name || c.chapterTitle, group };
    });
    b.count = b.chapters.reduce((n, c) => n + c.group.length, 0);
  }
  function open(book = books[0], chapter = book?.chapters[0]) {
    clear('special');
    const tabs = el(filters, 'div', '', 'tabs');
    for (const b of books) btn(tabs, b.title + '（' + b.count + ' 题）', () => open(b), b === book);
    if (!chapter) return el(content, 'p', '章节目录正在准备中。');
    const toc = el(filters, 'div', '', 'tabs chapters');
    for (const c of book.chapters) btn(toc, c.title + ' · ' + c.group.length, () => open(book, c), c === chapter);
    session(chapter.group);
  }
  return { label: '按书顺序', open: () => open() };
});
