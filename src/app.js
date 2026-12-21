// Blattwerk – PDF-Editor (Renderer)
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, StandardFonts, rgb, degrees, BlendMode, LineCapStyle, PDFHexString, PDFString, PDFRef, PDFDict, PDFArray, PDFStream, PDFName } from 'pdf-lib';

const api = window.api;
const MOBILE = !!api.mobile, PAD = MOBILE ? 16 : 48;   // MOBILE: Touch-Fassung für Android/iOS
pdfjsLib.GlobalWorkerOptions.workerSrc = api.workerSrc || './pdf.worker.min.mjs';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pagesEl = $('#pages'), thumbsEl = $('#thumbs'), viewEl = $('#view');

const state = {
  sources: [], pages: [], images: {}, path: null, name: null, dirty: false,
  scale: 1.25, tool: 'select', sel: null, selPages: new Set(), lastThumb: null,
  undo: [], redo: [], hits: [], hitIdx: -1, pending: null, edit: null, printing: false, uid: 1,
  colors: { hl: '#ffd60a', text: '#000000', note: '#ffd60a', ink: '#d92b2b', shape: '#d92b2b' },
};
const els = new Map();      // Seiten-ID -> DOM-Element
const tokens = new Map();   // Seiten-ID -> Render-Zähler
const FONTS = { helv: 'Helvetica, Arial, sans-serif', times: '"Times New Roman", Times, serif', cour: '"Courier New", Courier, monospace' };
const BOX = new Set(['hl', 'rect', 'ellipse', 'img']);

/* ---------- Geometrie ---------- */
function dirs(r) { const a = (r || 0) * Math.PI / 180, c = +Math.cos(a).toFixed(6), s = +Math.sin(a).toFixed(6); return { R: [c, s], D: [s, -c] }; }
const mat = (o) => { const { R, D } = dirs(o.r); return `matrix(${R[0]},${R[1]},${D[0]},${D[1]},${o.x},${o.y})`; };
const local = (o, lx, ly) => { const { R, D } = dirs(o.r); return [o.x + lx * R[0] + ly * D[0], o.y + lx * R[1] + ly * D[1]]; };
const srcOf = (p) => state.sources.find((s) => s.id === p.src);
const prox = (p) => srcOf(p).proxies[p.idx];
const vrot = (p) => (((prox(p).rotate + p.rot) % 360) + 360) % 360;
const viewport = (p, scale = state.scale) => prox(p).getViewport({ scale, rotation: vrot(p) });
const pageById = (id) => state.pages.find((p) => p.id === id);
const mkPage = (src, idx) => ({ id: 'p' + state.uid++, src: src.id, idx, rot: 0, objs: [] });
function arrowHead(o) {
  const dx = o.x2 - o.x1, dy = o.y2 - o.y1, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L, s = Math.max(8, o.sw * 4);
  const bx = o.x2 - ux * s, by = o.y2 - uy * s;
  return [[o.x2, o.y2], [bx - uy * s * 0.45, by + ux * s * 0.45], [bx + uy * s * 0.45, by - ux * s * 0.45]];
}
const mctx = document.createElement('canvas').getContext('2d');
function textSize(o) {
  mctx.font = `${o.size}px ${FONTS[o.font] || FONTS.helv}`;
  const lines = o.text.split('\n');
  return { w: Math.max(8, ...lines.map((l) => mctx.measureText(l).width)), h: Math.max(1, lines.length) * o.size * 1.2 };
}

/* ---------- Meldungen & Dialoge ---------- */
let toastTimer;
function toast(msg, ms = 3200) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms); }
function modal(title, bodyHtml, buttons, onOpen) {
  return new Promise((res) => {
    $('#mTitle').textContent = title; $('#mBody').innerHTML = bodyHtml;
    const row = $('#mBtns'); row.innerHTML = '';
    const done = (v) => { $('#modal').hidden = true; document.removeEventListener('keydown', key, true); res(v); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } else if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.stopPropagation(); done('ok'); } };
    for (const b of buttons) {
      const el = document.createElement('button'); el.textContent = b.label; if (b.pri) el.className = 'pri';
      el.onclick = () => (b.action ? b.action(done) : done(b.value)); row.append(el);
    }
    document.addEventListener('keydown', key, true);
    $('#modal').hidden = false; if (onOpen) onOpen(done);
    const inp = $('#mBody input'); if (inp) inp.focus();
  });
}
async function askPassword(wrong) {
  const r = await modal(wrong ? 'Passwort falsch – bitte erneut eingeben' : 'Dieses PDF ist passwortgeschützt', '<input type="password" id="mPw" placeholder="Passwort">',
    [{ label: 'Abbrechen', value: null }, { label: 'Öffnen', value: 'ok', pri: true }]);
  return r === 'ok' ? $('#mPw').value : null;
}

/* ---------- Dokument laden ---------- */
async function addSource(bytes) {
  const src = { id: 's' + state.uid++, bytes, pdf: null, proxies: [], text: {}, enc: false };
  const task = pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: './cmaps/', cMapPacked: true, standardFontDataUrl: './standard_fonts/', wasmUrl: './wasm/', iccUrl: './iccs/', isEvalSupported: false, enableXfa: false });
  task.onPassword = (cb, reason) => { src.enc = true; askPassword(reason === 2).then((pw) => (pw == null ? task.destroy() : cb(pw))); };
  src.pdf = await task.promise;
  for (let i = 1; i <= src.pdf.numPages; i++) src.proxies.push(await src.pdf.getPage(i));
  src.pdf.annotationStorage.onSetModified = () => setDirty(true);
  state.sources.push(src);
  return src;
}
async function openDoc(doc) {
  if (!doc) return;
  if (doc.error) return toast('Datei konnte nicht gelesen werden: ' + doc.error, 6000);
  if (state.pages.length) {
    if (MOBILE) { if (!(await confirmDiscard('Das geöffnete Dokument hat ungesicherte Änderungen.'))) return; closeDoc(); }
    else { if (doc.path) api.invoke('new-window', doc.path); else toast('In diesem Fenster ist bereits ein Dokument geöffnet.'); return; }
  }
  try {
    const src = await addSource(new Uint8Array(doc.data));
    state.pages = src.proxies.map((_, i) => mkPage(src, i));
    state.path = doc.path || null; state.name = doc.name || 'Dokument.pdf';
    document.body.classList.add('has-doc');
    const w = prox(state.pages[0]).getViewport({ scale: 1, rotation: vrot(state.pages[0]) }).width;
    state.scale = Math.min(1.5, Math.max(MOBILE ? 0.3 : 0.5, (viewEl.clientWidth - PAD) / w));
    rebuild(); setDirty(false);
  } catch (e) {
    toast(/destroy|password/i.test(String(e)) ? 'Öffnen abgebrochen.' : 'Dieses PDF konnte nicht geöffnet werden: ' + (e.message || e), 6000);
  }
}
function closeDoc() {
  commitEditor(); for (const s of state.sources) { try { s.pdf.destroy(); } catch { /* schon beendet */ } }
  Object.assign(state, { sources: [], pages: [], images: {}, path: null, name: null, sel: null, selPages: new Set(), lastThumb: null, undo: [], redo: [], hits: [], hitIdx: -1, pending: null });
  document.body.classList.remove('has-doc', 'finding'); setTool('select'); rebuild(); setDirty(false);
}
async function confirmDiscard(msg) {
  if (!state.dirty) return true;
  const r = await modal('Änderungen verwerfen?', `<p style="margin:0">${esc(msg)}</p>`, [{ label: 'Abbrechen', value: null }, { label: 'Verwerfen', value: 'ok', pri: true }]);
  return r === 'ok';
}
async function getText(p) { const s = srcOf(p); return (s.text[p.idx] ||= await prox(p).getTextContent()); }

/* ---------- Seiten aufbauen & rendern ---------- */
const io = new IntersectionObserver((ents) => {
  for (const en of ents) {
    const p = pageById(en.target.dataset.id); if (!p) continue;
    if (en.isIntersecting) { if (!en.target.dataset.done) renderPage(p); }
    else if (en.target.dataset.done && !state.printing) unrender(en.target);
  }
}, { root: viewEl, rootMargin: '900px 0px' });
const tio = new IntersectionObserver((ents) => {
  for (const en of ents) if (en.isIntersecting && !en.target.dataset.done) { en.target.dataset.done = '1'; renderThumb(en.target); }
}, { root: thumbsEl, rootMargin: '400px 0px' });

