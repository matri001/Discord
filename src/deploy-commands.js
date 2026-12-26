
require('dotenv').config();

const { REST, Routes } = require('discord.js');
const commandModules = require('./utils/commandModules');

// Chuyển mô tả command thành JSON để Discord hiển thị lệnh và các tùy chọn.
const commands = [];
for (const { command } of commandModules()) {
    commands.push(command.data.toJSON());

    console.log(`Loaded command: ${command.data.name}`);
}


const rest = new REST({ version: '10' })
    .setToken(process.env.DISCORD_TOKEN);

async function deployCommands() {
    try {
        console.log('Registering slash commands...');

        // Cập nhật danh sách command toàn ứng dụng, áp dụng cho các server có bot.
        await rest.put(
            Routes.applicationCommands(process.env.CLIENT_ID),
            { body: commands }
        );

        console.log('Successfully registered commands!');
    } catch (error) {
        console.error(error);
    }
}

deployCommands();
