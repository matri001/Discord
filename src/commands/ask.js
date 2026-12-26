const { SlashCommandBuilder } = require('discord.js');
const ai = require('../services/aiService');
const aiReply = require('../utils/aiReply');

module.exports = {
    deferOptions: {},
    data: new SlashCommandBuilder()
        .setName('ask')
        .setDescription('Hỏi AI CommunityMate')
        .addStringOption(option =>
            option
                .setName('question')
                .setDescription('Câu hỏi bạn muốn đặt')
                .setRequired(true)
                .setMaxLength(2000)
        ),

    async execute(interaction) {
        return aiReply(interaction, () => ai.ask(interaction.guildId, interaction.options.getString('question', true)));
    }
};
