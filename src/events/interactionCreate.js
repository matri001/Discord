
module.exports = {
    name: 'interactionCreate',

    async execute(interaction) {
        // Chỉ nhận slash command và lệnh trong menu của tin nhắn.
        if (!interaction.isChatInputCommand() && !interaction.isMessageContextMenuCommand()) {
            return;
        }

        const client = interaction.client;

        const command = client.commands.get(interaction.commandName);

        if (!command) {
            console.error(`Command not found: ${interaction.commandName}`);
            return;
        }

        try {
            // Lưu server và thành viên trước khi chạy lệnh; tin nhắn riêng bỏ qua bước lưu.
            await syncGuildMember(interaction);
            await command.execute(interaction, client);

        } catch (error) {
            console.error('Interaction error:', error);

            await replyWithError(interaction);
        }
    }
};

async function syncGuildMember(interaction) {
    if (!interaction.guild || !interaction.user) return;
    const guildService = require('../services/guildService');
    await guildService.ensureGuildMember(
        interaction.guild,
        interaction.user,
        interaction.member?.joinedAt ?? null
    );
}

async function replyWithError(interaction) {
    const reply = {
        content: 'Đã xảy ra lỗi khi thực hiện lệnh.',
        ephemeral: true
    };
    // Discord chỉ cho phản hồi ban đầu một lần; sau defer/reply phải dùng followUp.
    if (interaction.deferred || interaction.replied) {
        await interaction.followUp(reply);
    } else {
        await interaction.reply(reply);
    }
}
