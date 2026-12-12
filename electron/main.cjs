/**
 * HABIT.AI v5.3.8 Electron main - FIXED
 * Fixes: app stuck in background after close, can't reopen until restart
 */

const { app, BrowserWindow, session, ipcMain, Notification, shell, protocol, net, Tray, Menu, nativeImage, powerMonitor, dialog } = require("electron");
const path = require("path");
const fs = require("fs");

app.setAppUserModelId('com.errorfreakz.habitos');
app.disableHardwareAcceleration();

let win = null;
let db = null;
let jsonFile = null;
let armed = [];
let armTimer = null;
let isQuitting = false;
let tray = null;

// Settings - background mode OFF by default now
let backgroundMode = false; // user can enable in Settings if they want tray
const isDev =!app.isPackaged;

// --- SINGLE INSTANCE - ALWAYS, even in dev ---
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

process.on('uncaughtException', (e) => console.error('[main] uncaught:', e));
process.on('unhandledRejection', (e) => console.error('[main] unhandled rejection:', e));

function safe(label, fn) {
  return (...args) => {
    try { return fn(...args) } catch (e) { console.error(`[main] ${label}:`, e.message) }
  };
}

app.commandLine.appendSwitch('enable-features', 'AudioWorklet');

protocol.registerSchemesAsPrivileged([
  { scheme: 'habicore', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } }
]);

function coreRoots() {
  return [app.getPath('userData'), app.isPackaged? process.resourcesPath : path.join(__dirname, '..'), path.join(__dirname, '..', 'public'), app.getAppPath()].filter(Boolean);
}

function handleCoreScheme() {
  protocol.handle('habicore', async (req) => {
    try {
      const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '');
      for (const root of coreRoots()) {
        const abs = path.join(root, rel);
        if (abs.startsWith(path.resolve(root)) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          return net.fetch('file://' + abs.split(path.sep).join('/'));
        }
      }
      return new Response('not found', { status: 404 });
    } catch (e) { return new Response(String(e.message), { status: 500 }); }
  });
}

