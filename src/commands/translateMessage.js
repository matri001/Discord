const {
    ContextMenuCommandBuilder,
    MessageFlags,
    ApplicationCommandType
} = require('discord.js');

const ai = require('../services/aiService');
const aiReply = require('../utils/aiReply');

module.exports = {
    deferOptions: { flags: MessageFlags.Ephemeral },
    data: new ContextMenuCommandBuilder()
        .setName('Translate to Vietnamese')
        .setType(ApplicationCommandType.Message),

    async execute(interaction) {
        const text = interaction.targetMessage.content;
        if (!text?.trim()) return interaction.editReply('Tin nhắn này không có văn bản để dịch.');
        return aiReply(interaction, () => ai.translate(interaction.guildId, text, 'Vietnamese', {
            userId: interaction.user.id, command: 'translateMessage'
        }), '**Bản dịch tiếng Việt:**\n');
    }
};
