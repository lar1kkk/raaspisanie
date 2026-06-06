// fix-public-structure.js — исправляет неверную структуру папки public/.
// Запуск:  node fix-public-structure.js
// Безопасно запускать повторно.

const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, 'public');

let fixed = 0;
let skipped = 0;

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

// 1. Удалить misplaced файл: public/Аудитории/81 кафедра/155-1/402-7.html
//    (это файл аудитории 402-7, случайно скопированный в папку 155-1)
const misplaced = path.join(PUBLIC, 'Аудитории', '81 кафедра', '155-1', '402-7.html');
if (fs.existsSync(misplaced)) {
    fs.unlinkSync(misplaced);
    console.log('✓ Удалён misplaced файл: Аудитории/81 кафедра/155-1/402-7.html');
    fixed++;
} else {
    console.log('— Misplaced файл уже отсутствует, пропускаем.');
    skipped++;
}

// 2. Переместить 822.html из корня public/ в public/Группы/822/822.html
const src822 = path.join(PUBLIC, '822.html');
const dst822dir = path.join(PUBLIC, 'Группы', '822');
const dst822 = path.join(dst822dir, '822.html');

if (fs.existsSync(src822)) {
    ensureDir(dst822dir);
    fs.copyFileSync(src822, dst822);
    fs.unlinkSync(src822);
    console.log('✓ Перемещён 822.html → Группы/822/822.html');
    fixed++;
} else if (fs.existsSync(dst822)) {
    console.log('— 822.html уже в правильном месте, пропускаем.');
    skipped++;
} else {
    console.log('— 822.html не найден ни в одном из мест, пропускаем.');
    skipped++;
}

console.log(`\nГотово: исправлено ${fixed}, пропущено ${skipped}.`);
