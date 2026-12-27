const { sequelize } = require('../models');
const limits = require('../config/aiLimits');

const DAY_MS = 86_400_000;
const GLM_FLASH = '@cf/zai-org/glm-4.7-flash';

function utcDay(now) {
    return new Date(now).toISOString().slice(0, 10);
}

// Đơn giá trên một triệu token theo https://developers.cloudflare.com/workers-ai/platform/pricing/
function glmNeurons(input, output) {
    return (input * 5500 + output * 36400) / 1_000_000;
}

function estimate(model, messages) {
    if (model !== GLM_FLASH) return limits.fallbackNeurons;
    // Dự phòng theo byte UTF-8, thêm phần định dạng hội thoại và đầu ra tối đa.
    const input = messages.reduce((n, message) => n + Buffer.byteLength(message.content) + 32, 128);
    return Math.ceil(glmNeurons(input, limits.maxOutputTokens));
}

function cost(model, usage, reserved) {
    if (Number.isFinite(usage?.neurons) && usage.neurons >= 0) return usage.neurons;
    const tokens = [usage?.prompt_tokens, usage?.completion_tokens];
    if (model === GLM_FLASH && tokens.every(n => Number.isSafeInteger(n) && n >= 0)) {
        return glmNeurons(...tokens);
    }
    // Nếu mất kết nối, Cloudflare vẫn có thể đã xử lý yêu cầu.
    return reserved;
}

async function purge() {
    // Giữ cả ngày hôm qua để thời gian chờ không bị mất khi qua 00:00 UTC.
    await sequelize.query('DELETE FROM ai_quota_daily WHERE usage_day < $yesterday', {
        bind: { yesterday: utcDay(Date.now() - DAY_MS) }
    });
}

async function initialize() {
    await sequelize.query(`CREATE TABLE IF NOT EXISTS ai_quota_daily (
        usage_day TEXT NOT NULL, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
        requests BIGINT NOT NULL, neurons DOUBLE PRECISION NOT NULL, last_at BIGINT NOT NULL,
        PRIMARY KEY (usage_day, guild_id, user_id)
    )`);
    // Khi nâng cấp giữa ngày, tính cả các lượt đã có trong /usage. Khởi động lại không cộng trùng.
    await sequelize.query(`INSERT INTO ai_quota_daily
        (usage_day, guild_id, user_id, requests, neurons, last_at)
        SELECT usage_day, guild_id, user_id, SUM(requests),
            SUM(CASE WHEN neuron_requests = requests THEN neurons
                WHEN neuron_requests = 0 AND token_requests = requests AND model = $model
                THEN (prompt_tokens * 5500.0 + completion_tokens * 36400.0) / 1000000
                ELSE neurons + (requests - neuron_requests) * $fallback END), 0
        FROM ai_usage_daily WHERE usage_day = $today
        GROUP BY usage_day, guild_id, user_id
        ON CONFLICT (usage_day, guild_id, user_id) DO NOTHING`, {
        bind: { today: utcDay(Date.now()), model: GLM_FLASH, fallback: limits.fallbackNeurons }
    });
    await purge();
    setInterval(() => purge().catch(error => console.error('Quota cleanup:', error.name)), 3600000).unref();
}

async function counters(guildId, userId, now, transaction) {
    const [[row]] = await sequelize.query(`SELECT
        SUM(CASE WHEN usage_day = $day THEN neurons ELSE 0 END) AS neurons,
        SUM(CASE WHEN usage_day = $day AND guild_id = $guild THEN requests ELSE 0 END) AS guild_count,
        SUM(CASE WHEN usage_day = $day AND guild_id = $guild AND user_id = $user
            THEN requests ELSE 0 END) AS user_count,
        MAX(CASE WHEN guild_id = $guild AND user_id = $user THEN last_at END) AS last_at
        FROM ai_quota_daily WHERE usage_day IN ($day, $yesterday)`, {
        bind: { day: utcDay(now), yesterday: utcDay(now - DAY_MS), guild: guildId, user: userId ?? null },
        transaction
    });
    return {
        guildCount: Number(row.guild_count), userCount: Number(row.user_count),
        neurons: Number(row.neurons), lastAt: Number(row.last_at)
    };
}

function checkLimits(totals, reserved, now) {
    const remainingMs = totals.lastAt + limits.cooldownSeconds * 1000 - now;
    const resetAt = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
    if (totals.userCount >= limits.userDaily) throw limitError('user', resetAt);
    if (totals.guildCount >= limits.guildDaily) throw limitError('guild', resetAt);
    if (remainingMs > 0) throw limitError('cooldown', now + remainingMs);
    if (totals.neurons + reserved > limits.dailyNeurons) throw limitError('budget', resetAt);
}

function limitError(reason, retryAt) {
    return Object.assign(new Error('AI_LIMIT'), { reason, retryAt });
}

async function reserve({ guildId, userId }, model, messages) {
    if (!guildId || !userId) throw new Error('Missing AI quota scope');
    const reserved = estimate(model, messages);
    return sequelize.transaction(async transaction => {
        // Các server dùng chung ngân sách. Khóa chỉ giữ đến khi trừ lượt, trước khi gọi mạng.
        await sequelize.query('SELECT pg_advisory_xact_lock(728341, 1)', { transaction });
        const now = Date.now();
        const totals = await counters(guildId, userId, now, transaction);
        checkLimits(totals, reserved, now);
        const bind = { day: utcDay(now), guild: guildId, user: userId, now, reserved };
        await sequelize.query(`INSERT INTO ai_quota_daily
            (usage_day, guild_id, user_id, requests, neurons, last_at)
            VALUES ($day, $guild, $user, 1, $reserved, $now)
            ON CONFLICT (usage_day, guild_id, user_id) DO UPDATE SET
            requests = ai_quota_daily.requests + 1,
            neurons = ai_quota_daily.neurons + excluded.neurons, last_at = excluded.last_at`,
        { bind, transaction });
        return { day: bind.day, guild: guildId, user: userId, reserved, startedAt: now };
    });
}

async function settle(reservation, { model, usage }) {
    const { day, guild, user, reserved } = reservation;
    const delta = cost(model, usage, reserved) - reserved;
    if (!delta) return;
    // Điều chỉnh đúng ngày bắt đầu, kể cả khi API trả kết quả sau nửa đêm UTC.
    await sequelize.query(`UPDATE ai_quota_daily SET neurons = neurons + $delta
        WHERE usage_day = $day AND guild_id = $guild AND user_id = $user`,
    { bind: { day, guild, user, delta } });
}

async function remaining(guildId, userId) {
    const { guildCount, userCount } = await counters(guildId, userId, Date.now());
    const limit = userId ? limits.userDaily : limits.guildDaily;
    const left = Math.max(0, limit - (userId ? userCount : guildCount));
    return { left, limit };
}

module.exports = { initialize, reserve, settle, remaining };
