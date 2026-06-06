const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const dbStore = require('./db'); // хранилище расписания на SQLite

// system_utils — опциональная функция автозагрузки из V6.1.
// Если файла нет, сервер всё равно запустится (эндпоинты автозагрузки просто отключатся).
let systemUtils = null;
try { systemUtils = require('./system_utils'); } catch (_) { /* not present */ }

const app = express();
const PORT = process.env.PORT || 3000;
// По умолчанию слушаем ТОЛЬКО локальный интерфейс — админка недоступна из сети.
// Чтобы открыть доступ по локальной сети, запустите с HOST=0.0.0.0 (см. README).
const HOST = process.env.HOST || '127.0.0.1';

// --- Простой rate limiter для /api/login (без внешних зависимостей) ---
// Не более 10 попыток с одного IP за 15 минут.
const loginAttempts = new Map(); // ip -> { count, resetAt }
const LOGIN_MAX = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

function loginRateLimit(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    let entry = loginAttempts.get(ip);
    if (!entry || now > entry.resetAt) {
        entry = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
        loginAttempts.set(ip, entry);
    }
    entry.count++;
    if (entry.count > LOGIN_MAX) {
        const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({ error: `Слишком много попыток. Повторите через ${retryAfter} сек.` });
    }
    next();
}
// Чистим записи старше окна раз в час
setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of loginAttempts) {
        if (now > entry.resetAt) loginAttempts.delete(ip);
    }
}, 60 * 60 * 1000).unref();

// --- Пути. Главное правило: приватные данные ЛЕЖАТ ВНЕ веб-корня ---
const DATA_DIR = path.join(__dirname, 'data');        // приватное (не раздаётся)
const PUBLIC_DIR = path.join(__dirname, 'public');    // раздаётся как статика
const PUBLIC_DB_FILE = path.join(PUBLIC_DIR, 'public_db.json'); // опубликованное для гостей (публичное)
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');         // логин + хеш пароля + секрет сессии

// --- Инициализация каталогов и файлов ---
// Рабочая база расписания теперь в SQLite (data/schedule.db) — см. db.js.
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// --- Логирование в файл (data/server.log) — создаём ПОСЛЕ mkdirSync ---
const LOG_FILE = path.join(DATA_DIR, 'server.log');
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
function logLine(msg) {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    process.stdout.write(line);
    logStream.write(line);
}
if (!fs.existsSync(PUBLIC_DB_FILE)) fs.writeFileSync(PUBLIC_DB_FILE, '{}');

// --- Конфиг: логин/пароль (хеш) и секрет сессии ---
function loadConfig() {
    if (!fs.existsSync(CONFIG_FILE)) {
        const cfg = {
            sessionSecret: crypto.randomBytes(32).toString('hex'),
            admin: { username: 'admin', passwordHash: bcrypt.hashSync('admin', 12) }
        };
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
        console.warn('\n' + '!'.repeat(60));
        console.warn('  Создан data/config.json с ПАРОЛЕМ ПО УМОЛЧАНИЮ "admin".');
        console.warn('  Обязательно смените:  node set-password.js <новый_пароль>');
        console.warn('!'.repeat(60) + '\n');
        return cfg;
    }
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}
const config = loadConfig();

// --- Middleware ---
// CSP отключён намеренно: текущие страницы используют inline-скрипты и onclick.
// Когда уйдёте от inline-кода — включите CSP для дополнительной защиты.
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '25mb' }));
app.use(session({
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 8 * 60 * 60 * 1000, // 8 часов
        // secure: true только при HTTPS; при HOST=0.0.0.0 рекомендуется работать за Nginx с TLS
        secure: process.env.HTTPS === '1'
    }
}));

// --- Защита: пускаем дальше только авторизованного админа ---
function requireAuth(req, res, next) {
    if (req.session && req.session.isAdmin) return next();
    if (req.accepts('html')) return res.redirect('/login.html');
    return res.status(401).json({ error: 'Требуется авторизация' });
}

// --- Атомарная запись JSON (защита от порчи файла при сбое/гонке) ---
function writeJsonAtomic(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
}

// ======================= АУТЕНТИФИКАЦИЯ =======================
app.post('/api/login', loginRateLimit, (req, res) => {
    const { username, password } = req.body || {};
    const ok =
        username === config.admin.username &&
        typeof password === 'string' &&
        bcrypt.compareSync(password, config.admin.passwordHash);
    if (!ok) {
        logLine(`Неудачная попытка входа: IP=${req.ip}, user="${username}"`);
        return res.status(401).json({ error: 'Неверный логин или пароль' });
    }
    req.session.isAdmin = true;
    logLine(`Успешный вход: IP=${req.ip}, user="${username}"`);
    res.json({ success: true });
});

app.post('/api/logout', (req, res) => {
    req.session.destroy(() => res.json({ success: true }));
});

app.get('/api/me', (req, res) => {
    res.json({
        isAdmin: !!(req.session && req.session.isAdmin),
        isGuest: !!(req.session && req.session.guestId),
        guestName: req.session.guestName || null
    });
});

// ======================= РЕГИСТРАЦИЯ / ГОСТЕВЫЕ АККАУНТЫ =======================

