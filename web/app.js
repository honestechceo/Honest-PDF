// PDF editor. Pages are drawn by pdf.js; the saved file is written by pdf-lib.
// Objects live in "display points": page as seen upright, origin top left, y down, 72 per inch.
// Safari can't loop over a ReadableStream yet, and pdf.js reads page text that way
if (typeof ReadableStream !== 'undefined' && !ReadableStream.prototype[Symbol.asyncIterator]) ReadableStream.prototype[Symbol.asyncIterator] = async function* () { const r = this.getReader(); try { for (;;) { const { done, value } = await r.read(); if (done) return; yield value; } } finally { r.releaseLock(); } };
import * as pdfjs from './lib/pdf.js';
const L = window.PDFLib, $ = i => document.getElementById(i);
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.js', import.meta.url).href;
const WASM = new URL('./lib/', import.meta.url).href;

const uid = () => Math.random().toString(36).slice(2, 9);
const clone = o => JSON.parse(JSON.stringify(o));
const mod = (a, n) => ((a % n) + n) % n;
function h(tag, at = {}, ...kids) {
  const e = document.createElement(tag);
  for (const k in at) k.startsWith('on') ? e.addEventListener(k.slice(2), at[k]) : k === 'html' ? e.innerHTML = at[k] : at[k] === false || at[k] == null || e.setAttribute(k, at[k] === true ? '' : at[k]);
  e.append(...kids.filter(x => x != null)); return e;
}
const icon = d => { const t = h('template', { html: `<svg class="i" viewBox="0 0 24 24">${d}</svg>` }); return t.content.firstChild; };

/* ---------- state ---------- */
const M = {};                 // sources: id -> {bytes,name,doc,pages,sizes,locked,form,fields}
let assets = {};              // id -> data URL
let S = { pages: [], vals: {} }, main = '', fileName = 'PDF editor', isSample = false, docId = null, dirty = false;
let hist = [], hi = 0, sel = null, field = null, tool = 'move', z = 1;
const pref = { text: { size: 14, font: 'sans', color: '#101418' }, ink: { color: '#1d3fbb', sw: 2 }, shape: { color: '#c8102e', sw: 2 }, mark: { color: '#ffd400' }, cover: { color: '#ffffff' }, tick: { color: '#101418' } };

const size = p => { const s = M[p.src].sizes[p.i]; return p.rot % 180 ? [s[1], s[0]] : s; };
const view = async p => { const pg = await M[p.src].doc.getPage(p.i + 1); return [pg, mod(pg.rotate + p.rot, 360)]; };
const find = id => { for (const p of S.pages) for (const o of p.objs) if (o.id === id) return [p, o]; return []; };

function commit() {
  hist.length = hi + 1; hist.push(JSON.stringify(S)); if (hist.length > 80) hist.shift(); hi = hist.length - 1;
  isSample = false; dirty = true; buttons(); keep();
}
function reset() { hist = [JSON.stringify(S)]; hi = 0; buttons(); }
function buttons() { $('undo').disabled = hi < 1; $('redo').disabled = hi >= hist.length - 1; $('name').textContent = fileName; }
function go(d) {
  if (!hist[hi + d]) return;
  hi += d; S = JSON.parse(hist[hi]); dirty = true; sel = field = null; layout(); inspector(); buttons(); keep(); if ($('pgD').open) grid();
}

let tt; function toast(m, ms = 3500) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(tt); tt = setTimeout(() => t.hidden = true, ms); }

/* ---------- dialogs ---------- */
function ask(title, text, acts, body) {
  return new Promise(res => {
    const d = $('dlg'); let out = null;
    d.replaceChildren(h('h2', {}, title), ...(text ? [h('p', {}, text)] : []), ...(body ? [body] : []),
      h('div', { class: 'acts' }, ...acts.map(([l, v, c]) => h('button', { class: c || 'line', onclick: () => { out = v; d.close(); } }, l))));
    d.onclose = () => res(out); d.showModal();
  });
}

/* ---------- loading ---------- */
async function addSource(bytes, name, id = uid()) {
  const task = pdfjs.getDocument({ data: bytes.slice(), wasmUrl: WASM });
  task.onPassword = async (cb, why) => {
    const inp = h('input', { type: 'password', id: 'pw', 'aria-label': 'Password', autocomplete: 'off' });
    const ok = await ask('This PDF needs a password', why === 2 ? 'That password didn’t work. Try again.' : 'Enter it to open the file. It isn’t stored.', [['Cancel', 0], ['Open', 1, 'go']], inp);
    ok ? cb(inp.value) : task.destroy();
  };
  const doc = await task.promise, perms = await doc.getPermissions();
  if (perms && !perms.includes(pdfjs.PermissionFlag.MODIFY_CONTENTS)) { task.destroy(); throw Object.assign(new Error(), { say: 'The owner of this PDF has locked it against changes.' }); }
  const m = { bytes, name, doc, sizes: [], fields: {}, form: false, locked: !!perms };
  for (let i = 1; i <= doc.numPages; i++) { const v = (await doc.getPage(i)).getViewport({ scale: 1 }); m.sizes.push([v.width, v.height]); }
  try { m.form = !!(await doc.getFieldObjects()); } catch { }
  try { await L.PDFDocument.load(bytes, { updateMetadata: false }); } catch { m.locked = true; }
  M[id] = m; store('src-' + id, { bytes, name });
  return id;
}
const pagesOf = id => M[id].sizes.map((_, i) => ({ id: uid(), src: id, i, rot: 0, objs: [] }));

