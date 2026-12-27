const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const load = require('./helpers/loadModule');
const reply = require('../src/utils/aiReply');

const scope = { guildId: 'a', userId: 'one' };
const other = { guildId: 'a', userId: 'two' };
const anotherGuild = { guildId: 'b', userId: 'one' };
const model = '@cf/zai-org/glm-4.7-flash';
const messages = [{ role: 'user', content: 'Chào bạn' }];
const day = 86400000;
const defaults = load('config/aiLimits.js', {}, { process: { env: {} } });

async function fixture(t, overrides = {}, seed) {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    // SQLite chạy từng transaction tuần tự. Kiểm tra khóa đồng thời riêng trên PostgreSQL.
    db.function('pg_advisory_xact_lock', (namespace, id) => null);
    const sequelize = {
        async query(sql, { bind } = {}) {
            const statement = db.prepare(sql);
            return [bind ? statement.all(bind) : statement.all()];
        },
        async transaction(callback) {
            db.exec('BEGIN');
            try {
                const result = await callback({});
                db.exec('COMMIT');
                return result;
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        }
    };
    let now = Date.parse('2026-12-20T23:59:40Z');
    class Clock extends Date { static now() { return now; } }
    const globals = { Date: Clock, setInterval: () => ({ unref() {} }) };
    const dependencies = { '../models': { sequelize }, '../config/aiLimits': { ...defaults, ...overrides } };
    const usage = load('services/usageService.js', dependencies, globals);
    await usage.initialize();
    if (seed) await seed(usage, now);
    const quota = load('services/quotaService.js', dependencies, globals);
    await quota.initialize();
    return { quota, usage, db, advance(ms) { now += ms; }, now: () => now };
}

test('an accepted request consumes both allowances, blocked requests consume neither', async t => {
    const { quota, advance, now } = await fixture(t, { userDaily: 2, guildDaily: 3 });
    await quota.reserve(scope, model, messages);
    const retryAt = now() + 5000;
    advance(4999);
    await assert.rejects(quota.reserve(scope, model, messages), { reason: 'cooldown', retryAt });
    assert.equal((await quota.remaining('a', 'one')).left, 1);
    assert.equal((await quota.remaining('a')).left, 2);
    advance(1);
    await quota.reserve(scope, model, messages);
    await assert.rejects(quota.reserve(scope, model, messages), { reason: 'user' });
    await quota.reserve(other, model, messages);
    await assert.rejects(quota.reserve({ guildId: 'a', userId: 'three' }, model, messages), { reason: 'guild' });
    await quota.reserve(anotherGuild, model, messages);
    assert.equal((await quota.remaining('b')).left, 2);
    await quota.initialize();
    assert.equal((await quota.remaining('a')).left, 0);
});

test('budget covers all guilds, in-flight calls and uncertain errors', async t => {
    const { quota, advance } = await fixture(t, { dailyNeurons: 100 });
    const first = await quota.reserve(scope, model, messages);
    await assert.rejects(quota.reserve(anotherGuild, model, messages), { reason: 'budget' });
    await quota.settle(first, { model, usage: { neurons: 12.5, prompt_tokens: 90000, completion_tokens: 50 } });
    const second = await quota.reserve(anotherGuild, model, messages);
    await quota.settle(second, { model, usage: null });
    advance(5000);
    await assert.rejects(quota.reserve(scope, model, messages), { reason: 'budget' });
    assert.equal((await quota.remaining('a')).left, defaults.guildDaily - 1);
});

test('GLM token estimates account for history and never replace provider statistics', async t => {
    const { quota, db, usage } = await fixture(t, { dailyNeurons: 100 });
    await assert.rejects(quota.reserve(scope, model, [{ content: 'ế'.repeat(2000) }, ...messages]), { reason: 'budget' });
    const ticket = await quota.reserve(scope, model, messages);
    await quota.settle(ticket, { model, usage: { prompt_tokens: 1000, completion_tokens: 100 } });
    const value = db.prepare('SELECT neurons FROM ai_quota_daily').get().neurons;
    assert.ok(Math.abs(value - 9.14) < 0.00001);
    assert.equal((await usage.summary({ guildId: 'a' })).length, 0);
});

test('unknown models keep configured reservation without provider Neurons', async t => {
    const { quota } = await fixture(t, { dailyNeurons: 100, fallbackNeurons: 60 });
    const ticket = await quota.reserve(scope, 'another-model', messages);
    await quota.settle(ticket, { model: 'another-model', usage: { prompt_tokens: 100, completion_tokens: 20 } });
    await assert.rejects(quota.reserve(other, 'another-model', messages), { reason: 'budget' });
});

test('UTC reset keeps cooldown, prior-day settlements cannot refund today', async t => {
    const { quota, advance } = await fixture(t, { dailyNeurons: 100, userDaily: 1 });
    advance(19000);
    const ticket = await quota.reserve(scope, model, messages);
    advance(1000);
    assert.equal((await quota.remaining('a', 'one')).left, 1);
    await assert.rejects(quota.reserve(scope, model, messages), { reason: 'cooldown' });
    advance(4000);
    await quota.reserve(scope, model, messages);
    await quota.settle(ticket, { model, usage: { neurons: 1 } });
    await assert.rejects(quota.reserve(other, model, messages), { reason: 'budget' });
    advance(day);
    await quota.reserve(other, model, messages);
});

test('midday upgrade imports existing usage only once and ignores yesterday', async t => {
    const { quota } = await fixture(t, { dailyNeurons: 100 }, async (usage, now) => {
        const context = { ...scope, command: 'ask' };
        const first = { model, startedAt: now, succeeded: true, usage: { neurons: 20 } };
        await usage.record(context, first);
        await usage.record({ ...context, command: 'translate' }, {
            ...first, usage: { prompt_tokens: 1000, completion_tokens: 100 }
        });
        await usage.record(context, { ...first, startedAt: now - day });
    });
    await quota.initialize();
    assert.equal((await quota.remaining('a')).left, defaults.guildDaily - 2);
    await assert.rejects(quota.reserve(anotherGuild, model, messages), { reason: 'budget' });
});

test('all AI commands share the cooldown and rejected calls never reach Cloudflare or usage', async t => {
    const { quota, usage } = await fixture(t);
    let requests = 0;
    const cloudflare = load('services/cloudflareAI.js', {}, {
        process: { env: { CLOUDFLARE_ACCOUNT_ID: 'test', CLOUDFLARE_API_TOKEN: 'test', CLOUDFLARE_CHAT_MODEL: model } },
        async fetch() {
            requests++;
            return { ok: true, status: 200, json: async () => ({ success: true, result: {
                choices: [{ message: { content: 'hello' } }], usage: { neurons: 5 }
            } }) };
        }
    });
    const ai = load('services/aiService.js', {
        './cloudflareAI': cloudflare, './usageService': usage, './quotaService': quota,
        './guildConfigService': { getConfig: async () => ({ aiEnabled: true }) }
    });
    await assert.rejects(ai.ask('a', 'missing identity'), /Missing AI quota scope/);
    assert.equal(await ai.ask('a', 'hello', [], scope), 'hello');
    for (const command of ['translate', 'translateMessage']) {
        await assert.rejects(ai.translate('a', 'hello', 'Vietnamese', { ...scope, command }), { reason: 'cooldown' });
    }
    assert.equal(requests, 1);
    const [row] = await usage.summary({ guildId: 'a' });
    assert.equal(row.requests, 1);
    assert.equal(row.neurons, 5);
});

test('Discord shows the applicable wait or scope and handles upstream throttling', async () => {
    const interaction = { editReply: text => text };
    for (const [reason, expected] of [
        ['cooldown', /giây/], ['user', /Bạn đã dùng hết/], ['guild', /Server đã dùng hết/], ['budget', /Ngân sách/]
    ]) {
        const error = Object.assign(new Error('AI_LIMIT'), { reason, retryAt: Date.now() + 5000 });
        const message = await reply(interaction, () => { throw error; });
        assert.match(message, expected);
        if (reason !== 'cooldown') assert.match(message, /<t:\d+:R>/);
    }
    const cloudflare = load('services/cloudflareAI.js', {}, {
        process: { env: { CLOUDFLARE_ACCOUNT_ID: 'test', CLOUDFLARE_API_TOKEN: 'test', CLOUDFLARE_CHAT_MODEL: model } },
        fetch: async () => ({ status: 429, ok: false })
    });
    const events = [];
    const message = await reply(interaction, () => cloudflare.chat(messages, { onUsage: e => events.push(e) }));
    assert.match(message, /Cloudflare đang giới hạn/);
    assert.equal(events.length, 1);
    assert.equal(events[0].succeeded, false);
});

test('invalid quota settings are rejected instead of silently disabling protection', () => {
    for (const value of ['0', '-1', '3.2', 'NaN', '']) {
        assert.throws(() => load('config/aiLimits.js', {}, {
            process: { env: { AI_USER_DAILY_REQUESTS: value } }
        }), /AI_USER_DAILY_REQUESTS/);
    }
});
