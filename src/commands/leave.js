const { SlashCommandBuilder } = require('discord.js');
const voice = require('../services/voiceService');

module.exports = {
    data: new SlashCommandBuilder().setName('leave').setDescription('Kết thúc phiên voice với Giang'),
    async execute(interaction) {
        const stopped = interaction.guildId && voice.stop(interaction.guildId);
        await interaction.reply({ content: stopped ? 'Đã kết thúc phiên voice.' : 'Không có phiên voice đang hoạt động.', ephemeral: true });
    }
};
