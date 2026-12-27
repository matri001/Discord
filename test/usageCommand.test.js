const assert = require('node:assert/strict');
const { test } = require('node:test');
const discord = require('discord.js');
const load = require('./helpers/loadModule');

function fixture(rows = []) {
    const queries = [];
    const replies = [];
    const command = load('commands/usage.js', {
        '../services/usageService': { async summary(query) { queries.push(query); return rows; } },
        '../services/quotaService': { async remaining(guildId, userId) {
            assert.equal(guildId, 'guild');
            return userId ? { left: 15, limit: 30 } : { left: 180, limit: 200 };
        } }
    });
    const interaction = {
        guildId: 'guild', user: { id: 'user' }, ephemeral: true,
        options: { getSubcommand: () => 'me', getInteger: () => null },
        editReply(payload) { replies.push(payload); },
        followUp(payload) { replies.push(payload); }
    };
    return { command, interaction, queries, replies };
}

test('usage command is guild-only, privately deferred and exposes only supported periods', () => {
    const { command } = fixture();
    const schema = command.data.toJSON();
    assert.equal(schema.name, 'usage');
    assert.deepEqual(schema.contexts, [discord.InteractionContextType.Guild]);
    assert.equal(command.deferOptions.flags, discord.MessageFlags.Ephemeral);
    assert.deepEqual(Array.from(schema.options, option => option.name), ['me', 'server']);
    for (const subcommand of schema.options) {
        assert.deepEqual(subcommand.options[0].choices.map(choice => choice.value), [1, 7, 30]);
    }
});

test('personal reports always use the invoking user and default to the current UTC day', async () => {
    const { command, interaction, queries, replies } = fixture();
    await command.execute(interaction);
    assert.equal(queries[0].guildId, 'guild');
    assert.equal(queries[0].userId, 'user');
    assert.equal(queries[0].days, 1);
    assert.match(replies[0].content, /Chưa ghi nhận request/);
    assert.match(replies[0].content, /bạn còn 15\/30 lượt/);
});

test('server totals require Manage Guild permission before querying storage', async () => {
    const { command, interaction, queries, replies } = fixture();
    interaction.options.getSubcommand = () => 'server';
    interaction.options.getInteger = () => 7;
    await command.execute(interaction);
    assert.equal(queries.length, 0);
    assert.match(replies[0], /quyền Quản lý máy chủ/);
    interaction.memberPermissions = { has: bit => bit === discord.PermissionFlagsBits.ManageGuild };
    await command.execute(interaction);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].userId, undefined);
    assert.equal(queries[0].guildId, 'guild');
    assert.equal(queries[0].days, 7);
    assert.match(replies[1].content, /server còn 180\/200 lượt/);
});

test('reports distinguish missing metrics from real zero metrics and suppress mentions', async () => {
    const row = {
        command_name: 'ask', model: '@cf/test', requests: 3, failures: 1,
        prompt_tokens: 10, completion_tokens: 5, token_requests: 2,
        neurons: 0, neuron_requests: 0
    };
    const { command, interaction, replies } = fixture([row]);
    await command.execute(interaction);
    assert.match(replies[0].content, /Request: 3 · Thành công: 2 · Lỗi: 1/);
    assert.match(replies[0].content, /10 \/ 5 \(2\/3 request/);
    assert.match(replies[0].content, /Neurons: chưa có số liệu/);
    assert.equal(replies[0].allowedMentions.parse.length, 0);
    row.prompt_tokens = row.completion_tokens = 0;
    row.neuron_requests = row.token_requests = 3;
    await command.execute(interaction);
    assert.match(replies[1].content, /Token đầu vào \/ đầu ra: 0 \/ 0/);
    assert.match(replies[1].content, /Neurons do API báo: 0.000/);
});

test('reports split large model lists into private messages without losing content', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
        command_name: 'translate', model: `@cf/model-${i}`, requests: 1, failures: 0,
        prompt_tokens: 0, completion_tokens: 0, token_requests: 0, neurons: 0, neuron_requests: 0
    }));
    const { command, interaction, replies } = fixture(rows);
    await command.execute(interaction);
    assert.ok(replies.length > 1);
    assert.ok(replies.every(reply => reply.content.length <= 2000));
    assert.ok(replies.slice(1).every(reply => reply.ephemeral));
    assert.match(replies.map(reply => reply.content).join(''), /@cf\/model-49/);
});

test('DM and invalid usage requests are rejected without querying storage', async () => {
    const { command, interaction, queries } = fixture();
    interaction.guildId = null;
    await command.execute(interaction);
    interaction.guildId = 'guild';
    interaction.options.getSubcommand = () => 'invalid';
    await command.execute(interaction);
    assert.equal(queries.length, 0);
});

test('bot waits for both memory and usage initialization before logging in', async () => {
    const calls = [];
    let memoryReady, usageReady, quotaReady;
    const memory = new Promise(resolve => { memoryReady = resolve; });
    const usage = new Promise(resolve => { usageReady = resolve; });
    const quota = new Promise(resolve => { quotaReady = resolve; });
    class Client { login(token) { calls.push(token); } }
    load('index.js', {
        dotenv: { config() {} },
        'discord.js': { Client, Collection: Map, GatewayIntentBits: {} },
        './handlers/commandHandler': () => {}, './handlers/eventHandler': () => {},
        './services/conversationService': { initialize: () => memory },
        './services/usageService': { initialize: () => usage },
        './services/quotaService': { initialize: () => quota }
    }, { process: { env: { DISCORD_TOKEN: 'test-token' } } });
    memoryReady();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 0);
    usageReady();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 0);
    quotaReady();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['test-token']);
});