function findCoreFile(name) {
  for (const root of coreRoots()) {
    const p = path.join(root, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const REMINDER_FILE = () => path.join(app.getPath("userData"), "habit-reminders.json");
function readArmed() {
  try {
    const raw = JSON.parse(fs.readFileSync(REMINDER_FILE(), "utf8"));
    if (Array.isArray(raw.reminders)) armed = raw.reminders.filter(r => r && r.id && r.at);
    if (typeof raw.backgroundMode === "boolean") backgroundMode = raw.backgroundMode;
  } catch { armed = [] }
  return armed;
}
function saveArmed() {
  try { fs.writeFileSync(REMINDER_FILE(), JSON.stringify({ savedAt: Date.now(), backgroundMode, reminders: armed })); } catch {}
}
function send(ch, payload) {
  if (win &&!win.isDestroyed()) win.webContents.send(ch, payload);
}
function showNotification(r) {
  try {
    if (!Notification.isSupported()) return false;
    const n = new Notification({ title: r.title || "HABIT.AI", body: r.body || "", silent: false });
    n.on("click", () => { revealWindow(); send("reminder:clicked", { id: r.id, go: r.go || null }); });
    n.show();
    return true;
  } catch { return false; }
}
function armTimers() {
  if (armTimer) clearTimeout(armTimer);
  const now = Date.now();
  armed = armed.filter(r =>!r.fired);
  const upcoming = armed.filter(r => r.at > now).sort((a, b) => a.at - b.at);
  if (!upcoming.length) return;
  armTimer = setTimeout(() => {
    const due = armed.filter(r => r.at <= Date.now() &&!r.fired);
    due.forEach(r => { r.fired = true; showNotification(r); send("reminder:fired", r); });
    saveArmed();
    armTimers();
  }, Math.max(500, upcoming[0].at - now));
}
function collectMissed() {
  const now = Date.now();
  const missed = armed.filter(r => r.at <= now &&!r.fired);
  missed.forEach(r => r.fired = true);
  if (missed.length) saveArmed();
  return missed;
}
function revealWindow() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function makeTray() {
  if (!tray) {
    try {
      const size = 16;
      const buf = Buffer.alloc(size * size * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const dx = x - 7.5, dy = y - 7.5, d = Math.sqrt(dx*dx+dy*dy);
        const i = (y*size+x)*4;
        buf[i+0]=225; buf[i+1]=92; buf[i+2]=139; buf[i+3]= d<6.4? 255 : 0;
      }
      const icon = nativeImage.createFromBitmap(buf, { width: size, height: size });
      tray = new Tray(icon);
      tray.setToolTip("HABIT.AI");
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: "Open HABIT.AI", click: revealWindow },
        { type: "separator" },
        { label: "Quit HABIT.AI", click: () => { isQuitting = true; app.quit(); } }
      ]));
      tray.on("click", revealWindow);
    } catch {}
  }
}
function destroyTray() {
  try { if (tray) { tray.destroy(); tray = null; } } catch {}
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updatedAt TEXT);
CREATE TABLE IF NOT EXISTS streaks (id TEXT PRIMARY KEY, name TEXT NOT NULL, total INTEGER DEFAULT 0, unit TEXT DEFAULT 'days', dailyGoal INTEGER DEFAULT 1, split INTEGER DEFAULT 1, createdAt TEXT, archived INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS daily_logs (id TEXT PRIMARY KEY, date TEXT NOT NULL, streakId TEXT, dayIndex INTEGER, amount INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS skips (id TEXT PRIMARY KEY, streakId TEXT, type TEXT, days INTEGER, startDate TEXT, endDate TEXT, reason TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS pauses (id TEXT PRIMARY KEY, date TEXT, startTime TEXT, endTime TEXT, active INTEGER);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`;

function openDb() {
  if (db || jsonFile) return;
  const file = path.join(app.getPath("userData"), "habit.db");
  try {
    const Better = require("better-sqlite3");
    db = new Better(file);
    db.pragma("journal_mode = WAL");
    db.exec(SCHEMA);
  } catch (e) {
    db = null;
    jsonFile = path.join(app.getPath("userData"), "habit-store.json");
    if (!fs.existsSync(jsonFile)) fs.writeFileSync(jsonFile, "{}");
    console.warn("[db] JSON fallback", e.message);
  }
}
const readStore = () => { try { return JSON.parse(fs.readFileSync(jsonFile,"utf8")); } catch { return {}; } };
const writeStore = (o) => fs.writeFileSync(jsonFile, JSON.stringify(o));

function kvWrite(key, raw) {
  const now = new Date().toISOString();
  if (db) db.prepare("INSERT OR REPLACE INTO kv (key,value,updatedAt) VALUES (?,?,?)").run(key, String(raw), now);
  else { const s=readStore(); s[key]=String(raw); writeStore(s); }
  return true;
}
function kvReadAll() {
  const out = {};
  if (db) { for (const r of db.prepare("SELECT key,value FROM kv").all()) out[r.key]=r.value; }
  else Object.assign(out, readStore());
  return out;
}

function deliverMissed() {
  const missed = collectMissed();
  armTimers();
  if (!missed.length) return;
  setTimeout(() => send('reminders:missed', missed.slice(0,8)), 1500);
}

function createWindow() {
  if (win &&!win.isDestroyed()) { win.focus(); win.show(); return win; }

  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 420, minHeight: 640,
    backgroundColor: "#050507",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    }
  });

  if (isDev) {
    win.loadURL("http://127.0.0.1:5173").catch(()=>{});
    win.webContents.openDevTools({ mode: "detach" });
  } else {
    win.loadFile(path.join(__dirname, "../dist/renderer/index.html"));
  }

  win.once('ready-to-show', () => { win.show(); deliverMissed(); });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });

  win.on('close', (e) => {
    if (!isQuitting && backgroundMode && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => { win = null; });
  return win;
}

// --- IPC ---
ipcMain.handle("db:hydrate", () => kvReadAll());
ipcMain.handle("db:write", (_e, { key, value }) => kvWrite(key, value));
ipcMain.handle("reminders:arm", (_e, list) => {
  const now = Date.now();
  const incoming = (Array.isArray(list)?list:[]).filter(r=>r&&r.id&&r.at>now-60000).map(r=>({ id:String(r.id), at:Number(r.at), title:String(r.title||"HABIT.AI"), body:String(r.body||""), go:r.go||null }));
  armed = incoming;
  saveArmed(); armTimers();
  return { armed: incoming.length, supported: Notification.isSupported(), backgroundMode };
});
ipcMain.handle("reminders:clear", () => { armed=[]; saveArmed(); if(armTimer) clearTimeout(armTimer); return true; });
ipcMain.handle("reminders:status", () => ({ supported: Notification.isSupported(), backgroundMode, pending: armed.filter(r=>!r.fired&&r.at>Date.now()).length }));
ipcMain.handle("reminders:background", (_e, on) => {
  backgroundMode =!!on;
  saveArmed();
  if (backgroundMode) makeTray(); else destroyTray();
  return backgroundMode;
});
ipcMain.handle("db:info", () => ({ driver: db?"sqlite":"json-file", path: db?path.join(app.getPath("userData"),"habit.db"):jsonFile }));

// --- APP LIFECYCLE - FIXED ---
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(true));
  handleCoreScheme();
  openDb();
  readArmed();
  createWindow();
  if (backgroundMode) makeTray();
  armTimers();
});

app.on('second-instance', () => revealWindow());

app.on('before-quit', () => {
  isQuitting = true;
  saveArmed();
  if (armTimer) clearTimeout(armTimer);
  try { if (db) { db.close(); db=null; } } catch {}
  destroyTray();
});

app.on('window-all-closed', () => {
  // ALWAYS quit on Windows/Linux, even if backgroundMode is true, unless user explicitly wants tray
  // If backgroundMode=true we keep tray but still allow quit via tray menu
  if (!backgroundMode) {
    app.quit();
  } else {
    // if in tray mode, don't quit, but make sure window is null so it can reopen
    if (!tray) makeTray();
  }
});

app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });