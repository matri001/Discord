const assert = require('node:assert/strict');
const { test } = require('node:test');
const load = require('./helpers/loadModule');

// Stand-in for fluent Discord builders. Exercise the actual event, commands and service.
class Builder {
    setName(name) { this.name = name; return this; }
    setDescription() { return this; }
    setDefaultMemberPermissions() { return this; }
    setContexts() { return this; }
    setType() { return this; }
    addSubcommand() { return this; }
    addStringOption() { return this; }
}
const discord = {
    SlashCommandBuilder: Builder, ContextMenuCommandBuilder: Builder,
    MessageFlags: { Ephemeral: 64 }, ApplicationCommandType: { Message: 3 },
    PermissionFlagsBits: { ManageGuild: 32n }, InteractionContextType: { Guild: 0 }
};

function fixture(answer = 'ok') {
    const configs = new Map(['a', 'b'].map(id => [id, { language: 'vi', aiEnabled: true }]));
    const requests = [];
    const service = {
        getConfig: async id => configs.get(id),
        updateConfig: async (id, data) => Object.assign(configs.get(id), data)
    };
    const ai = load('services/aiService.js', {
        './cloudflareAI': { chat(messages) { requests.push(messages); return answer; } },
        './guildConfigService': service
    });
    const commands = new Map();
    for (const name of ['ask', 'translate', 'translateMessage', 'config']) {
        const command = load('commands/' + name + '.js', {
            'discord.js': discord, '../services/aiService': ai,
            '../services/conversationService': { ask: (interaction, question, generate) => generate([]) }, '../services/guildConfigService': service
        });
        commands.set(command.data.name, command);
    }

    async function run(commandName, action, value, id = 'a', admin = true) {
        const calls = [];
        const event = load('events/interactionCreate.js', {
            '../services/guildService': { async ensureGuildMember() { calls.push('sync'); } }
        });
        await event.execute({
            commandName, client: { commands }, guildId: id, guild: id && { id }, user: {},
            isChatInputCommand: () => commandName !== 'Translate to Vietnamese',
            isMessageContextMenuCommand: () => true,
            memberPermissions: { has: bit => admin && bit === 32n },
            options: {
                getSubcommand: () => action,
                getString: key => ({ value, language: 'Japanese' }[key] ?? 'hello'),
                getBoolean: () => value
            },
            targetMessage: { content: 'hello' },
            deferReply(options) {
                this.deferred = true;
                this.ephemeral = options.flags === 64;
                calls.push(this.ephemeral ? 'private' : 'public');
            },
            reply: payload => calls.push(payload),
            editReply: payload => calls.push(payload),
            followUp: payload => calls.push(payload)
        });
        return calls;
    }
    return { run, requests };
}

test('Manage Guild required, config replies are private and deferred before DB', async () => {
    const { run } = fixture();
    const denied = await run('config', 'ai', false, 'a', false);
    assert.deepEqual(denied.slice(0, 2), ['private', 'sync']);
    assert.match(denied[2], /quyền/);
    assert.match((await run('config', 'view'))[2], /Bật/);
});

test('AI toggle blocks all three commands in one guild only and can be reversed', async () => {
    const { run, requests } = fixture();
    await run('config', 'ai', false);
    for (const name of ['ask', 'translate', 'Translate to Vietnamese']) {
        assert.match((await run(name))[2], /tắt/);
    }
    assert.equal(requests.length, 0);
    await run('ask', null, null, 'b');
    await run('config', 'ai', true);
    await run('ask');
    assert.equal(requests.length, 2);
});

test('ask respects server language while translations respect explicit targets', async () => {
    const { run, requests } = fixture();
    await run('config', 'language', 'en');
    await run('ask');
    await run('ask', null, null, 'b');
    await run('translate');
    await run('Translate to Vietnamese');
    ['English', 'Vietnamese', 'Japanese', 'Vietnamese'].forEach((lang, i) =>
        assert.ok(requests[i][0].content.includes(lang)));
});

test('private translations keep all characters across Discord messages and suppress mentions', async () => {
    const answer = 'abc😀'.repeat(900);
    const { run } = fixture(answer);
    const [visibility, sync, ...parts] = await run('Translate to Vietnamese');
    assert.equal(visibility, 'private');
    assert.equal(sync, 'sync');
    assert.ok(parts.slice(1).every(p => p.ephemeral));
    assert.ok(parts.every(p => p.content.length <= 2000 && p.content.isWellFormed() && !p.allowedMentions.parse.length));
    assert.equal(parts.map(p => p.content).join(''), '**Bản dịch tiếng Việt:**\n' + answer);
});

test('DM requests do not call the provider', async () => {
    const { run, requests } = fixture();
    const calls = await run('translate', null, null, null);
    assert.equal(calls[0].ephemeral, true);
    assert.equal(requests.length, 0);
});