async function shrink(file, max = 2200) {           // any picture -> {url,w,h}
  const url = URL.createObjectURL(file), im = new Image(); im.src = url;
  try { await im.decode(); } catch { URL.revokeObjectURL(url); throw Object.assign(new Error(), { say: 'That picture couldn’t be read. Try a JPEG or PNG.' }); }
  const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
  c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  const png = file.type === 'image/png';
  return { url: c.toDataURL(png ? 'image/png' : 'image/jpeg', .9), w: c.width, h: c.height };
}
const embed = (d, url) => url.startsWith('data:image/png') ? d.embedPng(url) : d.embedJpg(url);
async function toPdf(file) {
  if (!file.type.startsWith('image/')) return new Uint8Array(await file.arrayBuffer());
  const im = await shrink(file), d = await L.PDFDocument.create(), land = im.w > im.h, W = land ? 792 : 612, H = land ? 612 : 792;
  const k = Math.min(W / im.w, H / im.h), pg = d.addPage([im.w * k, im.h * k]);
  pg.drawImage(await embed(d, im.url), { x: 0, y: 0, width: im.w * k, height: im.h * k });
  return d.save();
}
async function openFiles(files, how, opts) {
  files = [...files].filter(f => /pdf$|^image\//.test(f.type) || /\.pdf$/i.test(f.name)); if (!files.length) return toast('Choose a PDF, JPEG or PNG.');
  how ||= 'new'; if ($('homeD').open) $('homeD').close();
  const was = docId && dirty ? fileName : '';
  toast('Opening…', 60000); const got = [];
  try { for (const f of files) { const id = await addSource(await toPdf(f), f.name); got.push(id); } }
  catch (e) { console.warn(e); toast(e.say || (e.name === 'InvalidPDFException' ? 'That file isn’t a readable PDF.' : 'That file couldn’t be opened.'), 6000); if (!got.length) return; }
  if (how === 'new') {
    await leave(); Object.keys(M).filter(k => !got.includes(k)).forEach(unload);
    docId = uid(); dirty = false; await meta(docId, { opened: Date.now(), saved: 0 });
    assets = {}; main = got[0]; fileName = files[0].name.replace(/\.\w+$/, '') + '.pdf'; S = { pages: got.flatMap(pagesOf), vals: {} }; if (opts?.scan) S.scan = true; isSample = false; sel = field = null; reset(); fit(); $('view').scrollTop = 0; keep();
  } else { S.pages.push(...got.flatMap(pagesOf)); commit(); layout(); if ($('pgD').open) grid(); }
  setTool('move');
  if (how === 'new') { flush(); thumb(); }
  toast(got.some(g => M[g].locked) ? 'Opened. This file is protected, so its pages will save as pictures.' : was && how === 'new' ? 'Opened. Your changes to ' + was + ' are in Files, under In progress.' : 'Opened', was ? 5000 : 3500);
}

async function sample() {
  const d = await L.PDFDocument.create(), p = d.addPage([612, 792]), f = await d.embedFont('Helvetica'), b = await d.embedFont('Helvetica-Bold'), c = L.rgb(.06, .08, .1), form = d.getForm();
  const T = (s, x, y, n = 11, ft = f) => p.drawText(s, { x, y, size: n, font: ft, color: c });
  p.drawRectangle({ x: 0, y: 700, width: 612, height: 92, color: L.rgb(1, .847, .29) });
  T('Work order', 48, 738, 32, b); T('Sample document. Try the tools on it.', 48, 716, 12);
  const F = (n, l, x, y, w) => { T(l, x, y + 26, 10); const t = form.createTextField(n); t.addToPage(p, { x, y, width: w, height: 20, borderWidth: .7, borderColor: L.rgb(.6, .62, .65), font: f }); t.setFontSize(11); };
  F('customer', 'Customer', 48, 630, 250); F('date', 'Date', 314, 630, 120); F('phone', 'Phone', 450, 630, 114);
  F('item', 'Vehicle or item', 48, 576, 516);
  T('Work to be done', 48, 534, 15, b);
  [['Replace front brake pads', '$180.00'], ['Oil and filter change', '$65.00'], ['Battery and charging test', '$40.00']].forEach(([a, m], i) => {
    const y = 506 - i * 28; T(a, 48, y, 12); p.drawText(m, { x: 564 - f.widthOfTextAtSize(m, 12), y, size: 12, font: f, color: c });
    p.drawLine({ start: { x: 48, y: y - 10 }, end: { x: 564, y: y - 10 }, thickness: .6, color: L.rgb(.8, .81, .83) });
  });
  T('Total', 48, 416, 14, b); p.drawText('$285.00', { x: 564 - b.widthOfTextAtSize('$285.00', 14), y: 416, size: 14, font: b, color: c });
  [['call', 'Call me before doing any extra work'], ['parts', 'Keep the old parts for me']].forEach(([n, l], i) => { const k = form.createCheckBox(n); k.addToPage(p, { x: 48, y: 366 - i * 28, width: 16, height: 16, borderWidth: 1 }); T(l, 74, 370 - i * 28, 12); });
  p.drawLine({ start: { x: 48, y: 250 }, end: { x: 330, y: 250 }, thickness: 1, color: c }); T('Customer signature', 48, 234, 10);
  const id = await addSource(await d.save(), 'Sample.pdf');
  main = id; fileName = 'Sample work order.pdf'; S = { pages: pagesOf(id), vals: {} }; isSample = true; reset();
}

/* ---------- page list ---------- */
const V = $('view'), io = new IntersectionObserver(es => es.forEach(e => { e.target._on = e.isIntersecting; e.isIntersecting ? paint(e.target) : wipe(e.target); }), { root: V, rootMargin: '60% 0px' });
const pel = {}; // page id -> element
function layout() {
  const keepIds = new Set(S.pages.map(p => p.id));
  for (const id in pel) if (!keepIds.has(id)) { io.unobserve(pel[id]); pel[id].remove(); delete pel[id]; }
  S.pages.forEach((p, n) => {
    let e = pel[p.id];
    if (!e) { e = pel[p.id] = h('div', { class: 'pg' }, h('canvas'), h('div', { class: 'ov' })); e.dataset.id = p.id; wire(e); }
    if ($('pages').children[n] !== e) $('pages').insertBefore(e, $('pages').children[n] || null);
    if (e._rot !== p.rot) { e._rot = p.rot; e._k = 0; }
    e.setAttribute('aria-label', 'Page ' + (n + 1)); place(e, p); objs(p); io.observe(e); if (e._on) paint(e);
  });
}
function place(e, p) { const [w, hh] = size(p); e.style.width = w * z + 'px'; e.style.height = hh * z + 'px'; const o = e.lastChild; o.style.cssText = `width:${w}px;height:${hh}px;transform:scale(${z});--z:${z}`; }
function wipe(e) { const c = e.firstChild; e._job?.cancel(); e._job = null; c.width = c.height = 0; e._k = 0; }
async function paint(e) {
  const p = S.pages.find(q => q.id === e.dataset.id); if (!p) return;
  const [w, hh] = size(p), k = Math.min(z * Math.max(2, devicePixelRatio || 1), Math.sqrt(9e6 / (w * hh)));
  if (e._k === k) return; e._k = k; e._job?.cancel();
  const [pg, rotation] = await view(p); if (e._k !== k) return;
  const vp = pg.getViewport({ scale: k, rotation }), c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const job = e._job = pg.render({ canvas: c, viewport: vp, annotationMode: 2 });
  try { await job.promise; } catch { if (e._k === k) e._k = 0; return; }
  if (!e._on || e._k !== k) return; e.firstChild.replaceWith(c);
  if (!e._fl) { e._fl = 1; await fieldsOf(p); }
  objs(p);
}
function fit() { const w = Math.max(...S.pages.map(p => size(p)[0])); z = Math.min(1.5, Math.max(.2, (V.clientWidth - 24) / w)); layout(); }
let zt; function zoom(nz, x = V.clientWidth / 2, y = V.clientHeight / 2, live) {
  nz = Math.min(6, Math.max(.2, nz)); const r = V.getBoundingClientRect(); let best, f;
  for (const p of S.pages) { const b = pel[p.id].getBoundingClientRect(); if (!best || b.top <= r.top + y) { best = pel[p.id]; f = [(r.left + x - b.left) / b.width, (r.top + y - b.top) / b.height]; } }
  z = nz; S.pages.forEach(p => place(pel[p.id], p));
  const b = best.getBoundingClientRect(); V.scrollLeft += b.left + f[0] * b.width - r.left - x; V.scrollTop += b.top + f[1] * b.height - r.top - y;
  clearTimeout(zt); zt = setTimeout(() => S.pages.forEach(p => pel[p.id]?._on && paint(pel[p.id])), live ? 250 : 60);
}

/* ---------- objects ---------- */
const CSS = { sans: 'Helvetica,Arial,sans-serif', serif: '"Times New Roman",Times,serif', mono: '"Courier New",Courier,monospace' };
const PDFF = { sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'], serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'], mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] };
const mc = document.createElement('canvas').getContext('2d');
const fontOf = (o, s) => `${o.i ? 'italic ' : ''}${o.b ? 'bold ' : ''}${s}px ${CSS[o.font]}`;
function metrics(o) { mc.font = fontOf(o, 100); const m = mc.measureText('Hg'), A = m.fontBoundingBoxAscent / 100, D = m.fontBoundingBoxDescent / 100; return { base: (1.2 - A - D) / 2 + A, w: s => mc.measureText(s).width / 100 }; }
const rot = (x, y, a) => { const r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return [x * c - y * s, x * s + y * c]; };
function resize(o, w, hh) { const [dx, dy] = rot((w - o.w) / 2, (hh - o.h) / 2, o.a); o.cx += dx; o.cy += dy; o.w = w; o.h = hh; }   // keeps top left still
function measure(o) { const m = metrics(o), ls = o.text.split('\n'); resize(o, Math.max(6, ...ls.map(l => m.w(l) * o.size)), ls.length * 1.2 * o.size); }

function strokes(o) {
  const P = q => [q[0] * o.w, q[1] * o.h];
  if (o.k === 'check') return [[[.06, .55], [.36, .9], [.94, .1]].map(P)];
  if (o.k === 'x') return [[[.1, .1], [.9, .9]].map(P), [[.9, .1], [.1, .9]].map(P)];
  const s = o.pts.map(l => l.map(P));
  if (o.k === 'arrow') { const [a, b] = s[0], t = Math.atan2(b[1] - a[1], b[0] - a[0]), n = 6 + o.sw * 3; s.push([-1, 0, 1].map(d => d ? [b[0] - n * Math.cos(t + d * .5), b[1] - n * Math.sin(t + d * .5)] : b)); }
  return s;
}
const r2 = n => +n.toFixed(2);
function pathD(o) {
  return strokes(o).map(l => {
    if (l.length < 2) l = [l[0], [l[0][0] + .05, l[0][1]]];
    let d = `M${r2(l[0][0])} ${r2(l[0][1])}`;
    if (o.k !== 'ink' || l.length < 3) return d + l.slice(1).map(q => `L${r2(q[0])} ${r2(q[1])}`).join('');
    for (let i = 1; i < l.length - 1; i++) d += `Q${r2(l[i][0])} ${r2(l[i][1])} ${r2((l[i][0] + l[i + 1][0]) / 2)} ${r2((l[i][1] + l[i + 1][1]) / 2)}`;
    return d + `L${r2(l.at(-1)[0])} ${r2(l.at(-1)[1])}`;
  }).join('');
}
function pose(e, o) { Object.assign(e.style, { left: o.cx - o.w / 2 + 'px', top: o.cy - o.h / 2 + 'px', width: o.w + 'px', height: o.h + 'px', transform: o.a ? `rotate(${o.a}deg)` : '' }); }
function draw(o) {
  const e = h('div', { class: 'ob' + (o.t === 'text' ? ' tx' : '') }); e.dataset.o = o.id; pose(e, o);
  if (o.t === 'text') { e.textContent = o.text; Object.assign(e.style, { font: fontOf(o, o.size), lineHeight: 1.2, color: o.color }); }
  else if (o.t === 'img') e.append(h('img', { src: assets[o.asset], alt: '' }));
  else if (o.t === 'box') { const s = e.style; if (o.fill) { s.background = o.fill; s.opacity = o.op || 1; } else { s.border = `${o.sw}px solid ${o.color}`; if (o.ell) s.borderRadius = '50%'; } }
  else { const v = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), q = document.createElementNS(v.namespaceURI, 'path'); for (const [a, b] of Object.entries({ d: pathD(o), fill: 'none', stroke: o.color, 'stroke-width': o.sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) q.setAttribute(a, b); v.append(q); e.append(v); }
  return e;
}
const modeOf = () => ['move', 'edit'].includes(tool) ? 'mv' : ['draw', 'mark', 'cover', 'box', 'oval', 'line', 'arrow'].includes(tool) ? 'drag' : 'tap';
function objs(p) {
  const e = pel[p.id]; if (!e) return; const ov = e.lastChild, kids = []; ov.className = 'ov ' + modeOf();
  for (const f of M[p.src].fields[p.i + '/' + p.rot] || []) kids.push(drawField(p, f));
  for (const o of p.objs) { const d = draw(o); if (o.id === sel) { d.classList.add('sel'); d.append(h('div', { class: 'hd' })); } kids.push(d); }
  if (tool === 'edit') for (const [n, l] of (e._ln || []).entries()) { const d = h('div', { class: 'ln', title: l.text }); d.dataset.l = n; pose(d, l.box); kids.push(d); }
  ov.replaceChildren(...kids);
  if (tool === 'edit' && e._on && e._lr !== p.rot) { e._lr = p.rot; lines(p).then(l => { e._ln = l; if (tool === 'edit') objs(p); if (Object.values(pel).every(x => !x._on || (x._ln && !x._ln.length))) toast('No editable text on this page. It may be a scan; use Cover, then Add text.', 6000); }); }
}

/* ---------- form fields ---------- */
async function fieldsOf(p) {
  const m = M[p.src], key = p.i + '/' + p.rot; if (!m.form || m.fields[key]) return;
  const [pg, rotation] = await view(p), vp = pg.getViewport({ scale: 1, rotation });
  m.fields[key] = (await pg.getAnnotations({ intent: 'display' })).filter(a => a.subtype === 'Widget' && a.fieldName && !a.hidden && (a.fieldType === 'Tx' || a.fieldType === 'Ch' || a.checkBox || a.radioButton)).map(a => {
    const ap = (u, v) => [vp.transform[0] * u + vp.transform[2] * v + vp.transform[4], vp.transform[1] * u + vp.transform[3] * v + vp.transform[5]], r = [...ap(a.rect[0], a.rect[1]), ...ap(a.rect[2], a.rect[3])], x = Math.min(r[0], r[2]), y = Math.min(r[1], r[3]);
    return { name: a.fieldName, label: a.alternativeText || a.fieldName, x, y, w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]), ro: a.readOnly, multi: a.multiLine, max: a.maxLen, fs: a.defaultAppearanceData?.fontSize, type: a.checkBox ? 'check' : a.radioButton ? 'radio' : a.fieldType === 'Ch' ? 'pick' : 'text', on: a.checkBox ? a.exportValue : a.buttonValue, opts: a.options, def: Array.isArray(a.fieldValue) ? a.fieldValue[0] || '' : a.fieldValue ?? '' };
  });
}
const val = (p, f) => S.vals[p.src]?.[f.name]?.v ?? f.def;
const setVal = (p, f, v) => { (S.vals[p.src] ??= {})[f.name] = { v, type: f.type }; };
function drawField(p, f) {
  const v = val(p, f), bt = f.type === 'check' || f.type === 'radio', on = bt && v === f.on;
  const e = h('div', { class: 'fd' + (f.multi ? ' m' : '') + (bt ? ' c' : '') + (field && field.f.name === f.name && field.p.src === p.src ? ' sel' : ''), role: bt ? f.type === 'check' ? 'checkbox' : 'radio' : 'button', 'aria-label': f.label, 'aria-checked': bt ? String(on) : null });
  e._f = f; Object.assign(e.style, { left: f.x + 'px', top: f.y + 'px', width: f.w + 'px', height: f.h + 'px', fontSize: (f.fs || (f.multi ? 11 : Math.min(12, f.h * .7))) + 'px' });
  if (bt) { e.textContent = on ? f.type === 'check' ? '✓' : '●' : ''; e.style.fontSize = f.h * .85 + 'px'; e.style.lineHeight = 1; } else e.textContent = f.type === 'pick' ? f.opts?.find(o => o.exportValue === v)?.displayValue ?? v : v;
  return e;
}

