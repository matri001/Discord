const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const load = require('./helpers/loadModule');

const user = { guildId: 'guild', channelId: 'channel', user: { id: 'user' } };

async function fixture(t) {
    // Execute real SQL locally, adapting only Sequelize's bind and return shape.
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const sequelize = {
        async query(sql, { bind } = {}) {
            const statement = db.prepare(sql);
            return [bind ? statement.all(bind) : statement.all()];
        }
    };
    let now = Date.now();
    function restart() {
        return load('services/conversationService.js', { '../models': { sequelize } }, {
            Date: { now: () => now }, setInterval: () => ({ unref() {} })
        });
    }
    const memory = restart();
    await memory.initialize();
    return { memory, db, restart, expire() { now += 86400000; } };
}

test('no persistence without opt-in, repeated on preserves history across restart', async t => {
    const { memory, restart } = await fixture(t);
    await memory.ask(user, 'private', () => 'ok');
    assert.equal(await memory.read(user), null);
    await memory.enable(user);
    await memory.ask(user, 'first', () => 'one');
    await memory.enable(user);
    const next = restart();
    await next.initialize();
    await next.ask(user, 'second', messages => {
        assert.deepEqual(Array.from(messages, m => [m.role, m.content]), [['user', 'first'], ['assistant', 'one']]);
        return 'two';
    });
});

test('different users, guilds and channels never share memory or deletion', async t => {
    const { memory } = await fixture(t);
    await memory.enable(user);
    await memory.ask(user, 'secret', () => 'ok');
    for (const other of [{ guildId: 'b' }, { channelId: 'b' }, { user: { id: 'b' } }]) {
        const scope = { ...user, ...other };
        assert.equal(await memory.read(scope), null);
        await memory.enable(scope);
        await memory.clear(scope);
    }
    assert.equal((await memory.read(user)).turns.length, 1);
});

test('only four successful turns retained and context respects size limit', async t => {
    const { memory } = await fixture(t);
    await memory.enable(user);
    for (let i = 0; i < 6; i++) await memory.ask(user, String(i), () => 'x'.repeat(2000));
    await assert.rejects(memory.ask(user, 'error', () => { throw new Error('AI_DISABLED'); }), /AI_DISABLED/);
    assert.deepEqual(Array.from((await memory.read(user)).turns, x => x.question), ['2', '3', '4', '5']);
    await memory.ask(user, 'next', history => {
        assert.equal(history.length, 4);
        assert.equal(history[0].content, '4');
        return 'ok';
    });
});

test('expiration blocks reads before cleanup and cleanup deletes rows', async t => {
    const { memory, expire, db } = await fixture(t);
    await memory.enable(user);
    await memory.ask(user, 'first', () => 'one');
    expire();
    assert.equal(await memory.read(user), null);
    await memory.purge();
    assert.equal(db.prepare('SELECT count(*) AS n FROM ask_memory').get().n, 0);
});

test('clear and re-enable during a request cannot restore prior data', async t => {
    const { memory } = await fixture(t);
    await memory.enable(user);
    const result = await memory.ask(user, 'old', async () => {
        await memory.clear(user);
        await memory.enable(user);
        return 'old response';
    });
    assert.match(result, /thay đổi/);
    assert.equal((await memory.read(user)).turns.length, 0);
});

test('a stale concurrent answer cannot overwrite the newest turn', async t => {
    const { memory } = await fixture(t);
    await memory.enable(user);
    await memory.ask(user, 'slow', async () => {
        await memory.ask(user, 'fast', () => 'done');
        return 'late';
    });
    assert.equal((await memory.read(user)).turns[0].question, 'fast');
});

test('only /ask injects the previous turns between system and user input', async () => {
    const ai = load('services/aiService.js', {
        './guildConfigService': { getConfig: async () => ({ aiEnabled: true, language: 'vi' }) },
        './cloudflareAI': { chat: messages => messages }
    });
    const chat = await ai.ask('guild', 'next', [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'one' }]);
    assert.deepEqual(Array.from(chat, m => m.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(chat.at(-1).content, 'next');
    assert.equal((await ai.translate('guild', 'hello', 'Vietnamese')).length, 2);
});

test('very long last answer is shortened only in the next prompt', async t => {
    const { memory } = await fixture(t);
    await memory.enable(user);
    await memory.ask(user, 'first', () => 'x'.repeat(7500));
    await memory.ask(user, 'next', history => {
        assert.equal(history[0].content.length + history[1].content.length, 6000);
        return 'ok';
    });
    assert.equal((await memory.read(user)).turns[0].answer.length, 7500);
});
