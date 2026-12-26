
const { Guild, GuildConfig } = require('../models');

const DEFAULT_CONFIG = {
    language: 'vi',
    aiEnabled: true
};

async function getConfig(discordGuildId) {
    // ID server trên Discord khác khóa chính guild.id trong database.
    const guild = await Guild.findOne({
        where: { discordGuildId }
    });

    if (!guild) {
        throw new Error(`Guild not found: ${discordGuildId}`);
    }

    // Server đã có nhưng chưa có cấu hình thì bổ sung các giá trị mặc định.
    const [config] = await GuildConfig.findOrCreate({
        where: { guildId: guild.id },
        defaults: {
            guildId: guild.id,
            ...DEFAULT_CONFIG
        }
    });

    return config;
}

async function updateConfig(discordGuildId, data) {
    const config = await getConfig(discordGuildId);
    // Chỉ cho sửa các trường cấu hình này, tránh ghi nhầm guildId hoặc trường khác.
    const allowedFields = ['language', 'aiEnabled'];
    const updates = {};

    for (const field of allowedFields) {
        if (Object.prototype.hasOwnProperty.call(data, field)) {
            updates[field] = data[field];
        }
    }

    await config.update(updates);

    return config;
}

async function isAIEnabled(discordGuildId) {
    const config = await getConfig(discordGuildId);
    return config.aiEnabled;
}

module.exports = {
    getConfig,
    updateConfig,
    isAIEnabled
};