/* ---------- existing text ---------- */
async function lines(p) {
  const [pg, rotation] = await view(p), vp = pg.getViewport({ scale: 1, rotation }), tc = await pg.getTextContent(), it = [];
  for (const t of tc.items) {
    if (!t.str?.trim()) continue; const m = pdfjs.Util.transform(vp.transform, t.transform), s = Math.hypot(m[2], m[3]), a = Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI), [al, q] = rot(m[4], m[5], -a);
    let name = ''; try { name = pg.commonObjs.get(t.fontName).name || ''; } catch { } const fam = tc.styles[t.fontName]?.fontFamily || '';
    it.push({ text: t.str, s, a, al, q, end: al + t.width, b: /bold|black|heavy|semibold/i.test(name), i: /italic|oblique/i.test(name), font: /mono|courier|consol/i.test(name + fam) ? 'mono' : /times|georgia|garamond|roman|minion|cambria/i.test(name) || (/serif/.test(fam) && !/sans/.test(fam)) ? 'serif' : 'sans' });
  }
  it.sort((a, b) => a.a - b.a || (Math.abs(a.q - b.q) > .25 * a.s ? a.q - b.q : a.al - b.al)); const out = [];
  for (const t of it) {
    const l = out.at(-1), g = l && t.al - l.end;
    if (l && l.a === t.a && Math.abs(l.q - t.q) < .25 * t.s && Math.abs(l.s - t.s) < .2 * t.s && g > -.5 * t.s && g < t.s) { l.text += (g > .12 * t.s && !/\s$/.test(l.text) && !/^\s/.test(t.text) ? ' ' : '') + t.text; l.end = Math.max(l.end, t.end); }
    else out.push({ ...t });
  }
  for (const l of out) { l.text = l.text.replace(/[ﬀ-ﬆ]/g, c => c.normalize('NFKC')); const w = l.end - l.al, [cx, cy] = rot(l.al + w / 2, l.q - .28 * l.s, l.a); l.box = { cx, cy, w: w + .25 * l.s, h: l.s * 1.06, a: l.a }; }
  return out;
}
function editLine(p, e, l) {
  const c = e.firstChild, k = c.width / size(p)[0], sw = mod(l.a, 180) > 45 && mod(l.a, 180) < 135, bw = (sw ? l.box.h : l.box.w) * k, bh = (sw ? l.box.w : l.box.h) * k; let bg = '#ffffff', ink = '#101418';
  try {
    const d = c.getContext('2d').getImageData(Math.max(0, l.box.cx * k - bw / 2), Math.max(0, l.box.cy * k - bh / 2), Math.max(1, bw), Math.max(1, bh)).data, n = {}; let best = 0, B;
    for (let i = 0; i < d.length; i += 4) { const q = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]; n[q] = (n[q] || 0) + 1; }
    const top = Object.entries(n).sort((a, b) => b[1] - a[1]), hx = q => '#' + (+q).toString(16).padStart(6, '0'), rgb = q => [q >> 16, q >> 8 & 255, q & 255]; B = rgb(+top[0][0]); bg = hx(top[0][0]);
    for (const [q, cnt] of top) { const r = rgb(+q), f = r.reduce((s, v, i) => s + Math.abs(v - B[i]), 0) * (1 + Math.log(cnt) / 12); if (f > best) { best = f; ink = hx(q); } }
  } catch { }
  const o = { id: uid(), t: 'text', text: l.text, size: r2(l.s), font: l.font, b: l.b, i: l.i, color: ink, a: l.a, w: 0, h: 0 }, mt = metrics(o);
  [o.cx, o.cy] = rot(l.al, l.q - mt.base * l.s, l.a); measure(o);
  p.objs.push({ id: uid(), t: 'box', role: 'cover', fill: bg, ...l.box }, o); e._ln = e._ln.filter(x => x !== l);
  commit(); setTool('move'); select(o.id, true);
}