// Регистрация преподавателя (публичный, rate-limited)
app.post('/api/register', loginRateLimit, (req, res) => {
    const { username, fullName, dept, password } = req.body || {};
    if (!username || !fullName || !password)
        return res.status(400).json({ error: 'Заполните все обязательные поля' });
    if (typeof password !== 'string' || password.length < 6)
        return res.status(400).json({ error: 'Пароль должен быть не менее 6 символов' });
    if (!/^[a-zA-Z0-9_\-.]{3,32}$/.test(username))
        return res.status(400).json({ error: 'Логин: 3–32 символа, только латиница/цифры/дефис/точка' });

    try {
        const existing = dbStore.guestByUsername(username);
        if (existing) return res.status(409).json({ error: 'Такой логин уже занят' });
        // Также проверяем конфликт с логином админа
        if (username === config.admin.username)
            return res.status(409).json({ error: 'Такой логин уже занят' });

        const passwordHash = bcrypt.hashSync(password, 10);
        dbStore.guestCreate({ username, fullName, dept: dept || '', passwordHash });
        logLine(`Новая заявка на регистрацию: user="${username}", name="${fullName}"`);
        res.json({ success: true });
    } catch (err) {
        logLine(`Ошибка регистрации: ${err.message}`);
        res.status(500).json({ error: 'Ошибка сервера при регистрации' });
    }
});

// Вход гостя (преподавателя)
app.post('/api/guest-login', loginRateLimit, (req, res) => {
    const { username, password } = req.body || {};
    try {
        const guest = dbStore.guestByUsername(username);
        if (!guest || !bcrypt.compareSync(password, guest.passwordHash)) {
            logLine(`Неудачный вход гостя: IP=${req.ip}, user="${username}"`);
            return res.status(401).json({ error: 'Неверный логин или пароль' });
        }
        if (guest.status !== 'approved')
            return res.status(403).json({ error: guest.status === 'pending' ? 'Ваша заявка ещё не подтверждена администратором' : 'Ваш аккаунт отклонён' });

        req.session.guestId = guest.id;
        req.session.guestName = guest.fullName;
        logLine(`Вход гостя: IP=${req.ip}, user="${username}"`);
        res.json({ success: true, fullName: guest.fullName });
    } catch (err) {
        res.status(500).json({ error: 'Ошибка сервера' });
    }
});

// Список заявок (только админ)
app.get('/api/guests', requireAuth, (req, res) => {
    try { res.json(dbStore.guestList()); }
    catch (err) { res.status(500).json({ error: 'Ошибка чтения заявок' }); }
});

// Одобрить / отклонить (только админ)
app.post('/api/guests/:id/approve', requireAuth, (req, res) => {
    try {
        dbStore.guestSetStatus(Number(req.params.id), 'approved');
        logLine(`Заявка #${req.params.id} одобрена`);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Ошибка' }); }
});

app.post('/api/guests/:id/reject', requireAuth, (req, res) => {
    try {
        dbStore.guestSetStatus(Number(req.params.id), 'rejected');
        logLine(`Заявка #${req.params.id} отклонена`);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Ошибка' }); }
});

// ====== Защита админ-страницы ДО раздачи статики ======
// admin.html отдаётся только авторизованному; иначе — редирект на логин.
app.get('/admin.html', requireAuth, (req, res, next) => next());

// ======================= СТАТИКА =======================
// Раздаём ТОЛЬКО папку public/, а не весь проект. server.js, database.json,
// config.json и system_utils.js физически вне веб-корня и недоступны по HTTP.
app.use(express.static(PUBLIC_DIR));

// ======================= ДАННЫЕ (только админ) =======================
app.get('/api/load', requireAuth, (req, res) => {
    try {
        res.json(dbStore.loadAll());
    } catch (err) {
        res.status(500).json({ error: 'Не удалось прочитать базу данных' });
    }
});

app.post('/api/save', requireAuth, (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Ожидается JSON-объект' });
    }
    try {
        dbStore.saveAll(req.body);
        logLine('База данных сохранена (SQLite).');
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Не удалось сохранить базу данных' });
    }
});

app.post('/api/clear', requireAuth, (req, res) => {
    try {
        dbStore.clearAll();
        writeJsonAtomic(PUBLIC_DB_FILE, {});
        logLine('База данных ОЧИЩЕНА.');
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Не удалось очистить базу данных' });
    }
});

app.post('/api/publish', requireAuth, (req, res) => {
    if (!req.body || typeof req.body !== 'object') {
        return res.status(400).json({ error: 'Ожидается JSON' });
    }
    try {
        writeJsonAtomic(PUBLIC_DB_FILE, req.body);
        logLine('Опубликовано для гостей.');
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Не удалось опубликовать' });
    }
});

// ======================= АВТОЗАГРУЗКА (V6.1, теперь под защитой) =======================
if (systemUtils) {
    app.get('/api/system/autostart', requireAuth, (req, res) => {
        res.json({ enabled: systemUtils.isAutostartEnabled() });
    });
    app.post('/api/system/autostart', requireAuth, (req, res) => {
        const { enabled } = req.body || {};
        res.json(enabled ? systemUtils.enableAutostart() : systemUtils.disableAutostart());
    });
}

// ======================= ЗАПУСК =======================
app.listen(PORT, HOST, () => {
    console.log(`\n==========================================`);
    console.log(`  СЕРВЕР ЗАПУЩЕН: http://${HOST}:${PORT}`);
    console.log(`  Вход для админа: http://${HOST}:${PORT}/login.html`);
    console.log(`  Гостевая:        http://${HOST}:${PORT}/index.html`);
    console.log(`  Данные: data/schedule.db (SQLite, приватно)`);
    if (HOST === '127.0.0.1') {
        console.log(`  Доступ только с этого компьютера. Для сети: HOST=0.0.0.0`);
    }
    console.log(`==========================================\n`);
});
