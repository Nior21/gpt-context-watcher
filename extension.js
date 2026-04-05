const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

let activeWatchers = new Map();

function activate(context) {
    console.log('GPT Watcher активирован');

    // Команда для старта отслеживания
    let startCommand = vscode.commands.registerCommand('gpt-watcher.start', async () => {
        const workspaceFolder = await getWorkspaceFolder();
        if (!workspaceFolder) return;
        startWatching(workspaceFolder.uri.fsPath);
    });

    // Команда для остановки отслеживания
    let stopCommand = vscode.commands.registerCommand('gpt-watcher.stop', async () => {
        const workspaceFolder = await getWorkspaceFolder();
        if (!workspaceFolder) return;
        stopWatching(workspaceFolder.uri.fsPath);
    });

    // Команда для показа статуса
    let statusCommand = vscode.commands.registerCommand('gpt-watcher.status', () => {
        showStatus();
    });

    // Команда для ручного копирования всех файлов
    let copyAllCommand = vscode.commands.registerCommand('gpt-watcher.copy-all', async () => {
        const workspaceFolder = await getWorkspaceFolder();
        if (!workspaceFolder) return;

        const watcherInfo = activeWatchers.get(workspaceFolder.uri.fsPath);
        if (!watcherInfo) {
            const answer = await vscode.window.showWarningMessage(
                'Отслеживание не запущено. Запустить его и скопировать все файлы?',
                'Да', 'Нет'
            );
            if (answer === 'Да') {
                await startWatching(workspaceFolder.uri.fsPath);
                const newWatcherInfo = activeWatchers.get(workspaceFolder.uri.fsPath);
                if (newWatcherInfo) {
                    await copyAllFiles(workspaceFolder.uri.fsPath, newWatcherInfo.exportPath);
                }
            }
            return;
        }

        await copyAllFiles(workspaceFolder.uri.fsPath, watcherInfo.exportPath);
    });

    context.subscriptions.push(startCommand, stopCommand, statusCommand, copyAllCommand);
}

async function getWorkspaceFolder() {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showErrorMessage('Нет открытой папки проекта');
        return null;
    }

    if (workspaceFolders.length === 1) {
        return workspaceFolders[0];
    }

    return await vscode.window.showWorkspaceFolderPick();
}

function startWatching(projectPath) {
    if (activeWatchers.has(projectPath)) {
        vscode.window.showWarningMessage(`Отслеживание уже запущено для ${path.basename(projectPath)}`);
        return;
    }

    const config = vscode.workspace.getConfiguration('gptWatcher');
    const extensions = config.get('extensions') || ['bsl', 'form', 'xml', 'mxlx', 'mdo'];
    const outputBaseDir = config.get('outputDir')
        .replace('%USERPROFILE%', process.env.USERPROFILE);

    const projectName = path.basename(projectPath);
    const exportPath = path.join(outputBaseDir, projectName);

    // Создаем папку для экспорта
    if (!fs.existsSync(exportPath)) {
        fs.mkdirSync(exportPath, {
            recursive: true
        });
    }

    // Создаем FileSystemWatcher VS Code
    const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(projectPath, '**/*.*')
    );

    // Обработчик изменений
    const onChange = async (uri) => {
        const filePath = uri.fsPath;
        const ext = path.extname(filePath).slice(1).toLowerCase();

        if (extensions.includes(ext)) {
            await copyFileWithStructure(filePath, projectPath, exportPath);
        }
    };

    // Подписываемся на события
    watcher.onDidChange(onChange);
    watcher.onDidCreate(onChange);

    // Создаем статус-бар
    const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.text = `$(eye) GPT: ${projectName}`;
    statusBarItem.tooltip = `Отслеживание активно\nЭкспорт: ${exportPath}\nКлик для остановки`;
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    statusBarItem.show();
    statusBarItem.command = 'gpt-watcher.stop';

    // Сохраняем в Map
    activeWatchers.set(projectPath, {
        watcher,
        exportPath,
        statusBarItem,
        extensions
    });

    vscode.window.showInformationMessage(
        `✅ GPT Watcher запущен для "${projectName}"\n📁 Отслеживаются изменения (без массового копирования)\n💾 Экспорт: ${exportPath}`,
        'Остановить'
    ).then(selection => {
        if (selection === 'Остановить') {
            stopWatching(projectPath);
        }
    });
}