function sizePage(p, el) {
  const vp = viewport(p);
  el.style.width = vp.width + 'px'; el.style.height = vp.height + 'px';
  for (const k of ['--scale-factor', '--total-scale-factor']) el.style.setProperty(k, state.scale);
  el.style.setProperty('--user-unit', 1); el.style.setProperty('--scale-round-x', '1px'); el.style.setProperty('--scale-round-y', '1px');
  el.style.setProperty('--pw', vp.width / state.scale + 'pt'); el.style.setProperty('--ph', vp.height / state.scale + 'pt');
}
function rebuild(keepScroll) {
  const st = viewEl.scrollTop, sl = viewEl.scrollLeft;
  commitEditor(); io.disconnect(); pagesEl.innerHTML = ''; els.clear();
  for (const p of state.pages) {
    const el = document.createElement('div'); el.className = 'page'; el.dataset.id = p.id;
    el.innerHTML = '<canvas></canvas><div class="textLayer"></div><div class="annotationLayer"></div><svg class="ov" xmlns="http://www.w3.org/2000/svg"></svg>';
    sizePage(p, el); pagesEl.append(el); els.set(p.id, el); drawOv(p); io.observe(el);
  }
  buildThumbs(); updateUi();
  if (keepScroll) { viewEl.scrollTop = st; viewEl.scrollLeft = sl; }
}
function unrender(el) {
  delete el.dataset.done; tokens.set(el.dataset.id, (tokens.get(el.dataset.id) || 0) + 1);
  const c = el.querySelector('canvas'); c.width = c.height = 0;
  el.querySelector('.textLayer').innerHTML = ''; el.querySelector('.annotationLayer').innerHTML = '';
}
function linkServiceFor(src) {
  return {
    externalLinkEnabled: true, eventBus: null,
    getDestinationHash: () => '#', getAnchorUrl: () => '#',
    addLinkAttributes(link, url) { link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; },
    async goToDestination(dest) {
      try {
        if (typeof dest === 'string') dest = await src.pdf.getDestination(dest);
        if (!Array.isArray(dest)) return;
        const idx = typeof dest[0] === 'object' ? await src.pdf.getPageIndex(dest[0]) : dest[0];
        const p = state.pages.find((q) => q.src === src.id && q.idx === idx); if (p) scrollToPage(p);
      } catch { /* Ziel nicht auflösbar */ }
    },
    goToPage() {}, executeNamedAction() {}, executeSetOCGState() {}, setHash() {}, navigateTo() {}, cachePageRef() {},
    isPageVisible: () => true, isPageCached: () => true,
  };
}
async function renderPage(p, hiRes) {
  const el = els.get(p.id); if (!el) return;
  const tok = (tokens.get(p.id) || 0) + 1; tokens.set(p.id, tok);
  const stale = () => tokens.get(p.id) !== tok || !els.has(p.id);
  el.dataset.done = '1';
  const src = srcOf(p), proxy = prox(p), vp = viewport(p);
  let ratio = window.devicePixelRatio || 1;
  if (hiRes) ratio = Math.max(ratio, 2.2 / state.scale);
  ratio = Math.min(ratio, Math.sqrt((MOBILE ? 1.2e7 : 2.4e7) / (vp.width * vp.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width * ratio); canvas.height = Math.round(vp.height * ratio);
  try {
    await proxy.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp, transform: [ratio, 0, 0, ratio, 0, 0], annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS }).promise;
  } catch (e) { if (!stale()) console.warn('render', e); return; }
  if (stale()) return;
  el.querySelector('canvas').replaceWith(canvas);
  try {
    const tl = el.querySelector('.textLayer'); tl.innerHTML = '';
    const text = await getText(p); if (stale()) return;
    await new pdfjsLib.TextLayer({ textContentSource: text, container: tl, viewport: vp }).render();
  } catch (e) { console.warn('text layer', e); }
  if (stale()) return;
  try {
    const al = el.querySelector('.annotationLayer'); al.innerHTML = '';
    const annotations = await proxy.getAnnotations({ intent: 'display' }); if (stale()) return;
    if (annotations.length) {
      const avp = vp.clone({ dontFlip: true }), linkService = linkServiceFor(src), annotationStorage = src.pdf.annotationStorage;
      const layer = new pdfjsLib.AnnotationLayer({ div: al, page: proxy, viewport: avp, linkService, annotationStorage, accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null, structTreeLayer: null, commentManager: null });
      await layer.render({ viewport: avp, div: al, annotations, page: proxy, linkService, annotationStorage, renderForms: true, enableScripting: false, imageResourcesPath: './images/' });
    }
  } catch (e) { console.warn('annotation layer', e); }
}

