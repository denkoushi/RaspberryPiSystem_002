// 台本が開いた画面の道と、成功した保存などの API を screens.jsonl に残す(coverage.mjs が読む)。
// 守っていること: query・本文・ID・clientKey は書かない。何が起きても台本は止めない。箱の中で動くので playwright を import しない。
import fs from 'node:fs';

// 残してよい道の部分: 英小文字で始まり、- で分けた語がどれも20字以下で数字が1つ以下。
// 箱の中からは道の一覧が見えないので形で決める。英小文字の単語だけの値は見分けられない
const keep = (seg) => !seg.startsWith('client-key') && /^[a-z][a-z0-9-]*$/.test(seg) && seg.split('-').every((w) => w.length <= 20 && (w.match(/\d/g)?.length ?? 0) <= 1);

export function maskPath(pathname) {
  const path = String(pathname).split(/[?#]/)[0];
  return `/${path.split('/').filter(Boolean).map((s) => (keep(s) ? s : ':id')).join('/')}`;
}

let pageCount = 0; // ページの通し番号

export function recordScreens(context, { name, file }) {
  const seen = new WeakSet();
  const write = (row) => {
    try {
      fs.appendFileSync(file, `${JSON.stringify({ t: new Date().toISOString(), name, ...row })}\n`);
    } catch { /* 記録だけなので止めない */ }
  };
  const httpUrl = (href) => {
    const url = new URL(href);
    return /^https?:$/.test(url.protocol) ? url : null;
  };
  const watch = (page) => {
    try {
      if (seen.has(page)) return;
      seen.add(page);
      const no = ++pageCount;
      let last = null;
      const note = (frame) => {
        try {
          if (frame !== page.mainFrame()) return;
          const url = httpUrl(frame.url());
          if (!url) return;
          const path = maskPath(url.pathname);
          if (path === last) return;
          last = path;
          write({ page: no, path });
        } catch { /* 記録だけなので止めない */ }
      };
      page.on('framenavigated', note);
      note(page.mainFrame()); // 新しい窓は、ここへ来たときに最初の画面を開き終えていることがある
    } catch { /* 記録だけなので止めない */ }
  };
  const onResponse = async (response) => {
    const method = response.request().method();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return;
    const url = httpUrl(response.url());
    const status = response.status();
    if (!url?.pathname.startsWith('/api/') || status < 200 || status >= 300) return;
    if (!(await response.serverAddr())) return; // 台本が route.fulfill で作った返事
    write({ api: `${method} ${maskPath(url.pathname)}`, status });
  };
  try {
    context.on('page', watch);
    context.on('response', (response) => { onResponse(response).catch(() => {}); });
    for (const page of context.pages()) watch(page);
  } catch { /* 記録だけなので止めない */ }
}
