// Có thể đặt lại từng giá trị trong .env trước khi khởi động bot.
function positiveInteger(name, fallback, max = Number.MAX_SAFE_INTEGER) {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
        throw new Error(`Cấu hình ${name} phải là số nguyên từ 1 đến ${max}.`);
    }
    return value;
}

module.exports = {
    cooldownSeconds: positiveInteger('AI_COOLDOWN_SECONDS', 5, 86400),
    userDaily: positiveInteger('AI_USER_DAILY_REQUESTS', 30),
    guildDaily: positiveInteger('AI_GUILD_DAILY_REQUESTS', 200),
    dailyNeurons: positiveInteger('AI_DAILY_NEURONS', 9000),
    fallbackNeurons: positiveInteger('AI_FALLBACK_NEURONS', 225),
    maxOutputTokens: 2048
};
