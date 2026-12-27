// Chạy riêng bằng node --test test/integration/quota.postgres.test.js trên PostgreSQL local.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const load = require('../helpers/loadModule');

test('PostgreSQL serializes simultaneous requests across users and servers', async t => {
    require('dotenv').config({ quiet: true });
    assert.ok(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST), 'Use local PostgreSQL');
    const sequelize = require('../../src/config/database');
    const schema = 'quota_test_' + randomUUID().replaceAll('-', '');
    // Chỉ truy vấn schema mới của lần chạy này. Không tìm bảng trong public.
    sequelize.addHook('afterConnect', async connection => {
        await connection.query(`SET search_path TO "${schema}"`);
    });
    t.after(async () => sequelize.close());
    await sequelize.query(`CREATE SCHEMA "${schema}"`);
    try {
        const dependencies = {
            '../models': { sequelize },
            '../config/aiLimits': {
                cooldownSeconds: 60, userDaily: 2, guildDaily: 3,
                fallbackNeurons: 100, dailyNeurons: 400, maxOutputTokens: 2048
            }
        };
        const globals = { setInterval: () => ({ unref() {} }) };
        const usage = load('services/usageService.js', dependencies, globals);
        const quota = load('services/quotaService.js', dependencies, globals);
        await usage.initialize();
        await usage.record({ guildId: 'a', userId: 'seed', command: 'ask' }, {
            model: 'test', startedAt: Date.now(), succeeded: true, usage: { neurons: 100 }
        });
        await quota.initialize();
        const reserve = (guildId, userId) => quota.reserve({ guildId, userId }, 'test', []);
        const compete = async (call, reason) => {
            const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => call(i)));
            const accepted = results.filter(r => r.status === 'fulfilled');
            const rejected = results.filter(r => r.status === 'rejected');
            for (const result of rejected) {
                if (result.reason.message !== 'AI_LIMIT') throw result.reason;
                assert.equal(result.reason.reason, reason);
            }
            assert.equal(accepted.length, 1);
            return accepted[0].value;
        };
        const first = await compete(() => reserve('a', 'alice'), 'cooldown');
        await compete(i => reserve('a', 'user' + i), 'guild');
        assert.equal((await quota.remaining('a')).left, 0);
        await compete(i => reserve('server' + i, 'bob'), 'budget');
        await quota.settle(first, { model: 'test', usage: { neurons: 0 } });
        await reserve('another', 'charlie');
        await assert.rejects(reserve('another', 'dave'), { reason: 'budget' });
    } finally {
        await sequelize.query(`DROP TABLE IF EXISTS "${schema}".ai_quota_daily, "${schema}".ai_usage_daily`);
        await sequelize.query(`DROP SCHEMA "${schema}"`);
    }
});
