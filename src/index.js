// Nạp .env trước các service vì chúng đọc cấu hình khi được require.
require('dotenv').config();

const {
    Client,
    Collection,
    GatewayIntentBits
} = require('discord.js');

const loadCommands = require('./handlers/commandHandler');
const loadEvents = require('./handlers/eventHandler');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates
    ]
});

// Lưu command theo tên để interactionCreate tìm và gọi khi người dùng gửi lệnh.
client.commands = new Collection();

// Đăng ký command và các sự kiện trước khi bot kết nối Discord.
loadCommands(client);

loadEvents(client);

// Hạn mức cần đọc số lượt đã ghi trong bảng thống kê khi nâng cấp giữa ngày.
Promise.all([
    require('./services/conversationService').initialize(),
    require('./services/usageService').initialize()
        .then(() => require('./services/quotaService').initialize())
])
    .then(() => client.login(process.env.DISCORD_TOKEN))
    .catch(error => {
        console.error('Bot startup failed:', error.name, error.original?.code);
        process.exitCode = 1;
    });
