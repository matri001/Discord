const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { test } = require('node:test');
const loadModule = require('./helpers/loadModule');

test('command discovery skips invalid definitions and non-JavaScript files', () => {
    const commandsPath = path.resolve(__dirname, '../src/commands');
    const valid = { data: { name: 'valid', toJSON: () => ({ name: 'valid' }) } };
    const modules = loadModule('utils/commandModules.js', {
        'node:fs': { readdirSync: () => ['missing.js', 'invalid.js', 'valid.js', 'README.md'] },
        [path.join(commandsPath, 'missing.js')]: {},
        [path.join(commandsPath, 'invalid.js')]: { data: {} },
        [path.join(commandsPath, 'valid.js')]: valid
    });
    const entries = [...modules()];
    assert.equal(entries.length, 1);
    assert.equal(entries[0].file, 'valid.js');
    assert.equal(entries[0].command, valid);
});

test('runtime and deployment use the same command definitions', async () => {
    const command = { data: { name: 'ping', toJSON: () => ({ name: 'ping', description: 'ping' }) } };
    function* modules() { yield { file: 'ping.js', command }; }
    const client = { commands: new Map() };
    loadModule('handlers/commandHandler.js', { '../utils/commandModules': modules })(client);
    assert.equal(client.commands.get('ping'), command);

    const requests = [];
    class REST {
        setToken(token) { assert.equal(token, 'test-token'); return this; }
        async put(route, options) { requests.push({ route, body: options.body }); }
    }
    loadModule('deploy-commands.js', {
        dotenv: { config() {} },
        './utils/commandModules': modules,
        'discord.js': { REST, Routes: { applicationCommands: id => `commands/${id}` } }
    }, { process: { env: { DISCORD_TOKEN: 'test-token', CLIENT_ID: 'test-client' } } });
    assert.equal(requests[0].route, 'commands/test-client');
    assert.deepEqual(Array.from(requests[0].body), [command.data.toJSON()]);
});

test('event handler preserves once-only listeners and event arguments', () => {
    const directory = path.resolve(__dirname, '../src/events');
    const calls = [];
    const ready = { name: 'ready', once: true, execute(value) { assert.equal(this, ready); calls.push(value); } };
    const message = { name: 'message', execute: value => calls.push(value) };
    const loadEvents = loadModule('handlers/eventHandler.js', {
        'node:fs': { readdirSync: () => ['ready.js', 'message.js', 'notes.txt'] },
        [path.join(directory, 'ready.js')]: ready,
        [path.join(directory, 'message.js')]: message
    });
    const client = new EventEmitter();
    loadEvents(client);
    client.emit('ready', 1);
    client.emit('ready', 2);
    client.emit('message', 3);
    client.emit('message', 4);
    assert.deepEqual(calls, [1, 3, 4]);
});

function interactionFixture({ guild = true, commandError, syncError } = {}) {
    const calls = [];
    const event = loadModule('events/interactionCreate.js', {
        '../services/guildService': { async ensureGuildMember(...args) {
            calls.push(['sync', ...args]);
            if (syncError) throw syncError;
        } }
    });
    const command = { async execute(...args) {
        calls.push(['command', ...args]);
        if (commandError) throw commandError;
    } };
    const interaction = {
        commandName: 'test',
        isChatInputCommand: () => true,
        isMessageContextMenuCommand: () => false,
        client: { commands: new Map([['test', command]]) },
        guild: guild ? { id: 'guild' } : null,
        user: { id: 'user' },
        async reply(payload) { calls.push(['reply', payload]); },
        async editReply(content) { calls.push(['editReply', { content }]); },
        async followUp(payload) { calls.push(['followUp', payload]); }
    };
    return { event, interaction, calls };
}

test('guild command syncs the member before execution; DMs skip synchronization', async () => {
    const { event, interaction, calls } = interactionFixture();
    await event.execute(interaction);
    assert.deepEqual(calls.map(([name]) => name), ['sync', 'command']);
    assert.equal(calls[0][3], null);
    assert.equal(calls[1][1], interaction);
    assert.equal(calls[1][2], interaction.client);
    const dm = interactionFixture({ guild: false });
    await dm.event.execute(dm.interaction);
    assert.deepEqual(dm.calls.map(([name]) => name), ['command']);
});

test('unsupported and unknown commands do not synchronize members or execute', async () => {
    const { event, interaction, calls } = interactionFixture();
    interaction.isChatInputCommand = () => false;
    await event.execute(interaction);
    interaction.isMessageContextMenuCommand = () => true;
    interaction.commandName = 'missing';
    await event.execute(interaction);
    assert.deepEqual(calls, []);
});

for (const state of ['unanswered', 'deferred', 'replied']) {
    test(`command errors use the correct reply when ${state}`, async () => {
        const { event, interaction, calls } = interactionFixture({ commandError: new Error('command failed') });
        if (state !== 'unanswered') interaction[state] = true;
        await event.execute(interaction);
        const [method, payload] = calls.at(-1);
        assert.equal(method, { unanswered: 'reply', deferred: 'editReply', replied: 'followUp' }[state]);
        if (state !== 'deferred') assert.equal(payload.ephemeral, true);
        assert.equal(payload.content, 'Đã xảy ra lỗi khi thực hiện lệnh.');
    });
}

test('member synchronization failure prevents command execution', async () => {
    const { event, interaction, calls } = interactionFixture({ syncError: new Error('database failed') });
    await event.execute(interaction);
    assert.deepEqual(calls.map(([name]) => name), ['sync', 'reply']);
});
