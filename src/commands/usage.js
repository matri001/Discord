const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, InteractionContextType } = require('discord.js');
const usage = require('../services/usageService');
const quota = require('../services/quotaService');
const aiReply = require('../utils/aiReply');

function addPeriod(subcommand) {
    return subcommand.addIntegerOption(option => option
        .setName('days').setDescription('Khoảng thống kê theo ngày UTC; mặc định hôm nay')
        .addChoices(
            { name: 'Hôm nay', value: 1 },
            { name: '7 ngày gần nhất', value: 7 },
            { name: '30 ngày gần nhất', value: 30 }
        ));
}

module.exports = {
    deferOptions: { flags: MessageFlags.Ephemeral },
    data: new SlashCommandBuilder()
        .setName('usage').setDescription('Xem số request và mức sử dụng AI đã ghi nhận')
        .setContexts(InteractionContextType.Guild)
        .addSubcommand(sub => addPeriod(sub.setName('me').setDescription('Xem thống kê AI của bạn trong server')))
        .addSubcommand(sub => addPeriod(sub.setName('server').setDescription('Xem thống kê server; cần quyền Quản lý máy chủ'))),

    async execute(interaction) {
        const action = interaction.options.getSubcommand();
        if (!interaction.guildId) return interaction.editReply('Hãy dùng lệnh này trong server Discord.');
        if (!['me', 'server'].includes(action)) return interaction.editReply('Tuỳ chọn không hợp lệ.');
        // Mọi người xem được số liệu của mình; chỉ admin server được xem tổng server.
        if (action === 'server' && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.editReply('Bạn cần quyền Quản lý máy chủ để xem thống kê server.');
        }
        const days = interaction.options.getInteger('days') ?? 1;
        const userId = action === 'me' ? interaction.user.id : undefined;
        const [rows, remaining] = await Promise.all([
            usage.summary({ guildId: interaction.guildId, userId, days }),
            quota.remaining(interaction.guildId, userId)
        ]);
        return aiReply(interaction, () => formatSummary(rows, action, days, remaining));
    }
};

function formatSummary(rows, action, days, { left, limit }) {
    const title = `**Sử dụng AI ${action === 'me' ? 'của bạn' : 'của server'} — ${days} ngày UTC**\n` +
        `Hôm nay ${action === 'me' ? 'bạn' : 'server'} còn ${left}/${limit} lượt. Làm mới lúc 07:00 giờ Việt Nam.\n` +
        'Các lệnh hỏi đáp và dịch cùng dùng hạn mức cá nhân, server và ngân sách chung của bot.';
    if (!rows.length) return `${title}\nChưa ghi nhận request nào trong khoảng này. Thống kê bắt đầu từ khi bật phiên bản bot này.`;
    const total = rows.reduce((sum, row) => {
        for (const field of ['requests', 'failures', 'prompt_tokens', 'completion_tokens', 'token_requests', 'neurons', 'neuron_requests']) {
            sum[field] = (sum[field] ?? 0) + row[field];
        }
        return sum;
    }, {});
    const tokens = total.token_requests
        ? `Token đầu vào / đầu ra: ${total.prompt_tokens} / ${total.completion_tokens} (${total.token_requests}/${total.requests} request có số liệu đầy đủ).`
        : 'Token: chưa có số liệu từ API.';
    const neurons = total.neuron_requests
        ? `Neurons do API báo: ${total.neurons.toFixed(3)} (${total.neuron_requests}/${total.requests} request có số liệu).`
        : 'Neurons: chưa có số liệu từ API; xem Workers AI dashboard.';
    const details = rows.map(row => `${row.command_name} · ${row.model}: ${row.requests} request, ${row.failures} lỗi`).join('\n');
    return `${title}\nRequest: ${total.requests} · Thành công: ${total.requests - total.failures} · Lỗi: ${total.failures}\n${tokens}\n${neurons}\n\n${details}\n\nChỉ tính request từ bot này; không phải tổng quota tài khoản Cloudflare. Lỗi mạng vẫn có thể tiêu thụ quota. Số liệu có thể thiếu nếu ghi database thất bại.`;
}