/* ---------- Objekt-Ebene (SVG in PDF-Koordinaten) ---------- */
function objSvg(o, i) {
  const c = esc(o.color || '#000');
  switch (o.t) {
    case 'hl': return `<g data-i="${i}" transform="${mat(o)}"><rect width="${o.w}" height="${o.h}" fill="${c}" opacity=".38" style="mix-blend-mode:multiply"/></g>`;
    case 'rect': return `<g data-i="${i}" transform="${mat(o)}"><rect width="${o.w}" height="${o.h}" fill="${o.fill ? esc(o.fill) : 'transparent'}" stroke="${o.sw ? c : 'none'}" stroke-width="${o.sw}"/></g>`;
    case 'ellipse': return `<g data-i="${i}" transform="${mat(o)}"><ellipse cx="${o.w / 2}" cy="${o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="transparent" stroke="${c}" stroke-width="${o.sw}"/></g>`;
    case 'img': { const im = state.images[o.img]; return `<g data-i="${i}" transform="${mat(o)}"><image href="${im ? im.url : ''}" width="${o.w}" height="${o.h}" preserveAspectRatio="none"/></g>`; }
    case 'line': case 'arrow': {
      let h = `<g data-i="${i}"><line x1="${o.x1}" y1="${o.y1}" x2="${o.x2}" y2="${o.y2}" stroke="transparent" stroke-width="${Math.max(o.sw, 12)}"/><line x1="${o.x1}" y1="${o.y1}" x2="${o.x2}" y2="${o.y2}" stroke="${c}" stroke-width="${o.sw}" stroke-linecap="round"/>`;
      if (o.t === 'arrow') h += `<polygon points="${arrowHead(o).map((q) => q.join(',')).join(' ')}" fill="${c}"/>`;
      return h + '</g>';
    }
    case 'ink': { const d = 'M' + o.pts.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L'); return `<g data-i="${i}"><path d="${d}" fill="none" stroke="transparent" stroke-width="${Math.max(o.sw, 12)}"/><path d="${d}" fill="none" stroke="${c}" stroke-width="${o.sw}" stroke-linecap="round" stroke-linejoin="round"/></g>`; }
    case 'text': {
      const ts = textSize(o);
      let h = `<g data-i="${i}" transform="${mat(o)}">`;
      if (o.bg) h += `<rect y="${-0.1 * o.size}" width="${o.bw}" height="${o.bh}" fill="${esc(o.bg)}"/>`;
      h += `<rect width="${ts.w}" height="${ts.h}" fill="transparent"/><text font-family='${FONTS[o.font] || FONTS.helv}' font-size="${o.size}" fill="${c}" xml:space="preserve" style="white-space:pre">`;
      o.text.split('\n').forEach((l, n) => { h += `<tspan x="0" y="${0.8 * o.size + n * 1.2 * o.size}">${esc(l)}</tspan>`; });
      return h + '</text></g>';
    }
    case 'note': return `<g data-i="${i}" transform="matrix(1,0,0,-1,${o.x},${o.y})"><title>${esc(o.text)}</title><path d="M2 0h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-4 4v-4H2a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2z" fill="${c}" stroke="#7a5d00" stroke-width=".8"/><path d="M4 4.5h10M4 7.5h10M4 10.5h6" stroke="#7a5d00" stroke-width="1"/></g>`;
  }
  return '';
}
function drawThumbOv(p, d) {
  d = d || thumbsEl.querySelector(`.thumb[data-id="${p.id}"]`); if (!d) return;
  const svg = d.querySelector('svg.tov'); if (!svg) return;
  svg.innerHTML = p.objs.length ? `<g transform="matrix(${viewport(p, 1).transform.join(',')})">${p.objs.map((o, i) => objSvg(o, i)).join('')}</g>` : '';
}
function drawOv(p) {
  drawThumbOv(p);
  const el = els.get(p.id); if (!el) return;
  const svg = el.querySelector('svg.ov'), vp = viewport(p);
  svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
  let h = `<g transform="matrix(${vp.transform.join(',')})">`;
  p.objs.forEach((o, i) => { h += objSvg(o, i); });
  state.hits.forEach((hit, n) => { if (hit.pid === p.id) h += `<g transform="${mat(hit.b)}"><rect class="hit${n === state.hitIdx ? ' cur' : ''}" width="${hit.b.w}" height="${hit.b.h}"/></g>`; });
  svg.innerHTML = h + '</g>';
  if (state.sel && state.sel.pid === p.id) {
    const g = svg.querySelector(`[data-i="${state.sel.i}"]`), o = p.objs[state.sel.i];
    if (g && o) {
      const bb = g.getBBox(), k = 1 / state.scale;
      let s = `<rect class="selbox" x="${bb.x - 2 * k}" y="${bb.y - 2 * k}" width="${bb.width + 4 * k}" height="${bb.height + 4 * k}" stroke-width="${k}"/>`;
      if (BOX.has(o.t)) s += `<circle class="hnd" cx="${o.w}" cy="${o.h}" r="${(MOBILE ? 11 : 5.5) * k}" stroke-width="${1.2 * k}"/>`;
      g.insertAdjacentHTML('beforeend', s);
    }
  }
}
function select(p, i) {
  const old = state.sel; state.sel = p ? { pid: p.id, i } : null;
  if (old && (!p || old.pid !== p.id)) { const q = pageById(old.pid); if (q) drawOv(q); }
  if (p) {
    drawOv(p); const o = p.objs[i];
    if (o.color) $('#pColor').value = o.color;
    if (o.sw) $('#pWidth').value = String(o.sw);
    if (o.t === 'text') { $('#pSize').value = Math.round(o.size * 10) / 10; $('#pFont').value = o.font; }
  }
  updateCtx();
}
function selObj() { const p = state.sel && pageById(state.sel.pid); return p ? p.objs[state.sel.i] || null : null; }
function updateCtx() { const o = selObj(), b = document.body.classList; b.toggle('has-sel', !!o); b.toggle('sel-text', !!o && (o.t === 'text' || o.t === 'note')); }

/* ---------- Widerrufen ---------- */
const snap = () => JSON.stringify(state.pages);
function pushUndo(before) { if (before === snap()) return; state.undo.push(before); if (state.undo.length > 100) state.undo.shift(); state.redo = []; setDirty(true); }
function restore(s) { state.pages = JSON.parse(s); state.sel = null; state.selPages = new Set([...state.selPages].filter((id) => pageById(id))); rebuild(true); setDirty(true); }
function undo() { commitEditor(); if (!state.undo.length) return; state.redo.push(snap()); restore(state.undo.pop()); }
function redo() { commitEditor(); if (!state.redo.length) return; state.undo.push(snap()); restore(state.redo.pop()); }
function setDirty(d) {
  state.dirty = d;
  api.invoke('set-state', { dirty: d, title: state.name ? state.name + ' – Blattwerk' : 'Blattwerk', path: state.path || '' });
}

/* ---------- Werkzeuge ---------- */
function colorKey(tool) { return tool === 'hl' ? 'hl' : tool === 'text' || tool === 'edittext' ? 'text' : tool === 'note' ? 'note' : tool === 'ink' ? 'ink' : 'shape'; }
function setTool(t) {
  commitEditor(); state.tool = t; if (t !== 'place') state.pending = null;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  document.body.classList.toggle('drawing', t !== 'select');
  document.body.className = document.body.className.replace(/\btool-\S+/g, '').trim() + ' tool-' + t;
  if (t !== 'select') { select(null); if (t !== 'place' && t !== 'white') $('#pColor').value = state.colors[colorKey(t)]; }
  updateCtx();
}
let activeAbort = null;   // bricht die laufende Zieh-Geste ab (z. B. wenn ein zweiter Finger aufsetzt)
function drag(e, onMove, onUp, onAbort) {
  const mine = (ev) => ev.pointerId === undefined || e.pointerId === undefined || ev.pointerId === e.pointerId;
  const off = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); activeAbort = null; };
  const move = (ev) => { if (mine(ev)) onMove(ev); };
  const up = (ev) => { if (!mine(ev)) return; off(); onUp && onUp(ev); };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  activeAbort = () => { off(); onAbort && onAbort(); };
}
function shifted(b, dx, dy) {
  if (b.t === 'line' || b.t === 'arrow') { b.x1 += dx; b.x2 += dx; b.y1 += dy; b.y2 += dy; }
  else if (b.t === 'ink') b.pts = b.pts.map((q) => [q[0] + dx, q[1] + dy]);
  else { b.x += dx; b.y += dy; }
  return b;
}
function resized(b, dx, dy) {
  const { R, D } = dirs(b.r), lx = dx * R[0] + dy * R[1], ly = dx * D[0] + dy * D[1];
  if (b.t === 'img') { const f = Math.max(0.05, Math.max((b.w + lx) / b.w, (b.h + ly) / b.h)); b.w *= f; b.h *= f; }
  else { b.w = Math.max(4, b.w + lx); b.h = Math.max(4, b.h + ly); }
  return b;
}
function boxFrom(P0, P1, r) {
  const { R, D } = dirs(r), dx = P1[0] - P0[0], dy = P1[1] - P0[1], lx = dx * R[0] + dy * R[1], ly = dx * D[0] + dy * D[1];
  const ax = Math.min(lx, 0), ay = Math.min(ly, 0);
  return { x: P0[0] + ax * R[0] + ay * D[0], y: P0[1] + ax * R[1] + ay * D[1], w: Math.abs(lx), h: Math.abs(ly), r };
}
pagesEl.addEventListener('pointerdown', (e) => {
  const svg = e.target.closest && e.target.closest('svg.ov');
  if (!svg || e.button !== 0) { if (state.sel && state.tool === 'select' && !(e.target.closest && e.target.closest('#editor'))) select(null); return; }
  if (activeAbort) { activeAbort(); e.preventDefault(); return; }   // zweiter Finger: Geste abbrechen
  const p = pageById(svg.parentElement.dataset.id); if (!p) return;
  const vp = viewport(p), vr = vrot(p), tool = state.tool, touch = e.pointerType === 'touch';
  const pt = (ev) => { const r = svg.getBoundingClientRect(); return vp.convertToPdfPoint(ev.clientX - r.left, ev.clientY - r.top); };
  const P0 = pt(e);
  if (state.edit) { commitEditor(); if (tool === 'text' || tool === 'edittext' || tool === 'note') { e.preventDefault(); return; } }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (tool === 'select') {
    const hnd = e.target.closest('.hnd'), g = e.target.closest('[data-i]');
    if (!hnd && !g) return select(null);
    e.preventDefault();
    const i = hnd ? state.sel.i : +g.dataset.i; if (!hnd) select(p, i);
    const o = p.objs[i], orig = JSON.stringify(o), before = snap(); let moved = false;
    drag(e, (ev) => {
      const P = pt(ev), dx = P[0] - P0[0], dy = P[1] - P0[1];
      if (!moved && Math.hypot(dx, dy) * state.scale < 3) return; moved = true;
      p.objs[i] = hnd ? resized(JSON.parse(orig), dx, dy) : shifted(JSON.parse(orig), dx, dy); drawOv(p);
    }, () => moved && pushUndo(before), () => { p.objs[i] = JSON.parse(orig); drawOv(p); });
    return;
  }
  e.preventDefault();
  const before = snap(), color = $('#pColor').value, sw = +$('#pWidth').value;
  const add = (o) => { p.objs.push(o); return p.objs.length - 1; };
  const drop = (i) => () => { p.objs.splice(i, 1); drawOv(p); };
  // Antippen: mit dem Finger erst beim Loslassen auslösen, damit Zwei-Finger-Gesten nichts anlegen
  const tap = (fn) => { if (!touch) return fn(); let ok = true; drag(e, (ev) => { if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 12) ok = false; }, (ev) => { if (ok && ev.type === 'pointerup') fn(); }); };
  if (tool === 'hl' || tool === 'rect' || tool === 'ellipse' || tool === 'white') {
    const base = tool === 'hl' ? { t: 'hl', color } : tool === 'white' ? { t: 'rect', color: '#ffffff', fill: '#ffffff', sw: 0 } : { t: tool, color, sw };
    const i = add({ ...base, ...boxFrom(P0, P0, vr) });
    drag(e, (ev) => { Object.assign(p.objs[i], boxFrom(P0, pt(ev), vr)); drawOv(p); }, () => {
      if (p.objs[i].w < 3 || p.objs[i].h < 3) { p.objs.splice(i, 1); drawOv(p); } else pushUndo(before);
    }, drop(i));
  } else if (tool === 'line' || tool === 'arrow') {
    const i = add({ t: tool, color, sw, x1: P0[0], y1: P0[1], x2: P0[0], y2: P0[1] });
    drag(e, (ev) => { const P = pt(ev); p.objs[i].x2 = P[0]; p.objs[i].y2 = P[1]; drawOv(p); }, () => {
      const o = p.objs[i]; if (Math.hypot(o.x2 - o.x1, o.y2 - o.y1) < 3) { p.objs.splice(i, 1); drawOv(p); } else pushUndo(before);
    }, drop(i));
  } else if (tool === 'ink') {
    const i = add({ t: 'ink', color, sw, pts: [P0, P0] });
    drag(e, (ev) => { p.objs[i].pts.push(pt(ev)); drawOv(p); }, () => pushUndo(before), drop(i));
  } else if (tool === 'text') {
    tap(() => {
      const size = +$('#pSize').value || 12, o = { t: 'text', r: vr, x: 0, y: 0, text: '', size, color, font: $('#pFont').value };
      const { D } = dirs(vr); o.x = P0[0] - 0.8 * size * D[0]; o.y = P0[1] - 0.8 * size * D[1];
      openEditor(p, add(o), before);
    });
  } else if (tool === 'note') {
    tap(() => openEditor(p, add({ t: 'note', x: P0[0], y: P0[1], text: '', color }), before));
  } else if (tool === 'place' && state.pending) {
    tap(() => {
      if (!state.pending) return;
      const { img, w, h } = state.pending, { R, D } = dirs(vr);
      const i = add({ t: 'img', img, r: vr, w, h, x: P0[0] - (w / 2) * R[0] - (h / 2) * D[0], y: P0[1] - (w / 2) * R[1] - (h / 2) * D[1] });
      pushUndo(before); setTool('select'); select(p, i);
    });
  } else if (tool === 'edittext') {
    tap(() => editExistingText(p, P0, svg, e, before));
  }
});
pagesEl.addEventListener('mousedown', (e) => { if (e.target.closest && e.target.closest('svg.ov')) e.preventDefault(); });
pagesEl.addEventListener('dblclick', (e) => {
  if (state.tool !== 'select') return;
  const g = e.target.closest && e.target.closest('svg.ov [data-i]'); if (!g) return;
  const p = pageById(g.closest('.page').dataset.id), o = p.objs[+g.dataset.i];
  if (o && (o.t === 'text' || o.t === 'note')) openEditor(p, +g.dataset.i, snap());
});