/* ---------- pointer work ---------- */
let act = null;
const lp = h('div', { id: 'loupe', hidden: true, 'aria-hidden': 'true' }); document.body.append(lp); let lw = null;
function loupe(ev, e, o) {
  if (ev.pointerType === 'mouse') return;
  if (lp.hidden) {                         // a still copy of the page, plus the overlay
    const c = e.firstChild, cc = document.createElement('canvas'); cc.width = c.width; cc.height = c.height; try { cc.getContext('2d').drawImage(c, 0, 0); } catch { }
    cc.style.cssText = `position:absolute;left:0;top:0;width:${e.offsetWidth}px;height:${e.offsetHeight}px`;
    lw = h('div', { style: `position:absolute;left:0;top:0;width:${e.offsetWidth}px;height:${e.offsetHeight}px;transform-origin:0 0;background:#fff` }, cc, e.lastChild.cloneNode(true));
    lw.querySelectorAll('.hd').forEach(x => x.remove()); lp.replaceChildren(lw); lp.hidden = false;
  }
  const R = 70, K = 2.5, r = e.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
  lw.style.transform = `translate(${R - x * K}px,${R - y * K}px) scale(${K})`;
  lp.style.left = Math.min(innerWidth - 2 * R - 4, Math.max(4, ev.clientX - R)) + 'px'; lp.style.top = (ev.clientY - 2 * R - 70 < 4 ? ev.clientY + 60 : ev.clientY - 2 * R - 70) + 'px';
  const d = lw.querySelector(`[data-o="${o.id}"]`); if (d) { const n = draw(o); n.classList.add('sel'); d.replaceWith(n); }
}
const unloupe = () => { lp.hidden = true; lp.replaceChildren(); lw = null; };
function at(e, ev) { const r = e.getBoundingClientRect(); return [(ev.clientX - r.left) / z, (ev.clientY - r.top) / z]; }
function wire(e) {
  const page = () => S.pages.find(p => p.id === e.dataset.id), ov = e.lastChild;
  ov.addEventListener('pointerdown', ev => {
    if (ev.button || !ev.isPrimary) return; const p = page(), [x, y] = at(e, ev);
    if (modeOf() === 'drag') { ev.preventDefault(); act = { kind: tool, p, e, pts: [[x, y]], el: null }; ov.setPointerCapture(ev.pointerId); return; }
    const d = ev.target.closest('.ob.sel'); if (!d || tool !== 'move') return; ev.preventDefault();
    const o = find(sel)[1]; act = { kind: ev.target.closest('.hd') ? 'size' : 'shift', p, e, o, o0: clone(o), x, y, d }; ov.setPointerCapture(ev.pointerId);
  });
  ov.addEventListener('pointermove', ev => {
    if (!act || act.e !== e) return; const [x, y] = at(e, ev), o = act.o;
    if (act.kind === 'shift') { if (!act.on && Math.hypot(x - act.x, y - act.y) * z < 4) return; act.on = 1; const [W, H] = size(act.p); o.cx = Math.min(W, Math.max(0, act.o0.cx + x - act.x)); o.cy = Math.min(H, Math.max(0, act.o0.cy + y - act.y)); pose(act.d, o); loupe(ev, e, o); }
    else if (act.kind === 'size') {
      act.on = 1; const [dx, dy] = rot(x - act.x, y - act.y, -o.a), b = act.o0; Object.assign(o, clone(b));
      if (o.t === 'box' || o.k === 'line' || o.k === 'arrow') resize(o, Math.max(4, b.w + dx), Math.max(o.t === 'box' ? 4 : 0, b.h + dy));
      else { const k = Math.max(.1, (b.w + dx) / b.w, o.t === 'text' ? 0 : (b.h + dy) / b.h); if (o.t === 'text') { o.size = Math.min(200, Math.max(4, Math.round(b.size * k * 2) / 2)); measure(o); } else { resize(o, b.w * k, b.h * k); if (o.sw) o.sw = r2(b.sw * k); } }
      const n = draw(o); n.classList.add('sel'); n.append(h('div', { class: 'hd' })); act.d.replaceWith(n); act.d = n; loupe(ev, e, o);
    } else {
      const ce = ev.getCoalescedEvents?.() || []; if (tool === 'draw') act.pts.push(...(ce.length ? ce : [ev]).map(c => at(e, c))); else act.pts[1] = [x, y];
      const n = make(act); if (n) { const d = draw(n); act.el ? act.el.replaceWith(d) : ov.append(d); act.el = d; }
    }
  });
  const end = ev => {
    if (!act || act.e !== e) return; const A = act; act = null; unloupe();
    if (A.o) { if (ev.type === 'pointercancel') { Object.assign(A.o, A.o0); return objs(A.p); } if (A.on) { A.p.objs.length && commit(); objs(A.p); inspector(); skip = Date.now(); } return; }
    A.el?.remove(); if (ev.type === 'pointercancel') return;
    if (A.kind === 'draw') A.pts = smooth(A.pts, 1.2 / z);
    const o = make(A); if (!o || (A.kind !== 'draw' && Math.max(o.w, o.h) * z < 8)) return;
    A.p.objs.push(o); commit(); if (['box', 'oval', 'line', 'arrow'].includes(A.kind)) { setTool('move'); select(o.id); } else objs(A.p); skip = Date.now();
  };
  ov.addEventListener('pointerup', end); ov.addEventListener('pointercancel', end);
  ov.addEventListener('click', ev => {
    if (Date.now() - skip < 80) return; const p = page(), [x, y] = at(e, ev);
    if (modeOf() === 'tap') return drop(p, x, y); if (modeOf() === 'drag') return;
    const l = ev.target.closest('.ln'); if (l) return editLine(p, e, e._ln[l.dataset.l]);
    const f = ev.target.closest('.fd'); if (f) return tapField(p, f._f);
    const o = ev.target.closest('.ob'); if (o && o.dataset.o === sel && find(sel)[1]?.t === 'text') return $('tx')?.focus();
    select(o?.dataset.o || null);
  });
}
let skip = 0;
function smooth(l, gap = 1.6) {
  if (l.length < 3) return l;
  let a = [l[0]]; for (const q of l) { const b = a.at(-1); if (Math.hypot(q[0] - b[0], q[1] - b[1]) >= gap) a.push(q); }
  if (a.at(-1) !== l.at(-1)) a.push(l.at(-1)); if (a.length < 3) return a;
  a = a.map((q, i) => i === 0 || i === a.length - 1 ? q : [(a[i - 1][0] + 2 * q[0] + a[i + 1][0]) / 4, (a[i - 1][1] + 2 * q[1] + a[i + 1][1]) / 4]);
  for (let k = 0; k < 2; k++) { const o = [a[0]]; for (let i = 0; i < a.length - 1; i++) { const [p0, p1] = [a[i], a[i + 1]]; o.push([.75 * p0[0] + .25 * p1[0], .75 * p0[1] + .25 * p1[1]], [.25 * p0[0] + .75 * p1[0], .25 * p0[1] + .75 * p1[1]]); } o.push(a.at(-1)); a = o; }
  return a;
}
function make(A) {
  const id = A.id ??= uid(), q = A.pts; if (A.kind !== 'draw' && !q[1]) return null;
  const xs = q.map(a => a[0]), ys = q.map(a => a[1]), x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, hh = Math.max(...ys) - y, b = { id, cx: x + w / 2, cy: y + hh / 2, w, h: hh, a: 0 };
  if (A.kind === 'mark') return { ...b, t: 'box', fill: pref.mark.color, op: .4 };
  if (A.kind === 'cover') return { ...b, t: 'box', role: 'cover', fill: pref.cover.color };
  if (A.kind === 'box' || A.kind === 'oval') return { ...b, t: 'box', ell: A.kind === 'oval', ...pref.shape };
  return { ...b, t: 'path', k: A.kind === 'draw' ? 'ink' : A.kind, pts: [q.map(a => [(a[0] - x) / (w || 1), (a[1] - y) / (hh || 1)])], ...(A.kind === 'draw' ? pref.ink : pref.shape) };
}
let pending = null;   // signature or picture waiting for a tap
function drop(p, x, y) {
  let o = { id: uid(), cx: x, cy: y, a: 0 };
  if (tool === 'text' || tool === 'date') { const d = new Date(); Object.assign(o, { t: 'text', text: tool === 'date' ? d.toLocaleDateString() : '', ...pref.text, w: 0, h: 0 }); o.cy -= o.size * .6; measure(o); }
  else if (tool === 'check' || tool === 'x') Object.assign(o, { t: 'path', k: tool, w: 13, h: 13, sw: 2, ...pref.tick });
  else if (pending) { const k = Math.min(1, size(p)[0] * .9 / pending.w); Object.assign(o, clone(pending)); o.w *= k; o.h *= k; } else return setTool('move');
  p.objs.push(o); const stay = tool === 'check' || tool === 'x', txt = tool === 'text'; if (!txt) commit();
  if (stay) objs(p); else { setTool('move'); select(o.id, txt); }
}
function tapField(p, f) {
  if (sel) select(null); if (f.ro) return toast('This field is read-only.');
  if (f.type === 'check' || f.type === 'radio') { setVal(p, f, val(p, f) === f.on && f.type === 'check' ? 'Off' : f.on); field = null; commit(); refreshFields(p.src); return inspector(); }
  field = { p, f }; objs(p); inspector(); $('tx')?.focus();
}
const refreshFields = src => S.pages.filter(q => q.src === src).forEach(objs);

// two fingers: pinch and pan, whatever the tool
let pin = null; const mid = t => { const r = V.getBoundingClientRect(); return [(t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)]; };
V.addEventListener('touchstart', e => { if (e.touches.length !== 2) return; e.preventDefault(); if (act) { act.el?.remove(); if (act.o) { Object.assign(act.o, act.o0); objs(act.p); } act = null; } const m = mid(e.touches); pin = { m, z0: z, d: m[2] }; skip = Date.now(); }, { passive: false });
V.addEventListener('touchmove', e => { if (!pin || e.touches.length !== 2) return; e.preventDefault(); const m = mid(e.touches); V.scrollLeft -= m[0] - pin.m[0]; V.scrollTop -= m[1] - pin.m[1]; pin.m = m; zoom(pin.z0 * m[2] / pin.d, m[0], m[1], true); skip = Date.now(); }, { passive: false });
V.addEventListener('touchend', e => { if (e.touches.length < 2) pin = null; });
V.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); const r = V.getBoundingClientRect(); zoom(z * Math.exp(-e.deltaY / 200), e.clientX - r.left, e.clientY - r.top, true); }, { passive: false });
V.addEventListener('click', e => { if (e.target === V || e.target === $('pages')) select(null); });

