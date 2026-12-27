const { sequelize } = require('../models');

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 30;

function utcDay(timestamp) {
    return new Date(timestamp).toISOString().slice(0, 10);
}

async function purge() {
    // Chỉ giữ 30 ngày UTC gần nhất; bảng này không chứa câu hỏi hoặc câu trả lời.
    await sequelize.query('DELETE FROM ai_usage_daily WHERE usage_day < $since', {
        bind: { since: utcDay(Date.now() - (RETENTION_DAYS - 1) * DAY_MS) }
    });
}

async function initialize() {
    await sequelize.query(`CREATE TABLE IF NOT EXISTS ai_usage_daily (
        usage_day TEXT NOT NULL, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
        command_name TEXT NOT NULL, model TEXT NOT NULL,
        requests BIGINT NOT NULL DEFAULT 0, failures BIGINT NOT NULL DEFAULT 0,
        prompt_tokens BIGINT NOT NULL DEFAULT 0, completion_tokens BIGINT NOT NULL DEFAULT 0,
        token_requests BIGINT NOT NULL DEFAULT 0,
        neurons DOUBLE PRECISION NOT NULL DEFAULT 0, neuron_requests BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, usage_day, user_id, command_name, model)
    )`);
    await purge();
    setInterval(() => purge().catch(error =>
        console.error('Usage cleanup failed:', error.name, error.original?.code)
    ), 60 * 60 * 1000).unref();
}

function validTokens(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

async function record({ guildId, userId, command }, { model, succeeded, usage, startedAt }) {
    if (!guildId || !userId || !command || !model) throw new Error('Missing AI usage scope');
    const hasTokens = validTokens(usage?.prompt_tokens) && validTokens(usage?.completion_tokens);
    const hasNeurons = typeof usage?.neurons === 'number' && Number.isFinite(usage.neurons) && usage.neurons >= 0;
    // Cộng dồn bằng một câu UPSERT để các request đồng thời không ghi đè nhau.
    await sequelize.query(`INSERT INTO ai_usage_daily
        (usage_day, guild_id, user_id, command_name, model, requests, failures,
         prompt_tokens, completion_tokens, token_requests, neurons, neuron_requests)
        VALUES ($day, $guild, $user, $command, $model, 1, $failure,
                $prompt, $completion, $tokensKnown, $neurons, $neuronsKnown)
        ON CONFLICT (guild_id, usage_day, user_id, command_name, model) DO UPDATE SET
        requests = ai_usage_daily.requests + 1,
        failures = ai_usage_daily.failures + excluded.failures,
        prompt_tokens = ai_usage_daily.prompt_tokens + excluded.prompt_tokens,
        completion_tokens = ai_usage_daily.completion_tokens + excluded.completion_tokens,
        token_requests = ai_usage_daily.token_requests + excluded.token_requests,
        neurons = ai_usage_daily.neurons + excluded.neurons,
        neuron_requests = ai_usage_daily.neuron_requests + excluded.neuron_requests`, {
        bind: {
            day: utcDay(startedAt), guild: guildId, user: userId, command, model,
            failure: succeeded ? 0 : 1,
            prompt: hasTokens ? usage.prompt_tokens : 0,
            completion: hasTokens ? usage.completion_tokens : 0,
            tokensKnown: hasTokens ? 1 : 0,
            neurons: hasNeurons ? usage.neurons : 0,
            neuronsKnown: hasNeurons ? 1 : 0
        }
    });
}

async function summary({ guildId, userId, days = 1 }) {
    if (!guildId || ![1, 7, 30].includes(days)) throw new Error('Invalid AI usage query');
    const now = Date.now();
    const bind = { guild: guildId, since: utcDay(now - (days - 1) * DAY_MS), today: utcDay(now) };
    if (userId) bind.user = userId;
    const [rows] = await sequelize.query(`SELECT command_name, model,
        SUM(requests) AS requests, SUM(failures) AS failures,
        SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens,
        SUM(token_requests) AS token_requests, SUM(neurons) AS neurons,
        SUM(neuron_requests) AS neuron_requests
        FROM ai_usage_daily WHERE guild_id = $guild
        AND usage_day >= $since AND usage_day <= $today
        ${userId ? 'AND user_id = $user' : ''}
        GROUP BY command_name, model ORDER BY command_name, model`, { bind });
    // PostgreSQL trả SUM(BIGINT) dưới dạng chuỗi; chuẩn hóa trước khi cộng và hiển thị.
    return rows.map(row => ({ ...row, ...Object.fromEntries(
        ['requests', 'failures', 'prompt_tokens', 'completion_tokens', 'token_requests', 'neurons', 'neuron_requests']
            .map(field => [field, Number(row[field])])
    ) }));
}

module.exports = { initialize, record, summary, purge };
