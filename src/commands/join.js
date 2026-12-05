const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const voice = require('../services/voiceService');

module.exports = {
    data: new SlashCommandBuilder().setName('join').setDescription('Bắt đầu trò chuyện voice với Giang'),
    async execute(interaction) {
        const channel = interaction.member?.voice?.channel;
        if (!channel || !interaction.guild) {
            return interaction.reply({ content: 'Bạn cần vào một voice channel trước.', ephemeral: true });
        }
        const permissions = channel.permissionsFor(interaction.guild.members.me);
        if (!permissions?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
            return interaction.reply({ content: 'Bot cần quyền Connect và Speak trong voice channel.', ephemeral: true });
        }
        await interaction.deferReply();
        try {
            await voice.start(channel, interaction.user.id);
            await interaction.editReply('Giang đã tham gia. Phiên tối đa 3 phút; chỉ người gọi lệnh được gửi giọng nói. Dùng /leave để kết thúc.');
        } catch (error) {
            console.error('[Join]', error);
            await interaction.editReply('Không thể bắt đầu phiên voice. Hãy kiểm tra cấu hình và log bot.');
        }
    }
};
