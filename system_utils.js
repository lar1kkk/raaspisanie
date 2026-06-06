const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

/**
 * Утилиты для управления системными функциями (автозагрузка и т.д.)
 */

const STARTUP_DIR = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const SHORTCUT_NAME = 'ScheduleServer.lnk';
const SHORTCUT_PATH = path.join(STARTUP_DIR, SHORTCUT_NAME);

// Файл для запуска в скрытом режиме
// Используем абсолютный путь и cwd, чтобы скрипт работал независимо
// от рабочей директории при автозапуске Windows.
const VBS_CONTENT = `Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "${__dirname.replace(/\\/g, '\\\\')}"
WshShell.Run "node ""${path.join(__dirname, 'server.js').replace(/\\/g, '\\\\')}"" ", 0, False
`;
const VBS_PATH = path.join(__dirname, 'start_hidden.vbs');

function isAutostartEnabled() {
    return fs.existsSync(SHORTCUT_PATH);
}

function enableAutostart() {
    if (!fs.existsSync(VBS_PATH)) {
        fs.writeFileSync(VBS_PATH, VBS_CONTENT, 'utf8');
    }

    const workingDir = __dirname;
    const targetPath = VBS_PATH;

    // Используем PowerShell для создания ярлыка (LNK)
    const psCommand = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${SHORTCUT_PATH}'); $s.TargetPath = 'wscript.exe'; $s.Arguments = '"${targetPath}"'; $s.WorkingDirectory = '${workingDir}'; $s.IconLocation = 'shell32.dll,14'; $s.Save();`;
    
    try {
        execSync(`powershell -Command "${psCommand}"`, { stdio: 'ignore' });
        return { success: true };
    } catch (err) {
        console.error('Ошибка при создании ярлыка:', err);
        return { success: false, error: err.message };
    }
}

function disableAutostart() {
    try {
        if (fs.existsSync(SHORTCUT_PATH)) {
            fs.unlinkSync(SHORTCUT_PATH);
        }
        return { success: true };
    } catch (err) {
        console.error('Ошибка при удалении ярлыка:', err);
        return { success: false, error: err.message };
    }
}

module.exports = {
    isAutostartEnabled,
    enableAutostart,
    disableAutostart
};
