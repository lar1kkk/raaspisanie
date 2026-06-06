// Утилита смены пароля администратора.
// Использование:  node set-password.js [логин]
// Пароль вводится интерактивно (не виден в истории shell и ps aux).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const readline = require('readline');

const CONFIG_FILE = path.join(__dirname, 'data', 'config.json');
const username = process.argv[2] || 'admin';

function prompt(question, hidden) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
            terminal: true
        });
        if (hidden) {
            // Отключаем эхо через RAW-режим
            process.stdout.write(question);
            let value = '';
            process.stdin.setRawMode(true);
            process.stdin.resume();
            process.stdin.setEncoding('utf8');
            const onData = (ch) => {
                if (ch === '\n' || ch === '\r' || ch === '') {
                    process.stdin.setRawMode(false);
                    process.stdin.pause();
                    process.stdin.removeListener('data', onData);
                    process.stdout.write('\n');
                    if (ch === '') process.exit(1); // Ctrl+C
                    rl.close();
                    resolve(value);
                } else if (ch === '') { // Backspace
                    value = value.slice(0, -1);
                } else {
                    value += ch;
                }
            };
            process.stdin.on('data', onData);
        } else {
            rl.question(question, (answer) => {
                rl.close();
                resolve(answer);
            });
        }
    });
}

async function main() {
    console.log(`Смена пароля для логина: "${username}"`);

    const password = await prompt('Новый пароль: ', true);
    if (!password) {
        console.error('Пароль не может быть пустым.');
        process.exit(1);
    }
    if (password.length < 8) {
        console.warn('Предупреждение: пароль короче 8 символов — желательно длиннее.');
    }
    const confirm = await prompt('Повторите пароль: ', true);
    if (password !== confirm) {
        console.error('Пароли не совпадают. Изменения не сохранены.');
        process.exit(1);
    }

    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });

    let cfg = {};
    if (fs.existsSync(CONFIG_FILE)) {
        cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
    if (!cfg.sessionSecret) {
        cfg.sessionSecret = crypto.randomBytes(32).toString('hex');
    }
    cfg.admin = { username, passwordHash: bcrypt.hashSync(password, 12) };

    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
    console.log(`Готово. Логин: "${username}". Пароль сохранён в виде хеша в data/config.json.`);
    console.log('Перезапустите сервер, чтобы изменения вступили в силу.');
}

main();