/* ---------- selection and options ---------- */
function select(id, focus) {
  const [op, oo] = find(sel), f = field; field = null;
  if (oo && oo.id !== id && oo.t === 'text' && !oo.text.trim()) { op.objs.splice(op.objs.indexOf(oo), 1); if (JSON.stringify(S) !== hist[hi]) commit(); }
  else if (JSON.stringify(S) !== hist[hi] && !(focus && !find(id)[1]?.text)) commit();
  sel = id; if (op) objs(op); if (f) objs(f.p); const p = find(id)[0]; if (p) objs(p); inspector(); if (focus) { $('tx')?.focus(); $('tx')?.select(); }
}
const COLORS = ['#101418', '#1d3fbb', '#c8102e', '#0b7a3b', '#ffffff'], MARKS = ['#ffd400', '#7be04a', '#ff7fc2', '#5cc8ff'];
const HINT = { move: 'Tap something you added, or a blue form field, to change it.', edit: 'Tap any highlighted line to change its words.', text: 'Tap the page where the text should go.', sign: 'Tap the page where the signature should go.', photo: 'Tap the page where the picture should go.', date: 'Tap where today’s date should go.', draw: 'Draw with one finger. Use two to move the page.', mark: 'Drag across what you want to highlight.', cover: 'Drag over what you want to hide.', check: 'Tap each place that needs a check mark.', x: 'Tap each place that needs an X.', box: 'Drag to draw a box.', oval: 'Drag to draw an oval.', line: 'Drag to draw a line.', arrow: 'Drag toward what the arrow points at.' };
function colors(cur, set, list = COLORS) {
  return [...list.map(c => h('button', { class: 'sw', 'aria-label': 'Color ' + c, 'aria-pressed': String(c === cur), onclick: () => set(c) }, h('i', { style: 'background:' + c }))), h('input', { type: 'color', value: cur, 'aria-label': 'Other color', onchange: e => set(e.target.value) })];
}
const step = (label, v, set, lo, hiV, by = 1) => [h('button', { 'aria-label': label + ' smaller', onclick: () => set(Math.max(lo, v - by)) }, '−'), h('output', { 'aria-label': label }, String(r2(v))), h('button', { 'aria-label': label + ' larger', onclick: () => set(Math.min(hiV, v + by)) }, '+')];
const hr = () => h('hr');
function inspector() {
  const I = $('insp'), [p, o] = find(sel), foc = document.activeElement?.id === 'tx';
  if (field) {
    const { p, f } = field, v = val(p, f), upd = e => { setVal(p, f, e.target.value); refreshFields(p.src); };
    const inp = f.type === 'pick' ? h('select', { id: 'tx', onchange: upd }, h('option', { value: '' }, 'Choose…'), ...(f.opts || []).map(q => h('option', { value: q.exportValue, selected: q.exportValue === v }, q.displayValue))) : h('textarea', { id: 'tx', rows: f.multi ? 3 : 1, maxlength: f.max || null, 'aria-label': f.label, oninput: e => { if (!f.multi) e.target.value = e.target.value.replace(/\n/g, ' '); upd(e); } });
    if (f.type !== 'pick') inp.value = v; return I.replaceChildren(h('p', {}, f.label), inp, h('div', { class: 'row' }, h('button', { class: 'go', onclick: () => select(null) }, 'Done')));
  }
  if (!o) {
    const kids = [h('p', {}, isSample && tool === 'move' ? 'This is a sample to try. Tap Files to open your own PDF or photo.' : HINT[tool])];
    const pk = { draw: 'ink', box: 'shape', oval: 'shape', line: 'shape', arrow: 'shape', mark: 'mark', cover: 'cover', check: 'tick', x: 'tick' }[tool];
    if (pk) { const q = pref[pk], set = k => v => { q[k] = v; inspector(); }; kids.push(h('div', { class: 'row' }, ...colors(q.color, set('color'), pk === 'mark' ? MARKS : pk === 'cover' ? ['#ffffff', '#101418'] : COLORS), ...(q.sw ? [hr(), ...step('Thickness', q.sw, set('sw'), .5, 20, q.sw < 2 ? .5 : 1)] : []))); }
    if (tool === 'move') { const x = window.pdfApp?.idleRow?.(); if (x) { if (x.dataset.hint) kids[0].textContent = x.dataset.hint; kids.push(x); } }
    return I.replaceChildren(...kids);
  }
  const ch = f => v => { f(v); commit(); objs(p); inspector(); }, kids = [], row = [];
  if (o.t === 'text') {
    const tx = h('textarea', { id: 'tx', rows: Math.min(4, o.text.split('\n').length), placeholder: 'Type your text', 'aria-label': 'Text', oninput: e => { o.text = e.target.value.replace(/\t/g, '    '); tx.rows = Math.min(4, o.text.split('\n').length); measure(o); objs(p); }, onchange: () => { if (o.text.trim() && JSON.stringify(S) !== hist[hi]) commit(); } }); tx.value = o.text; kids.push(tx);
    const st = k => ch(v => { o[k] = v; if (k !== 'b' && k !== 'i') pref.text[k] = v; measure(o); });
    row.push(...step('Text size', o.size, st('size'), 4, 200), hr(), h('button', { 'aria-pressed': String(!!o.b), 'aria-label': 'Bold', onclick: () => st('b')(!o.b) }, h('b', {}, 'B')), h('button', { 'aria-pressed': String(!!o.i), 'aria-label': 'Italic', onclick: () => st('i')(!o.i) }, h('i', {}, 'I')), h('select', { 'aria-label': 'Typeface', onchange: e => st('font')(e.target.value) }, ...[['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Typewriter']].map(([v, l]) => h('option', { value: v, selected: v === o.font }, l))), hr(), ...colors(o.color, st('color')));
  } else if (o.t !== 'img') {
    const fill = o.t === 'box' && o.fill; row.push(...colors(fill || o.color, ch(v => { fill ? o.fill = v : o.color = v; }), o.op ? MARKS : COLORS)); if (o.sw) row.push(hr(), ...step('Thickness', o.sw, ch(v => o.sw = v), .5, 30, o.sw < 2 ? .5 : 1));
  } else row.push(h('p', {}, 'Drag to move. Pull the blue dot to resize.'));
  const acts = h('div', { class: 'row' }, h('button', { class: 'line', onclick: () => select(null) }, 'Done'), h('button', { onclick: () => { const c = clone(o); c.id = uid(); c.cx += 14; c.cy += 14; p.objs.push(c); commit(); select(c.id); } }, 'Duplicate'), h('button', { onclick: ch(() => { o.a = mod(o.a + 90, 360); }) }, 'Turn'), h('button', { class: 'bad', onclick: del }, 'Delete'));
  let t1, t2, moved = false;
  const stop = () => { clearTimeout(t1); clearInterval(t2); if (moved) { moved = false; commit(); } };
  const nudge = (dx, dy, lab, d0) => h('button', { 'aria-label': 'Move ' + lab, onpointerdown: e => {
    e.preventDefault(); stop(); let n = 0;
    const go = () => { const k = n++ > 12 ? 4 : 1, [W, H] = size(p); o.cx = Math.min(W, Math.max(0, o.cx + dx * k)); o.cy = Math.min(H, Math.max(0, o.cy + dy * k)); moved = true; const el = pel[p.id]?.lastChild.querySelector(`[data-o="${o.id}"]`); if (el) pose(el, o); };
    go(); t1 = setTimeout(() => t2 = setInterval(go, 60), 350);
  }, onpointerup: stop, onpointerleave: stop, onpointercancel: stop, onclick: e => e.preventDefault() }, icon(d0));
  const pad = h('div', { class: 'row' }, h('span', { style: 'font-size:14px;color:var(--dim);padding:0 4px' }, 'Move'),
    nudge(-1, 0, 'left', '<path d="M15 5l-7 7 7 7"/>'), nudge(0, -1, 'up', '<path d="M5 15l7-7 7 7"/>'), nudge(0, 1, 'down', '<path d="M5 9l7 7 7-7"/>'), nudge(1, 0, 'right', '<path d="M9 5l7 7-7 7"/>'));
  I.replaceChildren(...kids, h('div', { class: 'row' }, ...row), pad, acts); if (foc) $('tx')?.focus();
}
function del() { const [p, o] = find(sel); if (!o) return; p.objs.splice(p.objs.indexOf(o), 1); sel = null; commit(); objs(p); inspector(); }
let ih = 0; const ro = new ResizeObserver(() => { const n = $('insp').offsetHeight; if (ih) V.scrollTop += n - ih; ih = n; }); ro.observe($('insp'));

/* ---------- tools ---------- */
const TOOLS = [['move', 'Select', '<path d="M6 3l12 9-5 1 3 6-2.500 1-3-6-4 4z"/>'], ['edit', 'Edit text', '<path d="M4 6V4h10v2M9 4v12M7 16h4M14 20l1-4 5-5 2 2-5 5z"/>'], ['text', 'Add text', '<path d="M5 7V4h14v3M12 4v16M9 20h6"/>'], ['sign', 'Sign', '<path d="M3 17c4-12 8-14 8-9 0 4-5 9-3 9s3-4 5-4 0 4 2 4 3-2 6-2M3 21h18"/>'], ['date', 'Date', '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>'], ['check', 'Check', '<path d="M4 13l5 6L20 5"/>'], ['x', 'X mark', '<path d="M6 6l12 12M18 6L6 18"/>'], ['mark', 'Highlight', '<path d="M9 15l-3-3 9-9 5 5-9 9zM6 12l-2 6 5-3M3 21h18"/>'], ['cover', 'Cover', '<path d="M3 8h18v8H3z" fill="currentColor"/>'], ['draw', 'Draw', '<path d="M4 20l1-5L16 4l4 4L9 19zM13 7l4 4"/>'], ['photo', 'Picture', '<path d="M3 5h18v14H3zM3 16l5-5 5 5 3-3 5 5M16 9h.01"/>'], ['box', 'Box', '<path d="M4 6h16v12H4z"/>'], ['oval', 'Oval', '<ellipse cx="12" cy="12" rx="9" ry="6"/>'], ['line', 'Line', '<path d="M4 19L20 5"/>'], ['arrow', 'Arrow', '<path d="M4 19L20 5M12 5h8v8"/>']];
TOOLS.forEach(([id, l, d]) => $('tools').append(h('button', { id: 't-' + id, 'aria-pressed': 'false', onclick: () => { if (!S.pages.length) return; select(null); if (id === 'sign') return signature(); if (id === 'photo') return $('fImg').click(); setTool(tool === id ? 'move' : id); } }, icon(d), l)));
function setTool(t) { tool = t; TOOLS.forEach(([id]) => $('t-' + id).setAttribute('aria-pressed', String(id === t))); S.pages.forEach(objs); inspector(); }

$('fImg').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { const im = await shrink(f, 1600), id = uid(); assets[id] = im.url; const k = Math.min(220 / im.w, 220 / im.h); pending = { t: 'img', asset: id, w: im.w * k, h: im.h * k }; setTool('photo'); } catch (er) { toast(er.say || 'That picture couldn’t be read.'); } };