/* Vorhandenen Text ersetzen: Original abdecken und neuen Text darüber setzen */
async function editExistingText(p, P, svg, e, before) {
  const hitObj = e.target.closest('[data-i]');
  if (hitObj) { const o = p.objs[+hitObj.dataset.i]; if (o && o.t === 'text') return openEditor(p, +hitObj.dataset.i, before); }
  const tc = await getText(p);
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const tr = it.transform, r = Math.atan2(tr[1], tr[0]) * 180 / Math.PI, fs = Math.hypot(tr[2], tr[3]) || it.height || 10;
    const { R, D } = dirs(r), dx = P[0] - tr[4], dy = P[1] - tr[5], lx = dx * R[0] + dy * R[1], ly = dx * D[0] + dy * D[1];
    if (lx < 0 || lx > it.width || ly < -fs || ly > fs * 0.3) continue;
    const fam = ((tc.styles[it.fontName] || {}).fontFamily || '').toLowerCase();
    const o = { t: 'text', r: Math.round(r * 100) / 100, x: tr[4] - 0.8 * fs * D[0], y: tr[5] - 0.8 * fs * D[1], text: it.str, size: Math.round(fs * 100) / 100, color: '#000000', font: /mono|courier/.test(fam) ? 'cour' : /sans/.test(fam) ? 'helv' : /serif|times/.test(fam) ? 'times' : 'helv', bg: '#ffffff', bw: it.width + 1, bh: fs * 1.32 };
    try { // Hintergrund- und Textfarbe aus dem gerenderten Bild schätzen
      const cv = els.get(p.id).querySelector('canvas'), vp = viewport(p), k = cv.width / vp.width, ctx = cv.getContext('2d');
      const px = (lx2, ly2) => { const q = local(o, lx2, ly2), v = vp.convertToViewportPoint(q[0], q[1]); return ctx.getImageData(Math.round(v[0] * k), Math.round(v[1] * k), 1, 1).data; };
      const hex = (d) => '#' + [d[0], d[1], d[2]].map((n) => n.toString(16).padStart(2, '0')).join('');
      const bg = px(-2, -0.05 * fs); if (bg[3] > 0) o.bg = hex(bg);
      let best = null, bd = 60;
      for (let a = 0.02; a < 0.98; a += 0.02) for (const b of [0.35, 0.5, 0.65]) { const d = px(it.width * a, fs * b); const dist = Math.abs(d[0] - bg[0]) + Math.abs(d[1] - bg[1]) + Math.abs(d[2] - bg[2]); if (dist > bd) { bd = dist; best = d; } }
      if (best) o.color = hex(best);
    } catch { /* Schätzung optional */ }
    p.objs.push(o); drawOv(p);
    return openEditor(p, p.objs.length - 1, before);
  }
  toast('Hier wurde kein bearbeitbarer Text gefunden (z. B. gescannte Seite).');
}

/* ---------- Texteingabe ---------- */
function openEditor(p, i, before) {
  commitEditor();
  const o = p.objs[i], el = els.get(p.id), vp = viewport(p), v = vp.convertToViewportPoint(o.x, o.y);
  const ta = document.createElement('textarea'); ta.id = 'editor'; ta.value = o.text; ta.spellcheck = false;
  if (o.t === 'text') {
    const fs = o.size * state.scale;
    ta.style.font = `${fs}px ${FONTS[o.font] || FONTS.helv}`; ta.style.lineHeight = '1.2'; ta.style.color = o.color;
    ta.style.left = v[0] - 3 + 'px'; ta.style.top = v[1] - 1 - 0.06 * fs + 'px';
    const rot = vrot(p) - o.r; if (Math.abs(rot) > 0.01) ta.style.transform = `rotate(${rot}deg)`;
    const fit = () => { ta.style.width = '10px'; ta.style.height = '10px'; ta.style.width = Math.max(ta.scrollWidth + fs, 40) + 'px'; ta.style.height = Math.max(ta.scrollHeight, fs * 1.2) + 2 + 'px'; };
    ta.addEventListener('input', fit); setTimeout(fit);
  } else {
    ta.style.cssText = `left:${Math.max(4, Math.min(v[0] + 20 * state.scale, el.clientWidth - 236))}px;top:${v[1] - 18 * state.scale}px;width:230px;height:100px;font:13px -apple-system,'Segoe UI',sans-serif;white-space:pre-wrap;padding:6px;background:#fff8c4;overflow:auto`;
    ta.placeholder = 'Notiz …';
  }
  ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); commitEditor(); } });
  ta.addEventListener('blur', () => setTimeout(() => { if (state.edit && state.edit.ta === ta) commitEditor(); }, 0));
  ta.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.append(ta); state.edit = { pid: p.id, i, ta, before };
  select(null); ta.focus(); ta.select();
}
function commitEditor() {
  if (!state.edit) return;
  const { pid, i, ta, before } = state.edit; state.edit = null;
  const p = pageById(pid), o = p && p.objs[i]; ta.remove(); if (!o) return;
  const v = ta.value.replace(/\s+$/, '');
  if (v === '' && !o.bg) p.objs.splice(i, 1); else o.text = v;
  pushUndo(before); drawOv(p);
}

/* ---------- Eigenschaften ---------- */
function applyProp(fn) {
  if (!state.sel) return; const p = pageById(state.sel.pid), o = p && p.objs[state.sel.i]; if (!o) return;
  const before = snap(); fn(o); pushUndo(before); drawOv(p);
}
$('#pColor').addEventListener('input', (e) => { const v = e.target.value; if (state.tool !== 'select') state.colors[colorKey(state.tool)] = v; applyProp((o) => { if (o.t !== 'img' && !(o.t === 'rect' && o.fill)) o.color = v; }); });
$('#pWidth').addEventListener('change', (e) => applyProp((o) => { if (o.sw) o.sw = +e.target.value; }));
$('#pSize').addEventListener('change', (e) => applyProp((o) => { if (o.t === 'text') o.size = Math.min(144, Math.max(4, +e.target.value || 12)); }));
$('#pFont').addEventListener('change', (e) => applyProp((o) => { if (o.t === 'text') o.font = e.target.value; }));

/* ---------- Miniaturen & Seitenverwaltung ---------- */
function buildThumbs() {
  tio.disconnect(); thumbsEl.innerHTML = '';
  state.pages.forEach((p, n) => {
    const d = document.createElement('div'); d.className = 'thumb' + (state.selPages.has(p.id) ? ' sel' : ''); d.dataset.id = p.id; d.draggable = !MOBILE;
    const vp = viewport(p, 1), s = Math.min(120 / vp.width, 160 / vp.height);
    const W = Math.round(vp.width * s), H = Math.round(vp.height * s);
    d.innerHTML = `<div class="tw" style="width:${W}px;height:${H}px"><canvas style="width:${W}px;height:${H}px"></canvas><svg class="tov" viewBox="0 0 ${vp.width} ${vp.height}" xmlns="http://www.w3.org/2000/svg"></svg></div><span>${n + 1}</span>${MOBILE ? '<i class="chk"></i>' : ''}`;
    thumbsEl.append(d); tio.observe(d); drawThumbOv(p, d);
  });
}
async function renderThumb(d) {
  const p = pageById(d.dataset.id); if (!p) return;
  const vp1 = viewport(p, 1), s = Math.min(120 / vp1.width, 160 / vp1.height) * Math.min(2, window.devicePixelRatio || 1), vp = viewport(p, s);
  const c = d.querySelector('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  try { await prox(p).render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp, intent: 'print' }).promise; } catch { /* Miniatur optional */ }
}
function markThumbs() { thumbsEl.querySelectorAll('.thumb').forEach((d) => d.classList.toggle('sel', state.selPages.has(d.dataset.id))); }
thumbsEl.addEventListener('click', (e) => {
  const d = e.target.closest('.thumb'); if (!d) { state.selPages.clear(); return markThumbs(); }
  const id = d.dataset.id, ids = state.pages.map((p) => p.id);
  if (e.target.closest('.chk')) { state.selPages.has(id) ? state.selPages.delete(id) : state.selPages.add(id); state.lastThumb = id; return markThumbs(); }
  if (MOBILE && !e.shiftKey && !e.metaKey && !e.ctrlKey && window.matchMedia('(max-width: 759px)').matches) document.body.classList.remove('drawer-open');
  if (e.shiftKey && state.lastThumb && ids.includes(state.lastThumb)) { const a = ids.indexOf(state.lastThumb), b = ids.indexOf(id); state.selPages = new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1)); }
  else if (e.metaKey || e.ctrlKey) { state.selPages.has(id) ? state.selPages.delete(id) : state.selPages.add(id); state.lastThumb = id; }
  else { state.selPages = new Set([id]); state.lastThumb = id; scrollToPage(pageById(id)); }
  markThumbs();
});
thumbsEl.addEventListener('dragstart', (e) => {
  const d = e.target.closest('.thumb'); if (!d) return;
  if (!state.selPages.has(d.dataset.id)) { state.selPages = new Set([d.dataset.id]); markThumbs(); }
  e.dataTransfer.setData('text/x-blattwerk', '1'); e.dataTransfer.effectAllowed = 'move';
});
const clearDrop = () => thumbsEl.querySelectorAll('.drop').forEach((d) => d.classList.remove('drop'));
thumbsEl.addEventListener('dragover', (e) => {
  if (![...e.dataTransfer.types].includes('text/x-blattwerk')) return;
  e.preventDefault(); e.stopPropagation(); clearDrop(); const d = e.target.closest('.thumb'); if (d) d.classList.add('drop');
});
thumbsEl.addEventListener('dragleave', clearDrop);
thumbsEl.addEventListener('drop', (e) => {
  if (![...e.dataTransfer.types].includes('text/x-blattwerk')) return;
  e.preventDefault(); e.stopPropagation(); clearDrop();
  const d = e.target.closest('.thumb'), before = snap();
  const moving = state.pages.filter((p) => state.selPages.has(p.id)), rest = state.pages.filter((p) => !state.selPages.has(p.id));
  let at = rest.length;
  if (d) { if (state.selPages.has(d.dataset.id)) return; at = rest.findIndex((p) => p.id === d.dataset.id); }
  rest.splice(at, 0, ...moving); state.pages = rest; pushUndo(before); state.sel = null; rebuild(true);
});
function targetPages() { return state.selPages.size ? state.pages.filter((p) => state.selPages.has(p.id)) : [currentPage()].filter(Boolean); }
function rotatePages(deg) { const t = targetPages(); if (!t.length) return; const before = snap(); t.forEach((p) => (p.rot = (((p.rot + deg) % 360) + 360) % 360)); pushUndo(before); state.sel = null; rebuild(true); }
function deletePages() {
  const t = targetPages(); if (!t.length) return;
  if (t.length >= state.pages.length) return toast('Mindestens eine Seite muss im Dokument bleiben.');
  const before = snap(); state.pages = state.pages.filter((p) => !t.includes(p)); state.selPages.clear(); pushUndo(before); state.sel = null; rebuild(true);
}
function movePages(dir) {
  const t = targetPages(); if (!t.length) return; const before = snap(), arr = state.pages;
  const order = dir < 0 ? arr.slice() : arr.slice().reverse();
  for (const p of order) { if (!t.includes(p)) continue; const i = arr.indexOf(p), j = i + dir; if (j < 0 || j >= arr.length || t.includes(arr[j])) continue; [arr[i], arr[j]] = [arr[j], arr[i]]; }
  state.selPages = new Set(t.map((p) => p.id)); pushUndo(before); state.sel = null; rebuild(true); scrollToPage(t[0]);
}
async function insertPdf() {
  if (!state.pages.length) return cmd('open');
  const doc = await api.invoke('open-dialog', 'pdf'); if (!doc) return; if (doc.error) return toast(doc.error);
  try {
    const src = await addSource(new Uint8Array(doc.data)), before = snap(), t = targetPages();
    const at = t.length ? state.pages.indexOf(t[t.length - 1]) + 1 : state.pages.length;
    const np = src.proxies.map((_, i) => mkPage(src, i)); state.pages.splice(at, 0, ...np);
    state.selPages = new Set(np.map((p) => p.id)); pushUndo(before); rebuild(true); scrollToPage(np[0]);
    toast(`${np.length} Seite(n) aus „${doc.name}“ eingefügt.`);
  } catch (e) { toast('PDF konnte nicht eingefügt werden: ' + (e.message || e), 6000); }
}
async function insertBlank() {
  if (!state.pages.length) return;
  const cur = currentPage(), vp = viewport(cur, 1), d = await PDFDocument.create(); d.addPage([vp.width, vp.height]);
  const src = await addSource(await d.save()), before = snap(), np = mkPage(src, 0);
  state.pages.splice(state.pages.indexOf(cur) + 1, 0, np); pushUndo(before); rebuild(true); scrollToPage(np);
}
async function extractPages() {
  const t = state.pages.filter((p) => state.selPages.has(p.id));
  if (!t.length) return toast('Wähle zuerst in der Seitenleiste die Seiten aus, die exportiert werden sollen.');
  try {
    const bytes = await buildPdf(t), base = (state.name || 'Dokument.pdf').replace(/\.pdf$/i, '');
    if (MOBILE) { const r = await api.invoke('export', { name: `${base} – Auszug.pdf`, bytes, mode: 'save' }); if (r.ok) toast(`${t.length} Seite(n) exportiert: ${r.where}`, 6000); else if (!r.cancelled) toast('Export fehlgeschlagen: ' + r.error, 6000); return; }
    const path = await api.invoke('save-dialog', `${base} – Auszug.pdf`); if (!path) return;
    const r = await api.invoke('write-file', path, bytes); toast(r.ok ? `${t.length} Seite(n) exportiert.` : 'Export fehlgeschlagen: ' + r.error, 5000);
  } catch (e) { toast('Export fehlgeschlagen: ' + (e.message || e), 6000); }
}

/* ---------- Navigation, Zoom, Suche ---------- */
function currentPage() {
  const mid = viewEl.getBoundingClientRect().top + viewEl.clientHeight / 2; let best = state.pages[0], bd = Infinity;
  for (const p of state.pages) { const el = els.get(p.id); if (!el) continue; const r = el.getBoundingClientRect(); const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0; if (d < bd) { bd = d; best = p; } }
  return best;
}
function scrollToPage(p, yPx = 0) { const el = els.get(p.id); if (el) viewEl.scrollTop = el.offsetTop - 10 + yPx; }
function setScale(s) {
  s = Math.min(6, Math.max(0.2, s)); if (!state.pages.length || Math.abs(s - state.scale) < 1e-4) return;
  const cur = currentPage(), el = els.get(cur.id), frac = el ? (viewEl.scrollTop - el.offsetTop) / el.offsetHeight : 0;
  state.scale = s; rebuild(); const ne = els.get(cur.id); if (ne) viewEl.scrollTop = ne.offsetTop + frac * ne.offsetHeight;
}
function fitWidth() { const p = currentPage(); if (p) setScale((viewEl.clientWidth - PAD) / viewport(p, 1).width); }
function updateUi() {
  $('#zoomLbl').textContent = Math.round(state.scale * 100) + ' %';
  $('#pageCnt').textContent = '/ ' + state.pages.length; $('#pageNo').max = state.pages.length || 1;
  const cur = currentPage(); if (cur && document.activeElement !== $('#pageNo')) $('#pageNo').value = state.pages.indexOf(cur) + 1;
}
let raf = 0; viewEl.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; updateUi(); }); });
$('#pageNo').addEventListener('change', (e) => { const p = state.pages[Math.min(state.pages.length, Math.max(1, +e.target.value || 1)) - 1]; if (p) scrollToPage(p); e.target.blur(); });
viewEl.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); setScale(state.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); } }, { passive: false });

async function runFind(q) {
  q = q.trim().toLowerCase(); const old = new Set(state.hits.map((h) => h.pid)); state.hits = []; state.hitIdx = -1;
  if (q) for (const p of state.pages) {
    const tc = await getText(p);
    for (const it of tc.items) {
      if (!it.str) continue; const s = it.str.toLowerCase(); let k = -1;
      while ((k = s.indexOf(q, k + 1)) >= 0) {
        const tr = it.transform, r = Math.atan2(tr[1], tr[0]) * 180 / Math.PI, fs = Math.hypot(tr[2], tr[3]) || it.height || 10, cw = it.width / it.str.length;
        const b = { r, x: tr[4], y: tr[5], w: cw * q.length, h: fs * 1.25 }; [b.x, b.y] = local(b, cw * k, -fs * 0.95);
        state.hits.push({ pid: p.id, b });
      }
    }
  }
  state.hits.forEach((h) => old.add(h.pid)); old.forEach((id) => { const p = pageById(id); if (p) drawOv(p); });
  if (state.hits.length) gotoHit(0); else $('#findLbl').textContent = q ? 'Keine Treffer' : '';
}
function gotoHit(n) {
  if (!state.hits.length) return; const prev = state.hits[state.hitIdx];
  state.hitIdx = ((n % state.hits.length) + state.hits.length) % state.hits.length;
  const h = state.hits[state.hitIdx], p = pageById(h.pid); if (prev) { const q = pageById(prev.pid); if (q) drawOv(q); } drawOv(p);
  scrollToPage(p, viewport(p).convertToViewportPoint(h.b.x, h.b.y)[1] - viewEl.clientHeight / 3);
  $('#findLbl').textContent = `${state.hitIdx + 1} von ${state.hits.length}`;
}
let lastQ = '';
$('#find').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { doFind(e.shiftKey ? -1 : 1); if (MOBILE) e.target.blur(); }
  else if (e.key === 'Escape') { e.target.value = ''; lastQ = ''; runFind(''); e.target.blur(); }
});
$('#find').addEventListener('search', (e) => { if (!e.target.value) { lastQ = ''; runFind(''); } });

/* ---------- Bilder & Unterschrift ---------- */
function loadImg(url) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Bild konnte nicht gelesen werden')); im.src = url; }); }
async function registerImage(url) {
  const im = await loadImg(url), head = (url.split(',')[1] || '').slice(0, 8);
  let mime = head.startsWith('/9j/') ? 'image/jpeg' : head.startsWith('iVBORw0K') ? 'image/png' : null;   // am Inhalt erkennen, nicht an der Endung
  if (mime) url = `data:${mime};base64,${url.split(',')[1]}`;
  else { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); url = c.toDataURL('image/png'); mime = 'image/png'; }
  const id = 'i' + state.uid++; state.images[id] = { url, mime, w: im.naturalWidth, h: im.naturalHeight }; return id;
}
function startPlacing(id, maxW) {
  const im = state.images[id], w = Math.min(maxW, im.w * 0.75), h = (w * im.h) / im.w;
  setTool('place'); state.pending = { img: id, w, h }; toast(MOBILE ? 'Tippe auf die Stelle der Seite, an der es eingefügt werden soll.' : 'Klicke auf die Stelle der Seite, an der es eingefügt werden soll.');
}
const toDataUrl = (data, name) => { const ext = (name.split('.').pop() || '').toLowerCase(), mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[ext] || 'image/png'; let s = ''; const u = new Uint8Array(data); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return `data:${mime};base64,${btoa(s)}`; };
async function insertImage() {
  if (!state.pages.length) return; const f = await api.invoke('open-dialog', 'image'); if (!f) return;
  try { startPlacing(await registerImage(toDataUrl(f.data, f.name)), 260); } catch (e) { toast(e.message); }
}
async function signature() {
  if (!state.pages.length) return;
  let saved = null; try { saved = localStorage.getItem('bw-signature'); } catch { /* ohne Speicher */ }
  let drawn = false, cv, ctx;
  const btns = [
    { label: 'Bild laden …', action: async (done) => { const f = await api.invoke('open-dialog', 'image'); if (f) done(toDataUrl(f.data, f.name)); } },
    { label: 'Leeren', action: () => { ctx.clearRect(0, 0, cv.width, cv.height); drawn = false; } },
    { label: 'Abbrechen', value: null },
    { label: 'Einfügen', pri: true, action: (done) => { if (!drawn) return; done(trim(cv)); } },
  ];
  if (saved) btns.unshift({ label: 'Letzte verwenden', value: saved });
  const url = await modal('Unterschrift', '<canvas id="sigPad" width="1120" height="400" style="width:560px;height:200px"></canvas><p style="color:var(--mute);margin:8px 0 0">' + (MOBILE ? 'Mit dem Finger unterschreiben.' : 'Mit Maus oder Trackpad unterschreiben.') + '</p>', btns, () => {
    cv = $('#sigPad'); ctx = cv.getContext('2d'); ctx.lineWidth = 5; ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = '#10204a';
    let last = null; const pos = (e) => { const r = cv.getBoundingClientRect(), k = cv.width / r.width; return [(e.clientX - r.left) * k, (e.clientY - r.top) * k]; };
    cv.onpointerdown = (e) => { cv.setPointerCapture(e.pointerId); last = pos(e); drawn = true; ctx.beginPath(); ctx.arc(last[0], last[1], 2.5, 0, 7); ctx.fillStyle = '#10204a'; ctx.fill(); };
    cv.onpointermove = (e) => { if (!last) return; const q = pos(e); ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); last = q; };
    cv.onpointerup = cv.onpointercancel = () => (last = null);
  });
  if (!url) return;
  try { const id = await registerImage(url); try { localStorage.setItem('bw-signature', state.images[id].url); } catch { /* optional */ } startPlacing(id, 170); } catch (e) { toast(e.message); }
}
function trim(cv) {
  const { width: W, height: H } = cv, d = cv.getContext('2d').getImageData(0, 0, W, H).data; let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const c = document.createElement('canvas'); c.width = x1 - x0 + 1; c.height = y1 - y0 + 1; c.getContext('2d').drawImage(cv, x0, y0, c.width, c.height, 0, 0, c.width, c.height); return c.toDataURL('image/png');
}

