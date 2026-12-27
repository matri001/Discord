const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const load = require('./helpers/loadModule');

const DAY = 86_400_000;
const scope = { guildId: 'guild', userId: 'user', command: 'ask' };

async function fixture(t) {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    let now = Date.parse('2026-12-26T23:59:59Z');
    class Clock extends Date { static now() { return now; } }
    const sequelize = { async query(sql, { bind } = {}) {
        const statement = db.prepare(sql);
        return [bind ? statement.all(bind) : statement.all()];
    } };
    const restart = () => load('services/usageService.js', { '../models': { sequelize } }, {
        Date: Clock, setInterval: () => ({ unref() {} })
    });
    const usage = restart();
    await usage.initialize();
    const measurement = (data = {}) => ({
        model: '@cf/test/model', succeeded: true, startedAt: now,
        usage: { prompt_tokens: 20, completion_tokens: 5, neurons: 0.5 }, ...data
    });
    return { usage, db, restart, measurement, advance(ms) { now += ms; } };
}

test('usage atomically accumulates requests, failures and provider metrics across restart', async t => {
    const { usage, db, measurement, restart } = await fixture(t);
    await Promise.all(Array.from({ length: 8 }, () => usage.record(scope, measurement())));
    await usage.record(scope, measurement({ succeeded: false, usage: null }));
    const restarted = restart();
    await restarted.initialize();
    const [row] = await restarted.summary({ guildId: 'guild', userId: 'user' });
    assert.equal(row.requests, 9);
    assert.equal(row.failures, 1);
    assert.equal(row.prompt_tokens, 160);
    assert.equal(row.completion_tokens, 40);
    assert.equal(row.token_requests, 8);
    assert.equal(row.neurons, 4);
    assert.equal(row.neuron_requests, 8);
    const columns = db.prepare('PRAGMA table_info(ai_usage_daily)').all().map(column => column.name);
    assert.ok(!columns.some(name => /question|answer|prompt$|content|history/.test(name)));
});

test('personal and server reports isolate guilds, users, commands and models', async t => {
    const { usage, measurement } = await fixture(t);
    for (const [context, model] of [
        [scope, 'model-a'],
        [{ ...scope, userId: 'other' }, 'model-a'],
        [{ ...scope, command: 'translate' }, 'model-b'],
        [{ ...scope, guildId: 'other-guild' }, 'model-a']
    ]) await usage.record(context, measurement({ model }));
    const mine = await usage.summary({ guildId: 'guild', userId: 'user' });
    assert.equal(mine.length, 2);
    assert.equal(mine.reduce((n, row) => n + row.requests, 0), 2);
    assert.equal((await usage.summary({ guildId: 'guild' })).reduce((n, row) => n + row.requests, 0), 3);
    assert.equal((await usage.summary({ guildId: 'empty' })).length, 0);
});

test('missing, partial and invalid usage never masquerade as known zero usage', async t => {
    const { usage, measurement } = await fixture(t);
    for (const metadata of [null, {}, { prompt_tokens: 10 },
        { prompt_tokens: -1, completion_tokens: 5, neurons: NaN },
        { prompt_tokens: '10', completion_tokens: 5, neurons: Infinity },
        { prompt_tokens: 0.5, completion_tokens: 5, neurons: -1 },
        { prompt_tokens: 0, completion_tokens: 0, neurons: 0 }
    ]) await usage.record(scope, measurement({ usage: metadata }));
    const [row] = await usage.summary({ guildId: 'guild' });
    assert.equal(row.requests, 7);
    assert.equal(row.token_requests, 1);
    assert.equal(row.neuron_requests, 1);
    assert.equal(row.prompt_tokens, 0);
    assert.equal(row.neurons, 0);
});

test('daily reports roll over at UTC midnight and retention keeps exactly 30 calendar days', async t => {
    const { usage, measurement, advance } = await fixture(t);
    await usage.record(scope, measurement());
    advance(1000);
    assert.equal((await usage.summary({ guildId: 'guild' })).length, 0);
    await usage.record(scope, measurement());
    assert.equal((await usage.summary({ guildId: 'guild', days: 7 }))[0].requests, 2);
    advance(28 * DAY);
    await usage.purge();
    assert.equal((await usage.summary({ guildId: 'guild', days: 30 }))[0].requests, 2);
    advance(DAY);
    await usage.purge();
    assert.equal((await usage.summary({ guildId: 'guild', days: 30 }))[0].requests, 1);
    advance(DAY);
    await usage.purge();
    assert.equal((await usage.summary({ guildId: 'guild', days: 30 })).length, 0);
});

