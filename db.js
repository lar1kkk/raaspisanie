// db.js — слой хранения на ВСТРОЕННОМ в Node SQLite (node:sqlite).
// Не требует npm-установки и компиляции: модуль входит в Node.js 22.5+.
// Снаружи отдаёт/принимает ТОТ ЖЕ объект, что и старый database.json,
// поэтому фронтенд (admin.html) менять не нужно.
const path = require('path');
const fs = require('fs');

// Гасим единичное предупреждение "ExperimentalWarning: SQLite ..." — модуль рабочий,
// просто помечен как experimental. Остальные предупреждения не трогаем.
const _emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...args) {
    const type = args[0] && typeof args[0] === 'object' ? args[0].type : args[0];
    if (type === 'ExperimentalWarning' && String(warning).includes('SQLite')) return;
    return _emitWarning.call(process, warning, ...args);
};

let DatabaseSync;
try {
    ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
    console.error('\nВстроенный модуль node:sqlite недоступен.');
    console.error('Нужен Node.js 22.5 или новее. Ваша версия: ' + process.version + '\n');
    throw e;
}

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'schedule.db');
const SCHEDULE_KEY = 'scheduleData';
const TEACHERS_KEY = 'teachersListData';

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS schedule (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  "group"     TEXT,
  dateStr     TEXT,
  discipline  TEXT,
  conductedBy TEXT,
  location    TEXT,
  data        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS teachers (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  abbr  TEXT,
  name  TEXT,
  dept  TEXT,
  data  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sched_group   ON schedule("group");
CREATE INDEX IF NOT EXISTS idx_sched_date    ON schedule(dateStr);
CREATE INDEX IF NOT EXISTS idx_sched_teacher ON schedule(conductedBy);
`);

// --- Таблица гостевых аккаунтов (преподаватели) ---
db.exec(`
CREATE TABLE IF NOT EXISTS guests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT NOT NULL UNIQUE,
  fullName    TEXT NOT NULL,
  dept        TEXT,
  passwordHash TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  createdAt   TEXT NOT NULL,
  approvedAt  TEXT
);
CREATE INDEX IF NOT EXISTS idx_guests_status ON guests(status);
CREATE INDEX IF NOT EXISTS idx_guests_username ON guests(username);
`);

const insSchedule = db.prepare('INSERT INTO schedule ("group",dateStr,discipline,conductedBy,location,data) VALUES (?,?,?,?,?,?)');
const insTeacher = db.prepare('INSERT INTO teachers (abbr,name,dept,data) VALUES (?,?,?,?)');
const insMeta = db.prepare('INSERT INTO meta (key,value) VALUES (?,?)');
const delSchedule = db.prepare('DELETE FROM schedule');
const delTeachers = db.prepare('DELETE FROM teachers');
const delMeta = db.prepare('DELETE FROM meta');
const selSchedule = db.prepare('SELECT data FROM schedule ORDER BY id');
const selTeachers = db.prepare('SELECT data FROM teachers ORDER BY id');
const selMeta = db.prepare('SELECT key, value FROM meta');
const cntSchedule = db.prepare('SELECT COUNT(*) AS n FROM schedule');
const cntTeachers = db.prepare('SELECT COUNT(*) AS n FROM teachers');
const cntMeta = db.prepare('SELECT COUNT(*) AS n FROM meta');

// Полная замена содержимого в одной транзакции (атомарно).
// node:sqlite не имеет .transaction() как better-sqlite3 — используем BEGIN/COMMIT вручную.
function replaceAll(obj) {
    db.exec('BEGIN');
    try {
        delSchedule.run();
        delTeachers.run();
        delMeta.run();

        const schedule = Array.isArray(obj[SCHEDULE_KEY]) ? obj[SCHEDULE_KEY] : [];
        for (const row of schedule) {
            insSchedule.run(
                row.group ?? null, row.dateStr ?? null, row.discipline ?? null,
                row.conductedBy ?? null, row.location ?? null, JSON.stringify(row)
            );
        }

        const teachers = Array.isArray(obj[TEACHERS_KEY]) ? obj[TEACHERS_KEY] : [];
        for (const row of teachers) {
            insTeacher.run(row.abbr ?? null, row.name ?? null, row.dept ?? null, JSON.stringify(row));
        }

        for (const [k, v] of Object.entries(obj)) {
            if (k === SCHEDULE_KEY || k === TEACHERS_KEY) continue;
            insMeta.run(k, JSON.stringify(v));
        }

        db.exec('COMMIT');
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
}

/** Вернуть всю базу как объект той же формы, что и старый database.json. */
function loadAll() {
    const empty =
        Number(cntSchedule.get().n) === 0 &&
        Number(cntTeachers.get().n) === 0 &&
        Number(cntMeta.get().n) === 0;
    if (empty) return {};

    const out = {};
    for (const { key, value } of selMeta.all()) out[key] = JSON.parse(value);
    out[SCHEDULE_KEY] = selSchedule.all().map((r) => JSON.parse(r.data));
    out[TEACHERS_KEY] = selTeachers.all().map((r) => JSON.parse(r.data));
    return out;
}

/** Полностью перезаписать базу присланным объектом. */
function saveAll(obj) { replaceAll(obj); }

/** Очистить базу. */
function clearAll() { replaceAll({}); }

// --- Guest account helpers ---
const _insGuest   = db.prepare('INSERT INTO guests (username,fullName,dept,passwordHash,status,createdAt) VALUES (?,?,?,?,\'pending\',?)');
const _selGuests  = db.prepare('SELECT id,username,fullName,dept,status,createdAt,approvedAt FROM guests ORDER BY id DESC');
const _selGuest   = db.prepare('SELECT * FROM guests WHERE id=?');
const _selGuestByUsername = db.prepare('SELECT * FROM guests WHERE username=?');
const _updGuestStatus = db.prepare('UPDATE guests SET status=?,approvedAt=? WHERE id=?');

function guestCreate({ username, fullName, dept, passwordHash }) {
    _insGuest.run(username, fullName, dept || null, passwordHash, new Date().toISOString());
}
function guestList()           { return _selGuests.all(); }
function guestById(id)         { return _selGuest.get(id); }
function guestByUsername(u)    { return _selGuestByUsername.get(u); }
function guestSetStatus(id, status) {
    _updGuestStatus.run(status, status === 'approved' ? new Date().toISOString() : null, id);
}

module.exports = { loadAll, saveAll, clearAll, DB_PATH, guestCreate, guestList, guestById, guestByUsername, guestSetStatus };
