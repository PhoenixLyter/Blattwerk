// Blattwerk mobil – ersetzt die Electron-Brücke (window.api) durch Capacitor bzw. Browser-Mittel
import { Capacitor } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';

const T = window.__bwTestNative || null;            // nur für automatisierte Tests gesetzt
const native = T ? true : Capacitor.isNativePlatform();
const platform = T ? T.platform : Capacitor.getPlatform();
const FS = T ? T.Filesystem : Filesystem, SH = T ? T.Share : Share, APP = T ? T.App : App;
let backHandler = null;

function pick(accept) {
  return new Promise((res) => {
    document.querySelectorAll('input.bw-pick').forEach((n) => n.remove());
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept; inp.className = 'bw-pick'; inp.style.display = 'none';
    document.body.append(inp); let done = false;
    const fin = async (f) => {
      if (done) return; done = true; inp.remove(); if (!f) return res(null);
      try { res({ path: null, name: f.name || 'Datei', type: f.type || '', data: await f.arrayBuffer() }); } catch (e) { res({ error: String((e && e.message) || e) }); }
    };
    inp.addEventListener('change', () => fin(inp.files && inp.files[0]));
    inp.addEventListener('cancel', () => fin(null));
    inp.click();
  });
}
function b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }
function safeName(n) { n = String(n || 'Dokument.pdf').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'Dokument.pdf'; return /\.pdf$/i.test(n) ? n : n + '.pdf'; }
async function freeName(sub, fn) {
  const base = fn.replace(/\.pdf$/i, '');
  for (let n = 1; n < 200; n++) {
    const cand = n === 1 ? fn : `${base} (${n}).pdf`;
    try { await FS.stat({ path: sub + cand, directory: 'DOCUMENTS' }); } catch { return cand; }
  }
  return fn;
}
async function exportFile({ name, bytes, mode, target }) {
  const fn = safeName(target || name);
  try {
    if (!native) {                                   // im Browser: Teilen-Dialog oder Download
      const file = new File([bytes], fn, { type: 'application/pdf' });
      if (mode === 'share' && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: fn }); return { ok: true }; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = fn; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      return { ok: true, path: fn, where: 'Downloads/' + fn };
    }
    const data = b64(bytes);
    if (mode === 'share') {
      const w = await FS.writeFile({ path: 'teilen/' + fn, data, directory: 'CACHE', recursive: true });
      try { await SH.share({ title: fn, files: [w.uri], dialogTitle: 'PDF teilen' }); }
      catch (e) { if (/cancel|abort/i.test(String((e && e.message) || e))) return { ok: false, cancelled: true }; throw e; }
      return { ok: true };
    }
    const sub = platform === 'android' ? 'Blattwerk/' : '';
    let file = target ? fn : await freeName(sub, fn);
    try { await FS.writeFile({ path: sub + file, data, directory: 'DOCUMENTS', recursive: true }); }
    catch (e) {   // z. B. gleichnamige Datei, die der App nicht (mehr) gehört: unter neuem Namen sichern
      const d = new Date(), stamp = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
      file = `${fn.replace(/\.pdf$/i, '')} ${stamp}.pdf`;
      await FS.writeFile({ path: sub + file, data, directory: 'DOCUMENTS', recursive: true });
    }
    return { ok: true, path: file, where: (platform === 'android' ? 'Dokumente/Blattwerk/' : 'Dateien-App › Auf meinem Gerät › Blattwerk › ') + file };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, cancelled: true };
    return { ok: false, error: String((e && e.message) || e) };
  }
}
function setState(s) {
  const t = document.getElementById('docTitle'); if (t) t.textContent = (s.title || 'Blattwerk').replace(/ – Blattwerk$/, '');
  document.body.classList.toggle('dirty', !!s.dirty);
}
const handlers = {
  'open-dialog': (kind) => pick(kind === 'image' ? 'image/*' : 'application/pdf,.pdf'),
  'export': exportFile,
  'set-state': setState,
  'initial-file': () => null,
  'exit': () => { try { return APP.exitApp(); } catch { return null; } },
};
if (native) { try { APP.addListener('backButton', () => { if (backHandler) backHandler(); }); } catch { /* ohne Zurück-Taste */ } }

window.api = {
  mobile: true, platform, native, workerSrc: './pdf.worker.min.js',
  invoke: async (ch, ...a) => (handlers[ch] ? handlers[ch](...a) : null),
  onMenu: () => {}, onBack: (fn) => { backHandler = fn; }, pathFor: () => '',
};
