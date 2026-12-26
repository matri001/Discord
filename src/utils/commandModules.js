const fs = require('node:fs');
const path = require('node:path');

// Dùng chung bước đọc và kiểm tra command cho lúc chạy bot và lúc deploy.
// Generator (function*) trả từng command hợp lệ cho vòng lặp for...of.
function* commandModules() {
    const commandsPath = path.join(__dirname, '../commands');
    const commandFiles = fs.readdirSync(commandsPath)
        .filter(file => file.endsWith('.js'));

    for (const file of commandFiles) {
        const command = require(path.join(commandsPath, file));
        if (!command.data) {
            console.error(`Invalid command file: ${file}`);
            continue;
        }
        if (typeof command.data.toJSON !== 'function') {
            console.error(`Invalid SlashCommandBuilder: ${file}`);
            continue;
        }
        yield { file, command };
    }
}

module.exports = commandModules;
