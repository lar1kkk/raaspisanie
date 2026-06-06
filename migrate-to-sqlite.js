// migrate-to-sqlite.js — разовый перенос старого data/database.json в SQLite.
// Запуск:  node migrate-to-sqlite.js
// Безопасно запускать повторно: просто перезальёт данные из JSON.
const fs = require('fs');
const path = require('path');
const dbStore = require('./db');

const JSON_DB = path.join(__dirname, 'data', 'database.json');

if (!fs.existsSync(JSON_DB)) {
    console.error('Не найден data/database.json. Положите ваш старый файл базы в папку data/ и повторите.');
    process.exit(1);
}

let obj;
try {
    obj = JSON.parse(fs.readFileSync(JSON_DB, 'utf8'));
} catch (e) {
    console.error('Не удалось прочитать database.json как JSON:', e.message);
    process.exit(1);
}

const sched = Array.isArray(obj.scheduleData) ? obj.scheduleData.length : 0;
const teach = Array.isArray(obj.teachersListData) ? obj.teachersListData.length : 0;

dbStore.saveAll(obj);

// Проверка целостности: читаем обратно и сравниваем количество записей
const back = dbStore.loadAll();
const okSched = (Array.isArray(back.scheduleData) ? back.scheduleData.length : 0) === sched;
const okTeach = (Array.isArray(back.teachersListData) ? back.teachersListData.length : 0) === teach;

console.log(`Перенесено в ${path.basename(dbStore.DB_PATH)}:`);
console.log(`  scheduleData:      ${sched}  ${okSched ? '✓' : '✗ НЕСОВПАДЕНИЕ'}`);
console.log(`  teachersListData:  ${teach}  ${okTeach ? '✓' : '✗ НЕСОВПАДЕНИЕ'}`);

if (okSched && okTeach) {
    console.log('\nГотово. Старый data/database.json можно сохранить как резервную копию.');
} else {
    console.error('\nВНИМАНИЕ: количество записей не совпало — проверьте данные перед удалением JSON.');
    process.exit(1);
}
