const { app, BrowserWindow, Menu, dialog, ipcMain, shell, protocol, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, 'dist');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const isMac = process.platform === 'darwin';
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
const pdfArg = (argv, cwd) => { const a = argv.slice(1).find((x) => /\.pdf$/i.test(x)); if (!a) return null; const p = path.resolve(cwd || process.cwd(), a); return fs.existsSync(p) ? p : null; };
const pendingFiles = [];          // vor "ready" per Doppelklick geöffnete Dateien
const winInfo = new Map();        // webContents.id -> { initialFile, dirty, forceClose }
let quitting = false;             // Beenden (⌘Q) laeuft: nach "Sichern" weiter beenden

function createWindow(initialFile) {
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 820, minHeight: 520, show: false,
    title: 'Blattwerk',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const id = win.webContents.id;
  winInfo.set(id, { initialFile: initialFile || null, dirty: false, forceClose: false });
  win.loadURL('app://bundle/index.html');
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://bundle/')) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); } });
  win.on('close', (e) => {
    const info = winInfo.get(id);
    if (!info || !info.dirty || info.forceClose) return;
    const r = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Sichern', 'Abbrechen', 'Nicht sichern'], defaultId: 0, cancelId: 1,
      message: 'Möchtest du die Änderungen an diesem Dokument sichern?', detail: 'Ohne Sichern gehen deine Änderungen verloren.',
    });
    if (r === 1) { e.preventDefault(); quitting = false; }
    else if (r === 0) { e.preventDefault(); win.webContents.send('menu', 'save-close'); }
  });
  win.on('closed', () => winInfo.delete(id));
  return win;
}