function signature() {
  const d = $('sgD'), c = $('pad'), last = read('sig'); let st = [], cur = null; d.showModal();
  const k = devicePixelRatio || 1, r = c.getBoundingClientRect(); c.width = r.width * k; c.height = r.height * k; const g = c.getContext('2d');
  const paintS = () => { g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, r.width, r.height); g.strokeStyle = '#c9ccd0'; g.lineWidth = 1; g.beginPath(); g.moveTo(16, r.height - 40); g.lineTo(r.width - 16, r.height - 40); g.stroke(); g.strokeStyle = pref.ink.color; g.lineWidth = 2.6; g.lineCap = g.lineJoin = 'round'; st.forEach(l => g.stroke(new Path2D(pathD({ k: 'ink', w: 1, h: 1, pts: [l] })))); };
  const pt = e => { const b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  c.onpointerdown = e => { e.preventDefault(); c.setPointerCapture(e.pointerId); st.push(cur = [pt(e)]); paintS(); }; c.onpointermove = e => { if (!cur) return; const ce = e.getCoalescedEvents?.() || []; cur.push(...(ce.length ? ce : [e]).map(pt)); paintS(); }; c.onpointerup = c.onpointercancel = () => cur = null;
  const use = o => { pending = { ...o, color: pref.ink.color }; d.close(); setTool('sign'); };
  $('sgA').replaceChildren(last ? h('button', { class: 'line', onclick: () => use(last) }, 'Use last one') : null ?? '', h('button', { class: 'line', onclick: () => { st = []; paintS(); } }, 'Clear'), h('button', { class: 'line', onclick: () => d.close() }, 'Cancel'), h('button', {
    class: 'go', onclick: () => {
      st = st.map(l => smooth(l)); const q = st.flat(); if (q.length < 2) return; const xs = q.map(a => a[0]), ys = q.map(a => a[1]), x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x || 1, hh = Math.max(...ys) - y || 1, f = Math.min(170 / w, 60 / hh);
      const o = { t: 'path', k: 'ink', pts: st.map(l => l.map(a => [+((a[0] - x) / w).toFixed(4), +((a[1] - y) / hh).toFixed(4)])), w: w * f, h: hh * f, sw: r2(Math.max(.9, 2.6 * f)) }; try { localStorage.setItem('pdfed-sig', JSON.stringify(o)); } catch { } use(o);
    }
  }, 'Use')); paintS();
}
const read = k => { try { return JSON.parse(localStorage.getItem('pdfed-' + k)); } catch { return null; } };

/* ---------- pages panel ---------- */
let pick = new Set();
const gio = new IntersectionObserver(es => es.forEach(async e => { if (!e.isIntersecting || e.target._d) return; const t = e.target, p = S.pages.find(q => q.id === t.dataset.id); if (!p) return; t._d = 1; const [pg, rotation] = await view(p), vp = pg.getViewport({ scale: 200 / size(p)[0], rotation }), c = h('canvas'); c.width = vp.width; c.height = vp.height; try { await pg.render({ canvas: c, viewport: vp }).promise; } catch { return; } t.prepend(c); }), { root: $('grid'), rootMargin: '200px' });
function grid() {
  const ids = new Set(S.pages.map(p => p.id)); pick = new Set([...pick].filter(i => ids.has(i)));
  $('grid').replaceChildren(...S.pages.map((p, n) => {
    const [w, hh] = size(p), k = Math.min(100 / w, 140 / hh), t = h('span', { class: 'th', style: `width:${w * k}px;height:${hh * k}px` }), ov = h('span', { class: 'ov', style: `width:${w}px;height:${hh}px;transform:scale(${k});--z:${k}` }, ...p.objs.map(draw)); t.dataset.id = p.id; t.append(ov); gio.observe(t);
    return h('button', { 'aria-pressed': String(pick.has(p.id)), 'aria-label': 'Page ' + (n + 1), onclick: () => { pick.has(p.id) ? pick.delete(p.id) : pick.add(p.id); grid1(); }, ondblclick: () => { $('pgD').close(); pel[p.id].scrollIntoView(); } }, t, String(n + 1));
  })); grid1();
}
function grid1() {
  [...$('grid').children].forEach((b, n) => b.setAttribute('aria-pressed', String(pick.has(S.pages[n].id)))); const n = pick.size, on = q => pick.has(q.id), done = () => { const st = $('grid').scrollTop; commit(); layout(); grid(); $('grid').scrollTop = st; };
  const B = (l, d, f, dis, c) => h('button', { onclick: f, disabled: dis, class: c }, icon(d), l), P = S.pages;
  $('pgHint').textContent = !n ? 'Tap a page to select it, then pick what to do.' : n === 1 ? '1 page selected' : n + ' pages selected';
  $('pgAll').textContent = n === P.length ? 'Clear' : 'Select all';
  $('pgB').replaceChildren(
    B('Earlier', '<path d="M15 5l-7 7 7 7"/>', () => { for (let i = 1; i < P.length; i++) if (on(P[i]) && !on(P[i - 1])) [P[i], P[i - 1]] = [P[i - 1], P[i]]; done(); }, !n || P.slice(0, n).every(on)),
    B('Later', '<path d="M9 5l7 7-7 7"/>', () => { for (let i = P.length - 2; i >= 0; i--) if (on(P[i]) && !on(P[i + 1])) [P[i], P[i + 1]] = [P[i + 1], P[i]]; done(); }, !n || P.slice(-n).every(on)),
    B('Rotate', '<path d="M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5"/>', () => { P.filter(on).forEach(p => { const H = size(p)[1]; p.rot = (p.rot + 90) % 360; p.objs.forEach(o => { [o.cx, o.cy] = [H - o.cy, o.cx]; o.a = (o.a + 90) % 360; }); const e = pel[p.id]; if (e) e._fl = e._lr = e._ln = null; }); done(); }, !n),
    B('Copy', '<path d="M8 8h12v12H8zM16 8V4H4v12h4"/>', () => { S.pages = P.flatMap(p => { if (!on(p)) return [p]; const c = clone(p); c.id = uid(); c.objs.forEach(o => o.id = uid()); return [p, c]; }); done(); }, !n),
    B(n && n === P.length ? 'Delete file' : 'Delete', '<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>', () => { if (n === P.length) return deleteCurrent(); S.pages = P.filter(p => !on(p)); done(); }, !n, 'bad'),
    B('Extract', '<path d="M12 4v11M8 11l4 4 4-4M5 20h14"/>', () => saveDlg(P.filter(on)), !n), hr(),
    ...(window.pdfApp?.pageButtons?.(P.filter(on), B) || []),
    B('Add file', '<path d="M6 3h8l4 4v14H6zM12 11v6M9 14h6"/>', () => { how = 'add'; $('fOpen').click(); }),
    B('Blank page', '<path d="M6 3h12v18H6z"/>', async () => { const d = await L.PDFDocument.create(); const last = P.map(on).lastIndexOf(true), at = last < 0 ? P.length : last + 1; d.addPage(size(P[at - 1])); const id = await addSource(await d.save(), 'Blank'); S.pages.splice(at, 0, ...pagesOf(id)); done(); }));
}
$('pagesBtn').onclick = () => { if (!S.pages.length) return; select(null); pick.clear(); if (S.pages.length === 1) pick.add(S.pages[0].id); $('pgD').showModal(); grid(); };
$('pgAll').onclick = () => { if (pick.size === S.pages.length) pick.clear(); else S.pages.forEach(p => pick.add(p.id)); grid1(); };
async function deleteCurrent() {
  if (!await ask('Delete ' + fileName + '?', 'It’s removed from this app. Copies you already saved to Files, Mail or elsewhere aren’t affected.', [['Cancel', 0], ['Delete', 1, 'go']])) return;
  if ($('pgD').open) $('pgD').close();
  if (docId) await forget(docId); docId = null; dirty = false; for (const k in M) unload(k); store('cur', null);
  if (!(docs[0] && await show(docs[0].id))) await sample(); fit(); $('view').scrollTop = 0; setTool('move'); toast('Deleted');
}
function currentPage() { const r = V.getBoundingClientRect(); let best = S.pages[0], d = 1e9; for (const p of S.pages) { const b = pel[p.id]?.getBoundingClientRect(); if (!b) continue; const v = Math.abs(b.top + b.height / 2 - (r.top + r.height / 2)); if (v < d) { d = v; best = p; } } return best; } $('pgX').onclick = () => $('pgD').close();

