const { randomUUID } = require('node:crypto');
const { sequelize } = require('../models');

const DAY = 24 * 60 * 60 * 1000;
const MAX_TURNS = 4;
const MAX_CONTEXT = 6000;

function scope(interaction) {
    const { guildId, channelId, user } = interaction;
    if (!guildId || !channelId || !user?.id) throw new Error('Missing conversation scope');
    return { guild: guildId, channel: channelId, owner: user.id };
}

const match = 'guild_id = $guild AND channel_id = $channel AND user_id = $owner';

async function purge() {
    await sequelize.query('DELETE FROM ask_memory WHERE expires_at <= $now', {
        bind: { now: Date.now() }
    });
}

async function initialize() {
    await sequelize.query(`CREATE TABLE IF NOT EXISTS ask_memory (
        guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, user_id TEXT NOT NULL,
        revision TEXT NOT NULL, turns TEXT NOT NULL, expires_at BIGINT NOT NULL,
        PRIMARY KEY (guild_id, channel_id, user_id)
    )`);
    await purge();
    setInterval(() => purge().catch(error => console.error('Memory cleanup:', error.name)), 3600000).unref();
}

async function enable(interaction) {
    const now = Date.now();
    await sequelize.query(`INSERT INTO ask_memory
        (guild_id, channel_id, user_id, revision, turns, expires_at)
        VALUES ($guild, $channel, $owner, $revision, '[]', $expiry)
        ON CONFLICT (guild_id, channel_id, user_id) DO UPDATE SET
        turns = '[]', revision = excluded.revision, expires_at = excluded.expires_at
        WHERE ask_memory.expires_at <= $now`, {
        bind: { ...scope(interaction), revision: randomUUID(), now, expiry: now + DAY }
    });
}

async function clear(interaction) {
    await sequelize.query(`DELETE FROM ask_memory WHERE ${match}`, { bind: scope(interaction) });
}

async function read(interaction) {
    const [rows] = await sequelize.query(`SELECT revision, turns FROM ask_memory
        WHERE ${match} AND expires_at > $now`, {
        bind: { ...scope(interaction), now: Date.now() }
    });
    if (!rows.length) return null;
    return { revision: rows[0].revision, turns: JSON.parse(rows[0].turns) };
}

function context(turns) {
    const messages = [];
    let remaining = MAX_CONTEXT;
    for (const { question, answer } of turns.slice().reverse()) {
        remaining -= question.length + answer.length;
        if (remaining < 0) {
            // Keep at least the most recent question and part of a very long answer.
            if (!messages.length) {
                const limit = MAX_CONTEXT - question.length - 1;
                const excerpt = answer.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
                messages.push({ role: 'user', content: question }, { role: 'assistant', content: excerpt + '…' });
            }
            break;
        }
        messages.unshift({ role: 'user', content: question }, { role: 'assistant', content: answer });
    }
    return messages;
}

async function ask(interaction, question, generate) {
    const session = await read(interaction);
    if (!session) return generate([]);

    const answer = await generate(context(session.turns));
    const turns = [...session.turns, { question, answer }].slice(-MAX_TURNS);
    const now = Date.now();
    // A clear, expiry or concurrent answer must invalidate the old snapshot.
    const [rows] = await sequelize.query(`UPDATE ask_memory SET turns = $turns,
        revision = $next, expires_at = $expiry
        WHERE ${match} AND revision = $previous AND expires_at > $now
        RETURNING revision`, {
        bind: { ...scope(interaction), turns: JSON.stringify(turns), next: randomUUID(),
            previous: session.revision, now, expiry: now + DAY }
    });
    if (!rows.length) return 'Bộ nhớ đã thay đổi hoặc hết hạn. Bạn hãy gửi lại câu hỏi.';
    return answer;
}

module.exports = { initialize, enable, clear, read, ask, purge };
