// 「批量整理」：把用户贴进来的网址整理成一张待办单，交给浏览器插件的批量标签页一个个打开处理
// 每一项：{ key 记录 id, url, title, site, group 课程名（空 = 不归课）, gidx 课里第几个, expand 要先展开（播放列表 / 多 P 视频） }
// 字幕、转写都要在浏览器里取（YouTube 字幕要播放器现算的令牌，B 站字幕要登录状态），软件自己只负责认网址和扫网页

const decode = s => String(s || '').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
  e = e.toLowerCase();
  if (e[0] === '#') { const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch (err) { return m; } }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e];
});

// 从一大段文字里挑出网址和单独写的 BV 号（一行一个、空格隔开、夹在别的文字里都行）
function tokens(text) {
  const out = [], seen = new Set();
  for (let t of String(text || '').match(/https?:\/\/[^\s<>"'，。；、（）]+|BV[0-9A-Za-z]{10}/g) || []) {
    t = t.replace(/[)\]}>.,;:!?]+$/, '');
    if (!seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

const yt = id => ({ key: 'yt_' + id, url: 'https://www.youtube.com/watch?v=' + id, site: 'youtube' });
const vm = id => ({ key: 'vm_' + id, url: 'https://vimeo.com/' + id, site: 'vimeo' });
// B 站：写了 ?p=N 就只做那一 P；没写的先打开看有几 P，多 P 的每一 P 都做（展开在插件里做，用的是页面上的登录状态）
const bili = (bvid, p) => p > 0
  ? { key: `${bvid}_p${p}`, url: `https://www.bilibili.com/video/${bvid}/${p > 1 ? '?p=' + p : ''}`, site: 'bili' }
  : { key: 'blv_' + bvid, url: `https://www.bilibili.com/video/${bvid}/`, site: 'bili', expand: true, title: 'B 站 ' + bvid };

// 一个网址是什么：视频 / 要展开的列表 / 要扫描的普通网页 / 做不了（bad 写原因）
function classify(raw) {
  if (/^BV[0-9A-Za-z]{10}$/.test(raw)) return bili(raw, 0);
  let u;
  try { u = new URL(raw); } catch (e) { return { bad: '不是完整的网址' }; }
  const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, ''), q = u.searchParams;
  if (h === 'youtu.be') { const id = u.pathname.slice(1).split('/')[0]; return /^[\w-]{11}$/.test(id) ? yt(id) : { bad: '认不出是哪个 YouTube 视频' }; }
  if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
    if (u.pathname === '/playlist' && q.get('list')) return { key: 'ytl_' + q.get('list').replace(/[^\w-]/g, ''), url: 'https://www.youtube.com/playlist?list=' + encodeURIComponent(q.get('list')), site: 'youtube', expand: true, title: 'YouTube 播放列表' };
    const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})(?:[/?]|$)/);
    const id = u.pathname === '/watch' ? q.get('v') : m && m[1];
    return id && /^[\w-]{11}$/.test(id) ? yt(id) : { bad: '认不出是哪个 YouTube 视频（频道页、搜索页不行；贴视频页或播放列表页的网址）' };
  }
  if (h === 'vimeo.com' || h === 'player.vimeo.com') { const m = u.pathname.match(/\/(\d{6,})(?:\/|$)/); return m ? vm(m[1]) : { bad: '认不出是哪个 Vimeo 视频' }; }
  if (h === 'bilibili.com') {
    const m = u.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/);
    if (m) return bili(m[1], parseInt(q.get('p') || '0', 10) || 0);
    return { bad: /\/bangumi\//.test(u.pathname) ? '番剧 / 电影页还不能批量：打开那一页，用右下角的大纲面板' : '认不出 BV 号（贴 bilibili.com/video/BV… 这样的视频页网址）' };
  }
  if (h === 'b23.tv') return { redirect: true };
  if (/(^|\.)polyv\.cn$/.test(h)) return { bad: '保利威回放不能批量（要登录、要手动点播放）：打开回放页，用右下角的大纲面板' };
  return { page: true, url: u.href };
}

