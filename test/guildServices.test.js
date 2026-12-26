const assert = require('node:assert/strict');
const { test } = require('node:test');
const loadModule = require('./helpers/loadModule');

const plain = value => JSON.parse(JSON.stringify(value));

test('config updates only allowed own fields and returns the existing config', async () => {
    const updates = [];
    const config = { aiEnabled: false, update: async data => updates.push(plain(data)) };
    const service = loadModule('services/guildConfigService.js', {
        '../models': {
            Guild: { findOne: async () => ({ id: 42 }) },
            GuildConfig: { findOrCreate: async options => {
                assert.deepEqual(plain(options), {
                    where: { guildId: 42 },
                    defaults: { guildId: 42, language: 'vi', aiEnabled: true }
                });
                return [config];
            } }
        }
    });
    const data = Object.assign(Object.create({ aiEnabled: true }), { language: 'en', guildId: 99 });
    assert.equal(await service.updateConfig('guild', data), config);
    assert.deepEqual(updates, [{ language: 'en' }]);
    assert.equal(await service.isAIEnabled('guild'), false);
});

test('config reads and updates reject unknown guilds without creating config', async () => {
    const service = loadModule('services/guildConfigService.js', {
        '../models': {
            Guild: { findOne: async () => null },
            GuildConfig: { findOrCreate: () => assert.fail('must not create config') }
        }
    });
    await assert.rejects(service.getConfig('missing'), /Guild not found: missing/);
    await assert.rejects(service.updateConfig('missing', {}), /Guild not found: missing/);
});

function guildFixture() {
    const calls = [];
    const transaction = {};
    const guild = { id: 42, name: 'old name', async update(data, options) {
        assert.equal(options.transaction, transaction);
        calls.push(['rename', plain(data)]);
    } };
    const user = { id: 7, async update(data, options) {
        assert.equal(options.transaction, transaction);
        calls.push(['profile', plain(data)]);
    } };
    const config = {};
    const models = { sequelize: { transaction: callback => callback(transaction) } };
    for (const [name, record] of [['Guild', guild], ['GuildConfig', config], ['User', user], ['GuildMember', {}]]) {
        models[name] = { async findOrCreate(options) {
            assert.equal(options.transaction, transaction, `${name} must use the same transaction`);
            calls.push([name, plain(options)]);
            return [record];
        } };
    }
    return { service: loadModule('services/guildService.js', { '../models': models }), models, calls, guild, user, config };
}

test('guild registration refreshes a changed name and creates default config in one transaction', async () => {
    const { service, calls, guild, config } = guildFixture();
    const result = await service.ensureGuild({ id: 'discord-guild', name: 'new name' });
    assert.equal(result.guild, guild);
    assert.equal(result.config, config);
    assert.deepEqual(calls.map(([name]) => name), ['Guild', 'rename', 'GuildConfig']);
    assert.deepEqual(calls[2][1].defaults, { guildId: 42, language: 'vi', aiEnabled: true });
});

test('guild registration leaves an unchanged name alone', async () => {
    const { service, calls } = guildFixture();
    await service.ensureGuild({ id: 'discord-guild', name: 'old name' });
    assert.deepEqual(calls.map(([name]) => name), ['Guild', 'GuildConfig']);
});

test('member registration syncs profile and membership without renaming the guild', async () => {
    const { service, calls, guild, user } = guildFixture();
    const joinedAt = new Date('2026-01-01');
    const result = await service.ensureGuildMember(
        { id: 'discord-guild', name: 'new name' },
        { id: 'discord-user', username: 'new-user', globalName: null }, joinedAt
    );
    assert.equal(result.guild, guild);
    assert.equal(result.user, user);
    assert.deepEqual(calls.map(([name]) => name), ['Guild', 'GuildConfig', 'User', 'profile', 'GuildMember']);
    assert.deepEqual(calls[3][1], { username: 'new-user', globalName: null });
    assert.deepEqual(calls[4][1].defaults, { guildId: 42, userId: 7, joinedAt: joinedAt.toISOString() });
});

test('member registration preserves database errors for transaction rollback', async () => {
    const { service, models, calls } = guildFixture();
    const failure = new Error('database unavailable');
    models.User.findOrCreate = async () => { throw failure; };
    await assert.rejects(service.ensureGuildMember({ id: 'guild', name: 'name' }, { id: 'user' }), error => error === failure);
    assert.equal(calls.some(([name]) => name === 'GuildMember'), false);
});