function send(cmd, arg) {
  const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (w) w.webContents.send('menu', cmd, arg); else if (cmd === 'open') openViaDialog(null);
}
async function openViaDialog(win) {
  const r = await dialog.showOpenDialog(win || undefined, { properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (!r.canceled && r.filePaths[0]) createWindow(r.filePaths[0]);
}

function buildMenu() {
  const m = (label, cmd, accelerator, arg) => ({ label, accelerator, click: () => send(cmd, arg) });
  const tpl = [
    ...(isMac ? [{ label: 'Blattwerk', submenu: [{ role: 'about', label: 'Über Blattwerk' }, { type: 'separator' }, { role: 'hide', label: 'Blattwerk ausblenden' }, { role: 'hideOthers', label: 'Andere ausblenden' }, { role: 'unhide', label: 'Alle einblenden' }, { type: 'separator' }, { role: 'quit', label: 'Blattwerk beenden' }] }] : []),
    { label: 'Datei', submenu: [
      { label: 'Neues Fenster', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
      m('Öffnen …', 'open', 'CmdOrCtrl+O'), { type: 'separator' },
      m('Sichern', 'save', 'CmdOrCtrl+S'), m('Sichern unter …', 'save-as', 'Shift+CmdOrCtrl+S'), { type: 'separator' },
      m('PDF einfügen …', 'insert-pdf'), m('Leere Seite einfügen', 'insert-blank'), m('Ausgewählte Seiten exportieren …', 'extract'), { type: 'separator' },
      m('Drucken …', 'print', 'CmdOrCtrl+P'), { type: 'separator' }, { role: 'close', label: 'Fenster schließen' }, ...(isMac ? [] : [{ role: 'quit', label: 'Beenden' }])] },
    { label: 'Bearbeiten', submenu: [
      m('Widerrufen', 'undo', 'CmdOrCtrl+Z'), m('Wiederholen', 'redo', 'Shift+CmdOrCtrl+Z'), { type: 'separator' },
      { role: 'cut', label: 'Ausschneiden' }, { role: 'copy', label: 'Kopieren' }, { role: 'paste', label: 'Einsetzen' }, { role: 'selectAll', label: 'Alles auswählen' }, { type: 'separator' },
      m('Suchen …', 'find', 'CmdOrCtrl+F'), m('Weitersuchen', 'find-next', 'CmdOrCtrl+G')] },
    { label: 'Werkzeuge', submenu: [
      m('Auswahl', 'tool', undefined, 'select'), m('Markieren', 'tool', undefined, 'hl'), m('Text hinzufügen', 'tool', undefined, 'text'), m('Notiz', 'tool', undefined, 'note'),
      m('Stift', 'tool', undefined, 'ink'), m('Rechteck', 'tool', undefined, 'rect'), m('Ellipse', 'tool', undefined, 'ellipse'), m('Linie', 'tool', undefined, 'line'), m('Pfeil', 'tool', undefined, 'arrow'),
      m('Abdecken', 'tool', undefined, 'white'), { type: 'separator' }, m('Text bearbeiten', 'tool', undefined, 'edittext'), m('Bild einfügen …', 'image'), m('Unterschrift …', 'sign')] },
    { label: 'Seiten', submenu: [
      m('Im Uhrzeigersinn drehen', 'rotate', 'CmdOrCtrl+R', 90), m('Gegen den Uhrzeigersinn drehen', 'rotate', 'CmdOrCtrl+L', -90), m('Seiten löschen', 'delete-pages')] },
    { label: 'Darstellung', submenu: [
      m('Vergrößern', 'zoom', 'CmdOrCtrl+Plus', 1), m('Verkleinern', 'zoom', 'CmdOrCtrl+-', -1), m('Originalgröße', 'zoom', 'CmdOrCtrl+0', 0), m('Seitenbreite', 'zoom', 'CmdOrCtrl+9', 'fit'),
      { type: 'separator' }, m('Seitenleiste ein-/ausblenden', 'sidebar', 'Alt+CmdOrCtrl+S'), { type: 'separator' }, { role: 'togglefullscreen', label: 'Vollbild' }] },
    ...(isMac ? [{ label: 'Fenster', role: 'windowMenu' }] : [{ label: 'Hilfe', submenu: [{ role: 'about', label: 'Über Blattwerk' }] }]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
ipcMain.handle('initial-file', (e) => {
  const info = winInfo.get(e.sender.id);
  const f = info && info.initialFile; if (info) info.initialFile = null;
  return f ? readDoc(f) : null;
});
function readDoc(p) { try { return { path: p, name: path.basename(p), data: fs.readFileSync(p) }; } catch (err) { return { error: String(err.message || err) }; } }
ipcMain.handle('open-dialog', async (e, kind) => {
  const filters = kind === 'image' ? [{ name: 'Bilder', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] : [{ name: 'PDF', extensions: ['pdf'] }];
  const r = await dialog.showOpenDialog(winOf(e), { properties: ['openFile'], filters });
  return r.canceled || !r.filePaths[0] ? null : readDoc(r.filePaths[0]);
});
ipcMain.handle('read-path', (e, p) => (typeof p === 'string' && /\.pdf$/i.test(p) ? readDoc(p) : null));
ipcMain.handle('new-window', (e, p) => { createWindow(typeof p === 'string' ? p : undefined); });
ipcMain.handle('save-dialog', async (e, name) => {
  const r = await dialog.showSaveDialog(winOf(e), { defaultPath: name || 'Dokument.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('write-file', (e, p, data) => {
  try { const tmp = p + '.bwtmp'; fs.writeFileSync(tmp, Buffer.from(data)); fs.renameSync(tmp, p); return { ok: true }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});
ipcMain.handle('set-state', (e, s) => {
  const info = winInfo.get(e.sender.id), w = winOf(e); if (!info || !w) return;
  info.dirty = !!s.dirty;
  w.setTitle((s.dirty && !isMac ? '• ' : '') + (s.title || 'Blattwerk'));
  if (isMac) { w.setDocumentEdited(!!s.dirty); w.setRepresentedFilename(s.path || ''); }
});
ipcMain.handle('force-close', (e) => {
  const info = winInfo.get(e.sender.id); if (info) info.forceClose = true; const w = winOf(e); if (w) w.close();
  if (quitting) setImmediate(() => app.quit()); // Beenden nach dem Sichern fortsetzen
});
ipcMain.handle('save-aborted', () => { quitting = false; });
app.on('before-quit', () => { quitting = true; });
ipcMain.handle('print', (e) => new Promise((res) => e.sender.print({ printBackground: true }, (ok, reason) => res({ ok, reason }))));

app.on('second-instance', (_e, argv, cwd) => { const f = pdfArg(argv, cwd); if (app.isReady()) createWindow(f || undefined); else if (f) pendingFiles.push(f); });
app.on('open-file', (e, p) => { e.preventDefault(); if (app.isReady()) createWindow(p); else pendingFiles.push(p); });
app.whenReady().then(() => {
  if (!gotLock) return;
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const f = path.normalize(path.join(DIST, decodeURIComponent(u.pathname)));
    if (!f.startsWith(DIST + path.sep)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(f).toString());
  });
  buildMenu();
  const arg = pdfArg(process.argv); if (arg) pendingFiles.push(arg);
  if (pendingFiles.length) pendingFiles.splice(0).forEach((p) => createWindow(p)); else createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  if (process.env.BW_TEST) require(process.env.BW_TEST)(BrowserWindow.getAllWindows()[0]);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