/* ---------- writing the PDF ---------- */
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const inv = ([a, b, c, d, e, f]) => { const D = a * d - b * c; return [d / D, -b / D, -c / D, a / D, (c * f - d * e) / D, (b * e - a * f) / D]; };
const col = c => { const n = parseInt(c.slice(1), 16); return L.rgb((n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255); };
async function jpeg(pg, rotation, dpi = 200) {
  const v1 = pg.getViewport({ scale: 1, rotation }), k = Math.min(dpi / 72, Math.sqrt(14e6 / (v1.width * v1.height))), vp = pg.getViewport({ scale: k, rotation }), c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await pg.render({ canvas: c, viewport: vp, intent: 'print' }).promise; const u = c.toDataURL('image/jpeg', .88); c.width = 0; return { u, w: v1.width, h: v1.height };
}
const imagePage = async (out, pg, rotation) => { const j = await jpeg(pg, rotation), q = out.addPage([j.w, j.h]); q.drawImage(await out.embedJpg(j.u), { x: 0, y: 0, width: j.w, height: j.h }); return q; };

async function build(pages, perm) {
  const ids = [...new Set(pages.map(p => p.src))], docs = {}, extra = [], cache = {};
  for (const s of ids) {
    if (M[s].locked) continue; const d = docs[s] = await L.PDFDocument.load(M[s].bytes, { updateMetadata: false }), vals = Object.entries(S.vals[s] || {}); if (!vals.length) continue;
    const form = d.getForm(), hv = await d.embedFont('Helvetica');
    for (const [n, { v, type }] of vals) {
      const f = form.getFieldMaybe(n); if (!f) continue;
      if (type === 'check' || type === 'radio') { f.acroField.setValue(L.PDFName.of(v)); continue; }
      let t = v; try { v.split('\n').forEach(q => hv.encodeText(q)); } catch { t = ''; extra.push([s, n, v]); }
      if (type === 'pick') t ? f.select(t) : f.clear(); else f.setText(t);
    }
    form.updateFieldAppearances(hv);
  }
  const base = ids.includes(main) ? main : ids[0], used = new Set(pages.filter(p => p.src === base).map(p => p.i)), inPlace = docs[base] && !perm && used.size === M[base].sizes.length;
  for (const s of ids) if (docs[s] && M[s].form && !(inPlace && s === base && !extra.some(x => x[0] === s))) try { docs[s].getForm().flatten(); for (const q of docs[s].getPages()) { const an = q.node.Annots(); for (let i = (an?.size() || 0) - 1; i >= 0; i--) if (!an.lookup(i)) an.remove(i); } } catch (e) { console.warn('flatten', e); }
  const out = inPlace ? docs[base] : await L.PDFDocument.create(), orig = inPlace ? out.getPages() : [], got = new Map(), seen = {};
  if (inPlace) for (const q of orig) for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) { const n = L.PDFName.of(k), v = q.node.getInheritableAttribute(n); if (v && !q.node.get(n)) q.node.set(n, v); }
  const want = {};                                       // copy pages in batches so fonts and pictures are shared
  for (const p of pages) { if (!docs[p.src]) continue; const k = p.src + '/' + p.i, n = seen[k] = (seen[k] || 0) + 1; if (inPlace && p.src === base && n === 1) got.set(p.id, orig[p.i]); else ((want[p.src] ??= [])[n] ??= []).push(p); }
  for (const s in want) for (const b of want[s]) if (b) (await out.copyPages(docs[s], b.map(p => p.i))).forEach((q, i) => got.set(b[i].id, q));
  const same = inPlace && pages.length === orig.length && pages.every((p, i) => got.get(p.id) === orig[i]);
  if (inPlace && !same) for (let i = orig.length - 1; i >= 0; i--) out.removePage(i);
  for (const p of pages) {
    const [pg, rotation] = await view(p), [W, H] = size(p); let q = got.get(p.id), Vm = [1, 0, 0, -1, 0, H];
    if (!q) q = await imagePage(out, pg, rotation); else { if (!same) out.addPage(q); if (p.rot) q.setRotation(L.degrees(rotation)); Vm = pg.getViewport({ scale: 1, rotation }).transform; }
    const more = []; for (const [s, n, v] of extra) if (s === p.src) { await fieldsOf(p); for (const f of M[s].fields[p.i + '/' + p.rot] || []) if (f.name === n) { const o = { t: 'text', text: v, size: f.fs || Math.min(12, f.h * .7), font: 'sans', color: '#000000', a: 0, w: 0, h: 0, cx: f.x + 2, cy: f.y }; measure(o); o.cy = f.multi ? o.cy : f.y + f.h / 2; more.push(o); } }
    for (const o of [...p.objs, ...more]) await put(out, q, o, inv(Vm), cache);
  }
  let bytes = await out.save({ updateFieldAppearances: false });
  if (perm) {                                            // pages with covers become pictures, so nothing stays underneath
    const task = pdfjs.getDocument({ data: bytes.slice(), wasmUrl: WASM }), vd = await task.promise, src = await L.PDFDocument.load(bytes), fin = await L.PDFDocument.create(), bad = pages.map(p => p.objs.some(o => o.role === 'cover')), good = pages.map((_, i) => i).filter(i => !bad[i]), cp = good.length ? await fin.copyPages(src, good) : [];
    for (let i = 0; i < pages.length; i++) { if (!bad[i]) { fin.addPage(cp[good.indexOf(i)]); continue; } const pg = await vd.getPage(i + 1); await imagePage(fin, pg, pg.rotate); }
    bytes = await fin.save(); task.destroy();
  }
  return bytes;
}
async function put(out, q, o, I, cache) {
  const [tx, ty] = rot(-o.w / 2, o.h / 2, o.a), [ax, ay] = rot(1, 0, o.a), m = mul(I, [ax, ay, ay, -ax, o.cx + tx, o.cy + ty]);   // local box: origin bottom left, y up
  q.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(...m), L.setLineJoin(L.LineJoinStyle.Round));
  if (o.t === 'text') {
    const name = PDFF[o.font][(o.b ? 1 : 0) + (o.i ? 2 : 0)], font = cache[name] ??= await out.embedFont(name), mt = metrics(o), ls = o.text.split('\n'); let ok = true; try { ls.forEach(l => font.encodeText(l)); } catch { ok = false; }
    if (ok) ls.forEach((l, i) => l && q.drawText(l, { x: 0, y: o.h - (i * 1.2 + mt.base) * o.size, size: o.size, font, color: col(o.color) }));
    else { const k = 5, pad = o.size * .4, c = document.createElement('canvas'); c.width = Math.ceil((o.w + 2 * pad) * k); c.height = Math.ceil((o.h + 2 * pad) * k); const g = c.getContext('2d'); g.scale(k, k); g.font = fontOf(o, o.size); g.fillStyle = o.color; ls.forEach((l, i) => g.fillText(l, pad, pad + (i * 1.2 + mt.base) * o.size)); q.drawImage(await out.embedPng(c.toDataURL()), { x: -pad, y: -pad, width: o.w + 2 * pad, height: o.h + 2 * pad }); }
  } else if (o.t === 'img') q.drawImage(cache[o.asset] ??= await embed(out, assets[o.asset]), { x: 0, y: 0, width: o.w, height: o.h });
  else if (o.t === 'box') {
    const s = o.sw || 0;
    if (o.fill) q.drawRectangle({ x: 0, y: 0, width: o.w, height: o.h, color: col(o.fill), opacity: o.op || 1, blendMode: o.op ? L.BlendMode.Multiply : undefined });
    else if (o.ell) q.drawEllipse({ x: o.w / 2, y: o.h / 2, xScale: Math.max(.1, (o.w - s) / 2), yScale: Math.max(.1, (o.h - s) / 2), borderColor: col(o.color), borderWidth: s });
    else q.drawRectangle({ x: s / 2, y: s / 2, width: Math.max(.1, o.w - s), height: Math.max(.1, o.h - s), borderColor: col(o.color), borderWidth: s });
  } else q.drawSvgPath(pathD(o), { x: 0, y: o.h, borderColor: col(o.color), borderWidth: o.sw, borderLineCap: L.LineCapStyle.Round });
  q.pushOperators(L.popGraphicsState());
}

const dl = window.claude?.use ? window.claude.use('downloads') : Promise.resolve(null);
async function saveDlg(pages = S.pages) {
  if (!pages.length) return; select(null); const part = pages !== S.pages, cov = pages.some(p => p.objs.some(o => o.role === 'cover'));
  const nm = h('input', { type: 'text', id: 'fn', value: part ? fileName.replace(/\.pdf$/i, '') + ' - pages.pdf' : fileName, autocomplete: 'off' }), ck = h('input', { type: 'checkbox', id: 'perm' });
  const ex = window.pdfApp?.saveExtra?.(), body = h('div', {}, h('label', { for: 'fn' }, 'File name'), nm, ex?.el ?? null, cov ? h('label', { class: 'ck' }, ck, h('span', {}, 'Permanently remove what’s under covered areas. Turn this on for private details. Those pages are saved as pictures, so their text can’t be selected. If it’s off, the original words can still be copied out of the file.')) : null);
  if (!await ask(part ? 'Save selected pages' : 'Save PDF', '', [['Cancel', 0], ['Save', 1, 'go']], body)) return;
  let name = nm.value.trim() || 'Edited.pdf'; if (!/\.pdf$/i.test(name)) name += '.pdf'; if (!part) { fileName = name; buttons(); keep(); }
  toast('Building your PDF…', 120000); let bytes;
  try { bytes = await build(pages, ck.checked); } catch (e) { console.error(e); return toast('This PDF couldn’t be saved. Your edits are still here.', 7000); }
  const d = await dl; if (!d) return toast('Saving isn’t available in this view.', 8000);
  $('toast').hidden = true;
  try { await d.save({ filename: name, data: new Blob([bytes], { type: 'application/pdf' }), ...(ex?.get?.() || {}) }); toast('Saved ' + name); if (!part) { dirty = false; await meta(docId, { saved: Date.now() }); flush(); } }
  catch (e) { toast({ declined: 'Not saved. Tap Save to try again.', rate_limited: 'A save is already open. Finish that one first.', host_unavailable: 'This version of the app can’t save files.', too_large: 'This file is too large to save here.' }[e.code] || 'Saving isn’t available in this view.', 7000); }
}