/* ---------- PDF schreiben ---------- */
const hexRgb = (h) => { const n = parseInt(String(h || '#000').slice(1), 16) || 0; return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const b64bytes = (url) => Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
function collectGarbage(doc) {
  const ctx = doc.context, seen = new Set(), stack = Object.values(ctx.trailerInfo).filter(Boolean);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) { if (seen.has(o.tag)) continue; seen.add(o.tag); const t = ctx.lookup(o); if (t) stack.push(t); }
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
    else if (o instanceof PDFStream) stack.push(o.dict);
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) ctx.delete(ref);
}
const isCover = (o) => (o.t === 'rect' && o.fill && !o.sw) || (o.t === 'text' && o.bg);
// Seite als Bild: alles Darunterliegende (Text, Bilder, Formularwerte) ist danach wirklich weg
async function rasterPage(p, dpi = 200) {
  const proxy = prox(p), vp = proxy.getViewport({ scale: dpi / 72, rotation: 0 });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await proxy.render({ canvas: c, canvasContext: ctx, viewport: vp, intent: 'print', annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE }).promise;
  for (const o of p.objs) {  // Abdeckungen direkt ins Bild malen
    if (!isCover(o)) continue;
    const corners = o.t === 'rect' ? [[0, 0], [o.w, 0], [o.w, o.h], [0, o.h]] : [[0, -0.1 * o.size], [o.bw, -0.1 * o.size], [o.bw, -0.1 * o.size + o.bh], [0, -0.1 * o.size + o.bh]];
    ctx.beginPath();
    corners.forEach(([lx, ly], k) => { const q = local(o, lx, ly), v = vp.convertToViewportPoint(q[0], q[1]); k ? ctx.lineTo(v[0], v[1]) : ctx.moveTo(v[0], v[1]); });
    ctx.closePath(); ctx.fillStyle = o.t === 'rect' ? o.fill : o.bg; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = ctx.fillStyle; ctx.stroke();  // Kanten ohne Lichtspalt
  }
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), view: proxy.view };
}
async function buildPdf(pages, opts = {}) {
  const flatten = opts.flatten || new Set();
  const used = [...new Set(pages.map((p) => p.src))].map((id) => state.sources.find((s) => s.id === id));
  if (used.some((s) => s.enc)) throw new Error('Passwortgeschützte PDFs können angezeigt, aber nicht gesichert werden.');
  const libs = {};
  for (const s of used) {
    let bytes = s.bytes; if (s.pdf.annotationStorage.size) { try { bytes = await s.pdf.saveDocument(); } catch (e) { console.warn('saveDocument', e); } }
    try { libs[s.id] = await PDFDocument.load(bytes, { updateMetadata: false }); }
    catch (e) { if (/encrypt/i.test(String(e))) throw new Error('Dieses PDF ist verschlüsselt und kann nicht gesichert werden.'); libs[s.id] = await PDFDocument.load(s.bytes, { updateMetadata: false }); }
  }
  const baseId = pages[0].src, out = libs[baseId], basePages = out.getPages(), outPages = [];
  const foreign = pages.filter((p) => p.src !== baseId), copied = new Map();
  for (const s of used) {
    if (s.id === baseId) continue; const mine = foreign.filter((p) => p.src === s.id);
    const cp = await out.copyPages(libs[s.id], mine.map((p) => p.idx)); mine.forEach((p, k) => copied.set(p.id, cp[k]));
  }
  for (const p of pages) outPages.push(p.src === baseId ? basePages[p.idx] : copied.get(p.id));
  const dropped = basePages.some((bp) => !outPages.includes(bp));
  for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  outPages.forEach((pg) => out.addPage(pg));

  const fonts = {}, imgs = {};
  const font = async (k) => (fonts[k] ||= await out.embedFont({ helv: StandardFonts.Helvetica, times: StandardFonts.TimesRoman, cour: StandardFonts.Courier }[k] || StandardFonts.Helvetica));
  const image = async (id) => { if (!imgs[id]) { const im = state.images[id], b = b64bytes(im.url); imgs[id] = im.mime === 'image/jpeg' ? await out.embedJpg(b) : await out.embedPng(b); } return imgs[id]; };
  const clean = (f, s) => [...s.replace(/\t/g, '    ')].map((ch) => { try { f.encodeText(ch); return ch; } catch { return '?'; } }).join('');

  if (flatten.size) {
    const form = out.getForm();
    for (let n = 0; n < pages.length; n++) {
      const p = pages[n], pg = outPages[n]; if (!flatten.has(p.id)) continue;
      for (const f of form.getFields()) { // Formularfelder dieser Seite samt Inhalt entfernen
        if (f.acroField.getWidgets().some((w) => w.P() === pg.ref || (pg.node.Annots() && pg.node.Annots().asArray().some((r) => out.context.lookup(r) === w.dict)))) { try { form.removeField(f); } catch (e) { console.warn('removeField', e); } }
      }
      const { bytes, view } = await rasterPage(p), im = await out.embedJpg(bytes);
      for (const k of ['Contents', 'Annots', 'Resources', 'Group', 'Thumb', 'PieceInfo', 'StructParents']) pg.node.delete(PDFName.of(k));
      pg.node.set(PDFName.of('Resources'), out.context.obj({ XObject: {}, Font: {}, ExtGState: {} }));
      pg.contentStream = undefined; pg.contentStreamRef = undefined; // pdf-lib: neuen Inhaltsstrom anlegen
      pg.setMediaBox(view[0], view[1], view[2] - view[0], view[3] - view[1]);
      pg.setCropBox(view[0], view[1], view[2] - view[0], view[3] - view[1]);
      pg.drawImage(im, { x: view[0], y: view[1], width: view[2] - view[0], height: view[3] - view[1] });
    }
  }
  for (let n = 0; n < pages.length; n++) {
    const p = pages[n], pg = outPages[n];
    if (p.rot) pg.setRotation(degrees((((pg.getRotation().angle + p.rot) % 360) + 360) % 360));
    for (const o of p.objs) {
      if (flatten.has(p.id) && isCover(o) && o.t === 'rect') continue;
      const color = hexRgb(o.color), rotate = degrees(o.r || 0);
      if (o.t === 'hl' || o.t === 'rect') {
        const [x, y] = local(o, 0, o.h);
        if (o.t === 'hl') pg.drawRectangle({ x, y, width: o.w, height: o.h, rotate, color, opacity: 0.38, blendMode: BlendMode.Multiply });
        else pg.drawRectangle({ x, y, width: o.w, height: o.h, rotate, color: o.fill ? hexRgb(o.fill) : undefined, borderColor: o.sw ? color : undefined, borderWidth: o.sw || 0 });
      } else if (o.t === 'ellipse') {
        const [x, y] = local(o, o.w / 2, o.h / 2); pg.drawEllipse({ x, y, xScale: o.w / 2, yScale: o.h / 2, rotate, borderColor: color, borderWidth: o.sw });
      } else if (o.t === 'img') {
        const [x, y] = local(o, 0, o.h); pg.drawImage(await image(o.img), { x, y, width: o.w, height: o.h, rotate });
      } else if (o.t === 'line' || o.t === 'arrow') {
        pg.drawLine({ start: { x: o.x1, y: o.y1 }, end: { x: o.x2, y: o.y2 }, thickness: o.sw, color, lineCap: LineCapStyle.Round });
        if (o.t === 'arrow') pg.drawSvgPath('M' + arrowHead(o).map((q) => `${q[0]} ${-q[1]}`).join(' L') + ' Z', { x: 0, y: 0, color });
      } else if (o.t === 'ink') {
        pg.drawSvgPath('M' + o.pts.map((q) => `${q[0].toFixed(2)} ${(-q[1]).toFixed(2)}`).join(' L'), { x: 0, y: 0, borderColor: color, borderWidth: o.sw, borderLineCap: LineCapStyle.Round });
      } else if (o.t === 'text') {
        if (o.bg) { const [x, y] = local(o, 0, -0.1 * o.size + o.bh); pg.drawRectangle({ x, y, width: o.bw, height: o.bh, rotate, color: hexRgb(o.bg) }); }
        const f = await font(o.font);
        o.text.split('\n').forEach((line, k) => { if (!line) return; const [x, y] = local(o, 0, 0.8 * o.size + k * 1.2 * o.size); pg.drawText(clean(f, line), { x, y, size: o.size, font: f, color, rotate }); });
      } else if (o.t === 'note') {
        const c = hexRgb(o.color);
        const ref = out.context.register(out.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [o.x, o.y - 18, o.x + 18, o.y], Contents: PDFHexString.fromText(o.text), Name: 'Comment', C: [c.red, c.green, c.blue], T: PDFHexString.fromText('Blattwerk'), M: PDFString.fromDate(new Date()), F: 4 }));
        pg.node.addAnnot(ref);
      }
    }
  }
  if (dropped || flatten.size) { await out.flush(); collectGarbage(out); }
  return out.save();
}
// Abdecken legt nur eine Flaeche darueber: der Text darunter bleibt im PDF (kopier- und suchbar).
async function askFlatten(pages) {
  const betroffen = pages.filter((p) => p.objs.some((o) => o.t === 'rect' && o.fill && !o.sw));
  if (!betroffen.length) return new Set();
  const nr = betroffen.map((p) => state.pages.indexOf(p) + 1).join(', ');
  const r = await modal('Abgedeckten Inhalt wirklich entfernen?',
    `<p>Auf Seite ${esc(nr)} ist etwas abgedeckt. Die weiße Fläche liegt nur darüber – der Text darunter bleibt im PDF und lässt sich kopieren oder durchsuchen.</p><p><b>Sicher abdecken</b> sichert diese Seiten als Bild (200 dpi). Dann ist der abgedeckte Inhalt weg, Text auf diesen Seiten ist aber nicht mehr markier- oder durchsuchbar.</p>`,
    [{ label: 'Abbrechen', value: null }, { label: 'Nur überdecken', value: 'normal' }, { label: 'Sicher abdecken', value: 'flat', pri: true }]);
  if (r === null) return null;
  return r === 'flat' ? new Set(betroffen.map((p) => p.id)) : new Set();
}
async function save(as) {
  commitEditor(); if (!state.pages.length) return false;
  if (MOBILE) return exportMobile(as ? 'share' : 'save');
  let path = state.path;
  if (as || !path) { path = await api.invoke('save-dialog', state.name || 'Dokument.pdf'); if (!path) return false; }
  const flatten = await askFlatten(state.pages); if (flatten === null) return false;
  let bytes; try { bytes = await buildPdf(state.pages, { flatten }); } catch (e) { console.error(e); toast('Sichern fehlgeschlagen: ' + (e.message || e), 7000); return false; }
  const r = await api.invoke('write-file', path, bytes);
  if (!r.ok) { toast('Sichern fehlgeschlagen: ' + r.error, 7000); return false; }
  state.path = path; state.name = path.split(/[\\/]/).pop(); setDirty(false); toast('Gesichert.'); return true;
}
async function exportMobile(mode) {
  let bytes; try { bytes = await buildPdf(state.pages); } catch (e) { console.error(e); toast('Sichern fehlgeschlagen: ' + (e.message || e), 7000); return false; }
  const r = await api.invoke('export', { name: state.name || 'Dokument.pdf', bytes, mode, target: mode === 'save' ? state.path : null });
  if (!r.ok) { if (!r.cancelled) toast((mode === 'share' ? 'Teilen' : 'Sichern') + ' fehlgeschlagen: ' + r.error, 7000); return false; }
  if (mode === 'save') { state.path = r.path; state.name = r.path; setDirty(false); toast('Gesichert: ' + r.where, 6000); }
  return true;
}
function deleteSel() {
  if (!state.sel) return; const p = pageById(state.sel.pid), before = snap(); if (!p) return;
  p.objs.splice(state.sel.i, 1); state.sel = null; pushUndo(before); drawOv(p); updateCtx();
}
function doFind(dir) {
  const q = $('#find').value, k = q.trim().toLowerCase();
  if (k === lastQ && state.hits.length) gotoHit(state.hitIdx + dir); else { lastQ = k; runFind(q); }
}
async function printDoc() {
  if (!state.pages.length) return; commitEditor(); select(null); state.printing = true;
  toast('Druck wird vorbereitet …', 0);
  try {
    let st = $('#printSize'); if (!st) { st = document.createElement('style'); st.id = 'printSize'; document.head.append(st); }
    const vp = viewport(state.pages[0], 1); st.textContent = `@page { size: ${vp.width}pt ${vp.height}pt; margin: 0; }`;
    for (const p of state.pages) await renderPage(p, true);
    $('#toast').hidden = true; await api.invoke('print');
  } finally { state.printing = false; }
}