test('usage service validates report ranges and binds hostile identifiers as data', async t => {
    const { usage, measurement } = await fixture(t);
    await assert.rejects(usage.summary({ guildId: 'guild', days: 365 }), /Invalid AI usage query/);
    await assert.rejects(usage.summary({}), /Invalid AI usage query/);
    await assert.rejects(usage.record({ guildId: 'guild' }, measurement()), /Missing AI usage scope/);
    const hostile = "'; DROP TABLE ai_usage_daily; --";
    await usage.record({ ...scope, guildId: hostile }, measurement());
    assert.equal((await usage.summary({ guildId: hostile }))[0].requests, 1);
    assert.equal((await usage.summary({ guildId: 'guild' })).length, 0);
});

function providerFixture({ response, failure } = {}) {
    const requests = [];
    const cloudflare = load('services/cloudflareAI.js', {}, {
        process: { env: { CLOUDFLARE_ACCOUNT_ID: 'test', CLOUDFLARE_API_TOKEN: 'test', CLOUDFLARE_CHAT_MODEL: 'model' } },
        async fetch(url, options) {
            requests.push({ url, options });
            if (failure) throw failure;
            return { ok: true, status: 200, json: async () => ({
                success: true,
                result: {
                    choices: [{ finish_reason: 'stop', message: { content: ' answer ' } }],
                    usage: { prompt_tokens: 12, completion_tokens: 4 }
                }
            }), ...response };
        }
    });
    return { cloudflare, requests };
}

test('provider records metrics exactly once, including tokens from a truncated response', async () => {
    const measurements = [];
    const { cloudflare } = providerFixture();
    assert.equal(await cloudflare.chat([], { onUsage: event => measurements.push(event) }), 'answer');
    assert.equal(measurements.length, 1);
    assert.equal(measurements[0].succeeded, true);
    assert.equal(measurements[0].model, 'model');
    assert.equal(measurements[0].usage.prompt_tokens, 12);
    assert.ok(Number.isFinite(measurements[0].startedAt));

    const truncated = providerFixture({ response: { json: async () => ({ success: true, result: {
        choices: [{ finish_reason: 'length' }], usage: { prompt_tokens: 20, completion_tokens: 2048 }
    } }) } });
    await assert.rejects(truncated.cloudflare.chat([], { onUsage: event => measurements.push(event) }), /truncated/);
    assert.equal(measurements.length, 2);
    assert.equal(measurements[1].succeeded, false);
    assert.equal(measurements[1].usage.completion_tokens, 2048);
});

test('tracking failures preserve both successful answers and original provider errors', async () => {
    const onUsage = async () => { throw new Error('database unavailable'); };
    assert.equal(await providerFixture().cloudflare.chat([], { onUsage }), 'answer');
    const failure = new DOMException('timeout', 'TimeoutError');
    const { cloudflare } = providerFixture({ failure });
    const measurements = [];
    await assert.rejects(cloudflare.chat([], { onUsage: event => measurements.push(event) }), error => error === failure);
    assert.equal(measurements[0].succeeded, false);
    assert.equal(measurements[0].usage, null);
    await assert.rejects(cloudflare.chat([], { onUsage }), error => error === failure);
});

test('AI policy rejects disabled or invalid calls before generating usage records', async () => {
    const measurements = [];
    let enabled = false;
    const { cloudflare, requests } = providerFixture();
    const ai = load('services/aiService.js', {
        './cloudflareAI': cloudflare,
        './guildConfigService': { getConfig: async () => ({ aiEnabled: enabled, language: 'vi' }) },
        './quotaService': { reserve: async () => ({ startedAt: Date.now() }), settle: async () => {} },
        './usageService': { record: (context, event) => measurements.push({ context, event }) }
    });
    await assert.rejects(ai.ask('guild', 'question', [], { userId: 'user' }), /AI_DISABLED/);
    enabled = true;
    await assert.rejects(ai.translate('guild', 'hello', 'invalid', { userId: 'user' }), /INVALID_LANGUAGE/);
    await assert.rejects(ai.ask(null, 'hello'), /GUILD_REQUIRED/);
    assert.equal(requests.length, 0);
    assert.equal(measurements.length, 0);
    await ai.ask('guild', 'question', [{ role: 'user', content: 'history' }], { userId: 'user' });
    await ai.translate('guild', 'hello', 'English', { userId: 'other' });
    await ai.translate('guild', 'hello', 'Vietnamese', { userId: 'other', command: 'translateMessage' });
    assert.deepEqual(measurements.map(({ context }) => context.command), ['ask', 'translate', 'translateMessage']);
    assert.deepEqual(measurements.map(({ context }) => context.userId), ['user', 'other', 'other']);
    assert.ok(measurements.every(({ context }) => context.guildId === 'guild'));
    assert.equal(JSON.parse(requests[0].options.body).messages.length, 3, 'history still reaches the provider');
    assert.ok(!JSON.stringify(measurements).includes('question'));
});
