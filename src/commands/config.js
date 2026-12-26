const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');
const configs = require('../services/guildConfigService');

module.exports = {
    deferOptions: { flags: MessageFlags.Ephemeral },
    data: new SlashCommandBuilder()
        .setName('config')
        .setDescription('Quản lý AI của server')
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(sub => sub.setName('view').setDescription('Xem cấu hình AI'))
        .addSubcommand(sub => sub.setName('ai').setDescription('Bật hoặc tắt hỏi đáp và dịch')
            .addBooleanOption(opt => opt.setName('enabled').setDescription('Bật AI').setRequired(true)))
        .addSubcommand(sub => sub.setName('language').setDescription('Chọn ngôn ngữ trả lời của /ask')
            .addStringOption(opt => opt.setName('value').setDescription('Ngôn ngữ').setRequired(true)
                .addChoices({ name: 'Tiếng Việt', value: 'vi' }, { name: 'English', value: 'en' }))),

    async execute(interaction) {
        if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.editReply('Bạn cần quyền Quản lý máy chủ để dùng lệnh này.');
        }

        const { guildId, options } = interaction;
        const action = options.getSubcommand();
        let config;
        switch (action) {
            case 'view':
                config = await configs.getConfig(guildId);
                break;
            case 'ai':
                config = await configs.updateConfig(guildId, { aiEnabled: options.getBoolean('enabled', true) });
                break;
            case 'language':
                config = await configs.updateConfig(guildId, { language: options.getString('value', true) });
                break;
            default:
                return interaction.editReply('Tuỳ chọn không hợp lệ.');
        }

        const title = action === 'view' ? 'Cấu hình hiện tại' : 'Đã lưu cấu hình';
        return interaction.editReply(
            `**${title}**\nAI hỏi đáp và dịch: ${config.aiEnabled ? 'Bật' : 'Tắt'}\nNgôn ngữ /ask: ${config.language === 'en' ? 'English' : 'Tiếng Việt'}`
        );
    }
};
