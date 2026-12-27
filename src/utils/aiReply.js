function limitMessage(error) {
    if (error.reason === 'cooldown') {
        const seconds = Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000));
        return `Bạn gửi yêu cầu hơi nhanh. Thử lại sau ${seconds} giây nhé!`;
    }
    const reasons = {
        user: 'Bạn đã dùng hết lượt AI hôm nay trong server này.',
        guild: 'Server đã dùng hết lượt AI hôm nay.',
        budget: 'Ngân sách AI còn lại của bot không đủ cho yêu cầu này.'
    };
    return `${reasons[error.reason]} Hạn mức mới sẽ có vào <t:${Math.floor(error.retryAt / 1000)}:t> (<t:${Math.floor(error.retryAt / 1000)}:R>).`;
}

// Handler đã defer trước khi đồng bộ thành viên.
async function aiReply(interaction, generate, prefix = '') {
    let content;
    try {
        content = prefix + await generate();
    } catch (error) {
        if (error.message === 'AI_LIMIT') return interaction.editReply(limitMessage(error));
        if (error.message === 'CLOUDFLARE_LIMIT') {
            return interaction.editReply('Cloudflare đang giới hạn lượt gọi AI. Bạn thử lại sau nhé!');
        }
        if (error.message === 'AI_DISABLED') {
            return interaction.editReply('AI hiện đang bị tắt trên server này.');
        }
        if (error.name === 'TimeoutError') {
            return interaction.editReply('AI xử lý quá lâu. Bạn thử lại sau nhé!');
        }
        throw error;
    }

    // Không cắt mất phần cuối hoặc tách đôi emoji UTF-16.
    let first = true;
    while (content.length) {
        let end = Math.min(2000, content.length);
        if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1])) end--;
        const part = content.slice(0, end);
        content = content.slice(end);
        if (!part.trim()) continue;
        const payload = { content: part, allowedMentions: { parse: [] } };
        if (first) await interaction.editReply(payload);
        else await interaction.followUp({ ...payload, ephemeral: interaction.ephemeral === true });
        first = false;
    }
}

module.exports = aiReply;
