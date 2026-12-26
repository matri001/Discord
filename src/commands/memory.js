const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const memory = require('../services/conversationService');
const aiReply = require('../utils/aiReply');

module.exports = {
    deferOptions: { flags: MessageFlags.Ephemeral },
    data: new SlashCommandBuilder()
        .setName('memory')
        .setDescription('Quản lý lịch sử /ask của bạn tại kênh này')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(s => s.setName('on').setDescription('Lưu 4 lượt /ask và gửi ngữ cảnh cho Cloudflare. Hết hạn sau 24h không dùng'))
        .addSubcommand(s => s.setName('view').setDescription('Xem riêng lịch sử của bạn trong kênh này'))
        .addSubcommand(s => s.setName('clear').setDescription('Xóa lịch sử và tắt bộ nhớ tại kênh này')),

    async execute(interaction) {
        switch (interaction.options.getSubcommand()) {
            case 'on':
                await memory.enable(interaction);
                return interaction.editReply('Đã bật bộ nhớ riêng tại kênh này. Bot lưu 4 lượt /ask gần nhất và gửi ngữ cảnh cho Cloudflare. Sau 24 giờ không dùng, bộ nhớ hết hạn. Dùng /memory clear để xóa và tắt.');
            case 'clear':
                await memory.clear(interaction);
                return interaction.editReply('Đã xóa và tắt bộ nhớ của bạn tại kênh này.');
            case 'view': {
                const session = await memory.read(interaction);
                if (!session) return interaction.editReply('Bộ nhớ đang tắt. Dùng /memory on để bật.');
                if (!session.turns.length) return interaction.editReply('Bộ nhớ đang bật. Bạn chưa có lượt hỏi đáp nào.');
                const history = session.turns.map(({ question, answer }, i) =>
                    `**${i + 1}. Bạn**\n${question}\n**CommunityMate**\n${answer}`
                ).join('\n\n');
                return aiReply(interaction, () => history);
            }
        }
    }
};