/* ---------- Befehle ---------- */
async function cmd(name, arg) {
  switch (name) {
    case 'open': { const d = await api.invoke('open-dialog', 'pdf'); if (d) openDoc(d); break; }
    case 'save': await save(false); break;
    case 'save-as': await save(true); break;
    case 'save-close': if (await save(false)) api.invoke('force-close'); else api.invoke('save-aborted'); break;
    case 'undo': case 'redo': {
      // Im Textfeld (Suche, Seitenzahl, Texteingabe, Dialog) gilt ⌘Z fuer den Text, nicht fuers Dokument
      const a = document.activeElement, tag = a && a.tagName;
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && !a.readOnly && document.queryCommandEnabled(name)) { document.execCommand(name); break; }
      if (!$('#modal').hidden) break;
      name === 'undo' ? undo() : redo(); break;
    }
    case 'tool': setTool(arg); break;
    case 'image': insertImage(); break; case 'sign': signature(); break;
    case 'rotate': rotatePages(arg); break; case 'rotate-l': rotatePages(-90); break; case 'rotate-r': rotatePages(90); break;
    case 'delete-pages': deletePages(); break;
    case 'insert-pdf': insertPdf(); break; case 'insert-blank': insertBlank(); break; case 'extract': extractPages(); break;
    case 'print': printDoc(); break;
    case 'zoom': if (arg === 'fit') fitWidth(); else setScale(arg === 0 ? 1 : state.scale * (arg > 0 ? 1.2 : 1 / 1.2)); break;
    case 'zoom-in': setScale(state.scale * 1.2); break; case 'zoom-out': setScale(state.scale / 1.2); break; case 'zoom-fit': fitWidth(); break;
    case 'sidebar': $('#side').classList.toggle('off'); break;
    case 'find': if (MOBILE) { if (!state.pages.length) break; document.body.classList.add('finding'); } $('#find').focus(); $('#find').select(); break;
    case 'find-next': if (MOBILE) doFind(1); else gotoHit(state.hitIdx + 1); break;
    case 'find-prev': doFind(-1); break;
    case 'find-close': document.body.classList.remove('finding'); $('#find').value = ''; lastQ = ''; runFind(''); break;
    case 'share': await save(true); break;
    case 'delete-sel': deleteSel(); break;
    case 'edit-sel': { const o = selObj(); if (o && (o.t === 'text' || o.t === 'note')) openEditor(pageById(state.sel.pid), state.sel.i, snap()); break; }
    case 'move-up': movePages(-1); break; case 'move-down': movePages(1); break;
    case 'drawer': document.body.classList.toggle('drawer-open'); break;
    case 'menu': $('#menu').hidden = !$('#menu').hidden; break;
    case 'close-doc': if (state.pages.length && (await confirmDiscard('Ungesicherte Änderungen gehen verloren.'))) closeDoc(); break;
  }
}
api.onMenu(cmd);
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button[data-cmd],button[data-tool]');
  if (MOBILE && $('#menu') && !(b && b.dataset.cmd === 'menu')) $('#menu').hidden = true;
  if (!b || b.closest('#modal')) return;
  if (b.dataset.tool) { if (state.pages.length) setTool(b.dataset.tool); } else cmd(b.dataset.cmd);
});
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || tag === 'select' || !$('#modal').hidden) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.sel) {
    e.preventDefault(); deleteSel();
  } else if (e.key === 'Escape') setTool('select');
});
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragover'); });
window.addEventListener('dragleave', () => document.body.classList.remove('dragover'));
window.addEventListener('drop', async (e) => {
  e.preventDefault(); document.body.classList.remove('dragover');
  const f = [...(e.dataTransfer.files || [])].find((x) => /\.pdf$/i.test(x.name)); if (!f) return;
  openDoc({ path: api.pathFor(f) || null, name: f.name, data: await f.arrayBuffer() });
});
let rz = 0; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(updateUi, 150); });

if (MOBILE) {
  // Zwei Finger: zoomen und verschieben (auch während ein Zeichenwerkzeug aktiv ist)
  let pinch = null;
  const mid = (t) => { const r = viewEl.getBoundingClientRect(); return [(t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top]; };
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
  viewEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2 || !state.pages.length) return;
    if (activeAbort) activeAbort(); commitEditor();
    const [cx, cy] = mid(e.touches);
    pinch = { d0: dist(e.touches), s0: state.scale, k: 1, cx, cy, cx0: cx, cy0: cy, sl: viewEl.scrollLeft, st: viewEl.scrollTop, X: viewEl.scrollLeft + cx, Y: viewEl.scrollTop + cy };
    pagesEl.style.transformOrigin = `${pinch.X}px ${pinch.Y}px`;
  }, { passive: true });
  viewEl.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return; e.preventDefault();
    pinch.k = Math.min(6 / pinch.s0, Math.max(0.2 / pinch.s0, dist(e.touches) / pinch.d0));
    [pinch.cx, pinch.cy] = mid(e.touches);
    pagesEl.style.transform = `scale(${pinch.k})`;
    viewEl.scrollLeft = pinch.sl - (pinch.cx - pinch.cx0); viewEl.scrollTop = pinch.st - (pinch.cy - pinch.cy0);
  }, { passive: false });
  const endPinch = () => {
    if (!pinch) return; const g = pinch; pinch = null; pagesEl.style.transform = ''; pagesEl.style.transformOrigin = '';
    if (Math.abs(g.k - 1) < 0.03) return;
    let tgt = null;   // Seitenpunkt unter den Fingern merken und nach dem Neuaufbau wieder dorthin legen
    for (const p of state.pages) { const el = els.get(p.id); if (el && g.Y <= el.offsetTop + el.offsetHeight + 12) { tgt = { id: p.id, fx: (g.X - el.offsetLeft) / el.offsetWidth, fy: (g.Y - el.offsetTop) / el.offsetHeight }; break; } }
    state.scale = Math.min(6, Math.max(0.2, g.s0 * g.k)); rebuild();
    const el = tgt && els.get(tgt.id); if (el) { viewEl.scrollTop = el.offsetTop + tgt.fy * el.offsetHeight - g.cy; viewEl.scrollLeft = el.offsetLeft + tgt.fx * el.offsetWidth - g.cx; }
  };
  viewEl.addEventListener('touchend', endPinch); viewEl.addEventListener('touchcancel', endPinch);
  // Zurück-Taste (Android): erst Dialoge und Werkzeuge schließen, dann das Dokument, dann die App
  api.onBack(async () => {
    const b = document.body.classList;
    if (!$('#modal').hidden) return document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    if (!$('#menu').hidden) return void ($('#menu').hidden = true);
    if (b.contains('drawer-open') && window.matchMedia('(max-width: 759px)').matches) return b.remove('drawer-open');
    if (b.contains('finding')) return cmd('find-close');
    if (state.edit) return commitEditor();
    if (state.tool !== 'select') return setTool('select');
    if (state.sel) return select(null);
    if (state.pages.length) return cmd('close-doc');
    api.invoke('exit');
  });
  if (window.matchMedia('(min-width: 760px)').matches) document.body.classList.add('drawer-open');
}
if (!/Mac/i.test(navigator.userAgent)) document.querySelectorAll('[title]').forEach((el) => { el.title = el.title.replace(/⇧⌘/g, 'Strg+Umschalt+').replace(/⌘/g, 'Strg+'); });
window.__bw = { state, cmd, closeDoc, addSource, mkPage, openDoc, buildPdf, save, setTool, select, pageById, viewport, runFind, registerImage, rebuild, els };
api.invoke('initial-file').then((d) => d && openDoc(d));
