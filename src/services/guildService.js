
const {
    sequelize,
    Guild,
    GuildConfig,
    User,
    GuildMember
} = require('../models');

async function ensureGuild(guild) {
    // Gộp các thao tác vào một transaction: nếu có lỗi thì hoàn tác cả lượt lưu.
    return sequelize.transaction(async (transaction) => {
        const guildRecord = await findOrCreateGuild(guild, transaction);

        // Cập nhật tên server nếu có thay đổi
        if (guildRecord.name !== guild.name) {
            await guildRecord.update(
                { name: guild.name },
                { transaction }
            );
        }

        const config = await findOrCreateConfig(guildRecord.id, transaction);

        return {
            guild: guildRecord,
            config
        };
    });
}

async function ensureGuildMember(guild, discordUser, joinedAt = null) {
    // Tạo dữ liệu còn thiếu, đồng bộ hồ sơ user rồi lưu quan hệ user–server.
    return sequelize.transaction(async (transaction) => {
        const guildRecord = await findOrCreateGuild(guild, transaction);
        await findOrCreateConfig(guildRecord.id, transaction);
        const userRecord = await syncUser(discordUser, transaction);

        // Lưu quan hệ thành viên - server
        await GuildMember.findOrCreate({
            where: {
                guildId: guildRecord.id,
                userId: userRecord.id
            },
            defaults: {
                guildId: guildRecord.id,
                userId: userRecord.id,
                joinedAt
            },
            transaction
        });

        return {
            guild: guildRecord,
            user: userRecord
        };
    });
}

async function findOrCreateGuild(guild, transaction) {
    const [record] = await Guild.findOrCreate({
        where: { discordGuildId: guild.id },
        defaults: { discordGuildId: guild.id, name: guild.name },
        transaction
    });
    return record;
}

async function findOrCreateConfig(guildId, transaction) {
    const [config] = await GuildConfig.findOrCreate({
        where: { guildId },
        defaults: { guildId, language: 'vi', aiEnabled: true },
        transaction
    });
    return config;
}

async function syncUser(discordUser, transaction) {
    // User có thể đổi tên trên Discord, nên cập nhật hồ sơ kể cả khi đã tồn tại.
    const profile = {
        username: discordUser.username,
        globalName: discordUser.globalName
    };
    const [user] = await User.findOrCreate({
        where: { discordUserId: discordUser.id },
        defaults: { discordUserId: discordUser.id, ...profile },
        transaction
    });
    await user.update(profile, { transaction });
    return user;
}

module.exports = {
    ensureGuild,
    ensureGuildMember
};
