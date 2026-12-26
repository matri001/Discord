const commandModules = require('../utils/commandModules');

module.exports = function loadCommands(client) {
    // Đưa command vào bộ nhớ của bot; bước này chưa đăng ký lệnh lên Discord.
    for (const { file, command } of commandModules()) {
        client.commands.set(command.data.name, command);

        console.log(`Loaded command: ${command.data.name}`);

        console.log('[COMMAND] Loading:', file);
    }
};