/* ---------- draft on this device ---------- */
const idb = new Promise(r => { try { const q = indexedDB.open('pdfed', 1); q.onupgradeneeded = () => q.result.createObjectStore('kv'); q.onsuccess = () => r(q.result); q.onerror = q.onblocked = () => r(null); } catch { r(null); } });
async function store(k, v) { try { const d = await idb; if (!d) return; const s = d.transaction('kv', 'readwrite').objectStore('kv'); v === null ? s.delete(k) : s.put(v, k); } catch { } }
async function load(k) { const d = await idb; return d && new Promise(r => { try { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } }); }
let how = null;
/* ---------- documents kept on this device (Files: In progress and Recent) ---------- */
// "docs" lists every document: {id, name, opened, updated, saved, dirty, pages, srcs, thumb}. "doc-<id>" holds its edits, "src-<id>" each original file.
let docs = [];
const listed = async () => docs = (await load('docs')) || [];
async function meta(id, ch) {
  if (!id) return; let m = docs.find(d => d.id === id); if (!m) docs.unshift(m = { id, opened: Date.now(), saved: 0 }); Object.assign(m, ch);
  const keepN = 40, extra = docs.filter(d => !d.dirty).sort((a, b) => (b.updated || b.opened) - (a.updated || a.opened)).slice(keepN);   // the oldest finished ones go first
  for (const d of extra) await forget(d.id, true);
  store('docs', docs);
}
let kt; const flush = () => {
  clearTimeout(kt); kt = 0; if (isSample || !S.pages.length) return;
  if (!docId) { docId = uid(); docs.unshift({ id: docId, opened: Date.now(), saved: 0 }); }
  const srcs = Object.keys(M); store('doc-' + docId, { S: JSON.stringify(S), main, fileName, assets: { ...assets }, srcs }); store('cur', docId);
  meta(docId, { name: fileName, updated: Date.now(), dirty, pages: S.pages.length, srcs });
}; function keep() { clearTimeout(kt); kt = setTimeout(flush, 400); }
addEventListener('pagehide', () => kt && flush()); document.addEventListener('visibilitychange', () => document.hidden && kt && flush());
function unload(k) { M[k].doc.loadingTask.destroy(); delete M[k]; }
async function thumb() {                     // a small picture of page 1 for the Files list
  const p = S.pages[0]; if (!p || !docId || isSample) return;
  try { const [pg, rotation] = await view(p), vp = pg.getViewport({ scale: 132 / size(p)[0], rotation }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; await pg.render({ canvas: c, viewport: vp }).promise; await meta(docId, { thumb: c.toDataURL('image/jpeg', .7) }); } catch { }
}
async function leave() { if (kt || (docId && !isSample && S.pages.length)) { flush(); await thumb(); } }
async function show(id) {                   // open a kept document
  const d = await load('doc-' + id); if (!d) { toast('That document couldn’t be found.'); await forget(id, true); return false; }
  const s = JSON.parse(d.S), got = {};
  for (const k of d.srcs) { if (M[k]) { got[k] = 1; continue; } const b = await load('src-' + k); if (b) { await addSource(b.bytes, b.name, k); got[k] = 1; } else if (s.pages.some(p => p.src === k)) { toast('Part of that document is missing.'); return false; } }
  Object.keys(M).filter(k => !got[k]).forEach(unload);
  docId = id; assets = d.assets; main = d.main; fileName = d.fileName; S = s; isSample = false; sel = field = null; dirty = !!docs.find(x => x.id === id)?.dirty;
  reset(); store('cur', id); await meta(id, { opened: Date.now() }); return true;
}
async function forget(id, quiet) {          // removes a document, and any original file no other document uses
  const m = docs.find(d => d.id === id); docs = docs.filter(d => d.id !== id); store('doc-' + id, null);
  const used = new Set(docs.flatMap(d => d.srcs || []).concat(Object.keys(M).filter(() => id !== docId)));
  for (const k of m?.srcs || []) if (!used.has(k)) store('src-' + k, null);
  if (!quiet) store('docs', docs);
}
async function restore() {
  await listed();
  const old = await load('draft');          // builds before Files kept one draft only
  if (old) { store('draft', null); if (!old.isSample) { const id = uid(); store('doc-' + id, old); docs.unshift({ id, name: old.fileName, opened: Date.now(), updated: Date.now(), saved: 0, dirty: true, srcs: old.srcs, pages: JSON.parse(old.S).pages.length }); store('docs', docs); store('cur', id); } }
  const cur = await load('cur'); return !!(cur && docs.some(d => d.id === cur) && await show(cur) && S.pages.length);
}

/* ---------- Files screen ---------- */
let tab = 'prog';
const ago = t => { const m = Math.round((Date.now() - t) / 6e4); if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; const hr = Math.round(m / 60); if (hr < 24) return hr + (hr === 1 ? ' hour ago' : ' hours ago'); const d = new Date(t); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
function home() {
  const prog = docs.filter(d => d.dirty).sort((a, b) => b.updated - a.updated), rec = [...docs].sort((a, b) => Math.max(b.opened, b.updated || 0) - Math.max(a.opened, a.updated || 0)), list = tab === 'prog' ? prog : rec;
  $('tabP').textContent = 'In progress' + (prog.length ? ' (' + prog.length + ')' : ''); $('tabP').setAttribute('aria-selected', String(tab === 'prog')); $('tabR').setAttribute('aria-selected', String(tab === 'rec'));
  $('docs').replaceChildren(...(list.length ? list.map(d => {
    const sub = (d.id === docId ? 'Open now · ' : '') + (d.dirty ? 'Changed ' + ago(d.updated) + ', not saved' : d.saved ? 'Saved ' + ago(d.saved) : 'Opened ' + ago(d.opened)) + ' · ' + d.pages + (d.pages === 1 ? ' page' : ' pages');
    const im = h('span', { class: 'dt' }); if (d.thumb?.startsWith('data:image/jpeg')) im.append(h('img', { src: d.thumb, alt: '' }));
    return h('div', { class: 'dr' }, h('button', { class: 'do', onclick: async () => { if (d.id !== docId) { await leave(); toast('Opening…', 30000); if (await show(d.id)) { fit(); $('view').scrollTop = 0; setTool('move'); $('toast').hidden = true; } } $('homeD').close(); } }, im, h('span', { class: 'dn' }, h('b', {}, d.name || 'Untitled'), h('small', {}, sub))),
      h('button', { class: 'dx', 'aria-label': 'Remove ' + (d.name || 'document'), onclick: async () => {
        if (d.dirty && !await ask('Remove ' + (d.name || 'this document') + '?', 'Its changes haven’t been saved, so they’ll be gone. The original file isn’t affected.', [['Cancel', 0], ['Remove', 1, 'go']])) return;
        await forget(d.id); if (d.id === docId) { docId = null; dirty = false; for (const k in M) unload(k); store('cur', null); if (!(docs[0] && await show(docs[0].id))) await sample(); fit(); setTool('move'); } home();
      } }, icon('<path d="M6 6l12 12M18 6L6 18"/>')));
  }) : [h('p', { class: 'de' }, tab === 'prog' ? 'Nothing in progress. Anything you change and haven’t saved yet shows up here, so you can come back to it.' : 'Files you open show up here.')]));
}
async function openHome() { select(null); await leave(); await listed(); tab = docs.some(d => d.dirty) ? tab : 'rec'; home(); if (!$('homeD').open) $('homeD').showModal(); }
$('tabP').onclick = () => { tab = 'prog'; home(); }; $('tabR').onclick = () => { tab = 'rec'; home(); };
$('homeX').onclick = () => $('homeD').close(); $('homeOpen').onclick = () => { how = 'new'; $('fOpen').click(); };

/* ---------- wiring ---------- */
$('open').onclick = openHome;
$('fOpen').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) openFiles(f, how); };
$('save').onclick = () => saveDlg(); $('undo').onclick = () => go(-1); $('redo').onclick = () => go(1);
$('zi').onclick = () => zoom(z * 1.3); $('zo').onclick = () => zoom(z / 1.3); $('zf').onclick = () => fit();
let vw = 0; new ResizeObserver(() => { if (S.pages.length && vw && Math.abs(vw - V.clientWidth) > 20) fit(); vw = V.clientWidth; }).observe(V);
addEventListener('dragover', e => { e.preventDefault(); if (e.dataTransfer?.types.includes('Files')) $('drop').hidden = false; }); addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').hidden = true; });
addEventListener('drop', e => { e.preventDefault(); $('drop').hidden = true; if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files); });
addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return; const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName), c = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (c && k === 's') { e.preventDefault(); saveDlg(); } else if (k === 'escape') { select(null); setTool('move'); } else if (typing) return;
  else if (c && k === 'z') { e.preventDefault(); go(e.shiftKey ? 1 : -1); } else if (c && k === 'y') { e.preventDefault(); go(1); }
  else if (sel && (k === 'delete' || k === 'backspace')) { e.preventDefault(); del(); }
  else if (sel && k.startsWith('arrow')) { e.preventDefault(); const [p, o] = find(sel), n = e.shiftKey ? 10 : 1; o.cx += (k === 'arrowright') * n - (k === 'arrowleft') * n; o.cy += (k === 'arrowdown') * n - (k === 'arrowup') * n; commit(); objs(p); }
});

try { let ok = false; try { ok = await restore(); } catch (e) { console.warn('draft', e); } if (!ok) { for (const k in M) delete M[k]; await sample(); } fit(); setTool('move'); window.pdfjsTest = async b => { const k = pdfjs.getDocument({ data: b, wasmUrl: WASM }), t = await (await (await k.promise).getPage(1)).getTextContent(); k.destroy(); return t.items.map(i => i.str).join(' '); }; window.pdfEditor = { open: openFiles, toast, home: openHome, deleteDoc: () => deleteCurrent(), currentPage: () => currentPage()?.id, state: () => ({ scan: !!S.scan && !isSample, pages: S.pages.length }), refresh: () => inspector(),
  pageImage: async id => { const p = S.pages.find(q => q.id === id), [pg, rotation] = await view(p), v1 = pg.getViewport({ scale: 1, rotation }), k = Math.min(220 / 72, Math.sqrt(9e6 / (v1.width * v1.height))), vp = pg.getViewport({ scale: k, rotation }), c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height); await pg.render({ canvas: c, viewport: vp, intent: 'print' }).promise; const u = c.toDataURL('image/jpeg', .88); c.width = 0; return { data: u.slice(u.indexOf(',') + 1), w: Math.round(vp.width), h: Math.round(vp.height), objs: p.objs.length }; },
  replacePage: async (id, bytes) => { const p = S.pages.find(q => q.id === id); if (!p) return; const sid = await addSource(bytes, 'Adjusted page'), H0 = size(p); Object.assign(p, { src: sid, i: 0, rot: 0 }); const H1 = size(p), kx = H1[0] / H0[0], ky = H1[1] / H0[1]; p.objs.forEach(o => { o.cx *= kx; o.cy *= ky; }); const e = pel[p.id]; if (e) { e._k = 0; e._fl = e._lr = e._ln = null; e._rot = -1; } commit(); layout(); if ($('pgD').open) grid(); },
 build: () => build(S.pages, false) }; dispatchEvent(new Event('pdf-ready')); }
catch (e) { console.error('[pdf] start failed', e?.stack || e); $('insp').replaceChildren(h('p', {}, 'The editor couldn’t start here. Try reloading, or open the page in an up-to-date browser.')); }
