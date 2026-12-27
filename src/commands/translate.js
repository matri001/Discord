const { SlashCommandBuilder } = require('discord.js');
const ai = require('../services/aiService');
const aiReply = require('../utils/aiReply');

module.exports = {
    deferOptions: {},
    data: new SlashCommandBuilder()
        .setName('translate')
        .setDescription('Dịch văn bản bằng AI')
        .addStringOption(option =>
            option
                .setName('text')
                .setDescription('Văn bản cần dịch')
                .setRequired(true)
                .setMaxLength(2000)
        )
        .addStringOption(option =>
            option
                .setName('language')
                .setDescription('Ngôn ngữ muốn dịch sang')
                .setRequired(true)
                .addChoices(...ai.languages.map(value => ({
                    name: value === 'Vietnamese' ? 'Tiếng Việt' : value, value
                })))
        ),

    async execute(interaction) {
        return aiReply(interaction, () => ai.translate(
            interaction.guildId,
            interaction.options.getString('text', true),
            interaction.options.getString('language', true),
            { userId: interaction.user.id }
        ));
    }
};
