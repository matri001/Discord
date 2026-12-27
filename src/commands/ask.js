const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const memory = require('../services/conversationService');
const ai = require('../services/aiService');
const aiReply = require('../utils/aiReply');

module.exports = {
    deferOptions: { flags: MessageFlags.Ephemeral },
    data: new SlashCommandBuilder()
        .setName('ask')
        .setDescription('Hỏi riêng CommunityMate AI. Dùng /memory on để nhớ ngữ cảnh')
        .addStringOption(option =>
            option
                .setName('question')
                .setDescription('Câu hỏi bạn muốn đặt')
                .setRequired(true)
                .setMaxLength(2000)
        ),

    async execute(interaction) {
        const question = interaction.options.getString('question', true);
        return aiReply(interaction, () => memory.ask(interaction, question,
            history => ai.ask(interaction.guildId, question, history, { userId: interaction.user.id })
        ));
    }
};