async function copyFileWithStructure(filePath, sourcePath, exportPath) {
    try {
        const relativePath = path.relative(sourcePath, filePath);
        const destFileName = relativePath + '.txt';
        const destFilePath = path.join(exportPath, destFileName);

        // Создаем директорию назначения
        const destDir = path.dirname(destFilePath);
        if (!fs.existsSync(destDir)) {
            fs.mkdirSync(destDir, {
                recursive: true
            });
        }

        // Копируем файл
        fs.copyFileSync(filePath, destFilePath);

        const time = new Date().toLocaleTimeString();
        console.log(`[${time}] ✅ ${relativePath}`);

        // Показываем краткое уведомление
        vscode.window.setStatusBarMessage(`📄 ${path.basename(relativePath)}`, 1500);
    } catch (error) {
        console.error(`Ошибка копирования ${filePath}:`, error);
    }
}

async function copyAllFiles(sourcePath, exportPath) {
    const config = vscode.workspace.getConfiguration('gptWatcher');
    const extensions = config.get('extensions') || ['bsl', 'form', 'xml', 'mxlx', 'mdo'];

    const progressOptions = {
        location: vscode.ProgressLocation.Notification,
        title: "Копирование файлов для GPT Context",
        cancellable: true
    };

    await vscode.window.withProgress(progressOptions, async (progress, token) => {
        // Находим все файлы в проекте
        const files = await vscode.workspace.findFiles(
            new vscode.RelativePattern(sourcePath, '**/*.*'),
            '**/node_modules/**'
        );

        // Фильтруем по расширениям
        const filteredFiles = files.filter(file => {
            const ext = path.extname(file.fsPath).slice(1).toLowerCase();
            return extensions.includes(ext);
        });

        let copied = 0;
        let errors = 0;

        for (let i = 0; i < filteredFiles.length; i++) {
            if (token.isCancellationRequested) {
                vscode.window.showInformationMessage('Копирование отменено');
                return;
            }

            progress.report({
                increment: (i / filteredFiles.length) * 100,
                message: `${i + 1}/${filteredFiles.length}: ${path.basename(filteredFiles[i].fsPath)}`
            });

            try {
                await copyFileWithStructure(filteredFiles[i].fsPath, sourcePath, exportPath);
                copied++;
            } catch (error) {
                errors++;
                console.error(`Ошибка: ${filteredFiles[i].fsPath}`, error);
            }
        }

        const message = `📦 Скопировано ${copied} файлов в ${exportPath}` +
            (errors > 0 ? ` (ошибок: ${errors})` : '');
        vscode.window.showInformationMessage(message);
    });
}

function stopWatching(projectPath) {
    const watcherInfo = activeWatchers.get(projectPath);
    if (!watcherInfo) {
        vscode.window.showWarningMessage(`Отслеживание не было запущено для ${path.basename(projectPath)}`);
        return;
    }

    // Отключаем watcher
    watcherInfo.watcher.dispose();

    // Убираем статус-бар
    if (watcherInfo.statusBarItem) {
        watcherInfo.statusBarItem.dispose();
    }

    activeWatchers.delete(projectPath);

    vscode.window.showInformationMessage(`⏹️ GPT Watcher остановлен для ${path.basename(projectPath)}`);
}

function showStatus() {
    if (activeWatchers.size === 0) {
        vscode.window.showInformationMessage('❌ Нет активных отслеживаний');
        return;
    }

    const items = [];
    for (const [projectPath, info] of activeWatchers) {
        items.push({
            label: `📁 ${path.basename(projectPath)}`,
            description: `Экспорт: ${info.exportPath}`,
            detail: 'Нажмите для остановки',
            projectPath: projectPath
        });
    }

    vscode.window.showQuickPick(items, {
        placeHolder: 'Активные отслеживания'
    }).then(selected => {
        if (selected) {
            stopWatching(selected.projectPath);
        }
    });
}

function deactivate() {
    for (const [projectPath] of activeWatchers) {
        stopWatching(projectPath);
    }
}

module.exports = {
    activate,
    deactivate
};