// 普通网页：下载下来找里面嵌的 YouTube / Vimeo 视频（iframe、data-* 属性、页面脚本里的列表都在源码里）
// 和插件弹窗的「按页批量」同一个找法；靠脚本后加载视频的网页这里找不到，那种页面用插件弹窗
const EMBED = /(?:player\.vimeo\.com\/video\/|vimeo\.com\/(?:video\/)?)(\d{6,})|(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=)|youtu\.be\/)([\w-]{11})/g;
function scanHtml(html) {
  const out = [], seen = new Set();
  let m;
  EMBED.lastIndex = 0;
  while ((m = EMBED.exec(html))) {
    const c = m[1] ? vm(m[1]) : yt(m[2]);
    if (seen.has(c.key)) continue;
    seen.add(c.key);
    const before = html.slice(Math.max(0, m.index - 400), m.index);
    const t = before.match(/"title"\s*:\s*"((?:[^"\\]|\\.){1,200})"[^{}]*$/);
    let title = '';
    if (t) { try { title = JSON.parse('"' + t[1] + '"'); } catch (e) {} }
    out.push({ ...c, title });
  }
  const tt = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return { items: out, title: decode(tt ? tt[1] : '').replace(/\s+/g, ' ').trim() };
}
async function fetchText(fetchFn, url, ms = 20000) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetchFn(url, { signal: ctrl.signal, redirect: 'follow', headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { url: r.url || url, text: (await r.text()).slice(0, 8e6) };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? '20 秒没打开' : String(e.message || e));
  } finally { clearTimeout(timer); }
}

// text：用户贴的内容；group：课程名（可空）。返回 { items, notes: [{ line, detail }] }
//   填了课程名：单个视频和网页里找到的视频都归进这门课，按贴的顺序编号
//   没填：单个视频各自独立；一个网页里的视频归成一门课，用网页标题当课程名
//   播放列表、多 P 的 B 站视频总是各自成一门课（名字在插件展开时定）
async function parse(text, group, fetchFn) {
  const items = [], notes = [], seen = new Set();
  let n = 0;
  const add = it => { if (seen.has(it.key)) return false; seen.add(it.key); items.push(it); return true; };
  for (const raw of tokens(text).slice(0, 500)) {
    let c = classify(raw);
    if (c.redirect) { // 短链接：跟过去看落在哪
      try { c = classify((await fetchText(fetchFn, raw)).url); if (c.redirect || c.page) c = { bad: '短链接没有跳到视频页' }; }
      catch (e) { c = { bad: '短链接打不开：' + e.message }; }
    }
    if (c.bad) { notes.push({ line: raw, detail: c.bad }); continue; }
    if (c.page) {
      let r;
      try { r = scanHtml((await fetchText(fetchFn, c.url)).text); } catch (e) { notes.push({ line: raw, detail: '网页打不开：' + e.message }); continue; }
      if (!r.items.length) { notes.push({ line: raw, detail: '这个网页的源码里没找到 YouTube / Vimeo 视频（视频是脚本后加载的话，在浏览器里打开这一页，点 FrameScribe 插件图标批量）' }); continue; }
      const g = group || r.title.slice(0, 100) || '网页视频';
      let k = 0, got = 0;
      for (const v of r.items) if (add({ ...v, group: g, gidx: group ? ++n : ++k })) got++;
      notes.push({ line: raw, detail: `网页里找到 ${r.items.length} 个视频${got < r.items.length ? `，${r.items.length - got} 个重复的没加` : ''}，课程名「${g}」`, ok: true });
      continue;
    }
    if (c.expand && c.site === 'youtube') add({ ...c, group: '', gidx: 0 });
    else add({ ...c, title: c.title || '', group: group || '', gidx: group ? ++n : 0 });
  }
  return { items, notes };
}

module.exports = { tokens, classify, scanHtml, parse };
