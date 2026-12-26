const assert = require('node:assert/strict');
const { test } = require('node:test');
const loadModule = require('./helpers/loadModule');

function fixture(response, env = {
    CLOUDFLARE_ACCOUNT_ID: 'account',
    CLOUDFLARE_API_TOKEN: 'token',
    CLOUDFLARE_CHAT_MODEL: '@cf/model'
}) {
    const requests = [];
    const service = loadModule('services/cloudflareAI.js', {}, {
        process: { env },
        async fetch(url, options) {
            requests.push({ url, options });
            return { ok: true, status: 200, ...response };
        }
    });
    return { service, requests };
}

test('chat sends the existing model options and returns trimmed final content', async () => {
    const { service, requests } = fixture({
        json: async () => ({ success: true, result: {
            choices: [{ finish_reason: 'stop', message: { content: '  Xin chào  ' } }]
        } })
    });
    const messages = [{ role: 'user', content: 'hello' }];
    assert.equal(await service.chat(messages), 'Xin chào');
    assert.equal(requests[0].url, 'https://api.cloudflare.com/client/v4/accounts/account/ai/run/@cf/model');
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer token');
    assert.equal(requests[0].options.signal.aborted, false);
    assert.deepEqual(JSON.parse(requests[0].options.body), {
        messages, max_tokens: 2048, chat_template_kwargs: { enable_thinking: false }
    });
});

test('chat rejects missing configuration before requesting the API', async () => {
    const { service, requests } = fixture({}, {});
    await assert.rejects(service.chat([]), /Missing Cloudflare AI configuration/);
    assert.equal(requests.length, 0);
});

for (const [name, response, message] of [
    ['HTTP failure', { ok: false, status: 503, body: { success: true } }, /HTTP 503/],
    ['API failure', { body: { success: false } }, /HTTP 200/],
    ['missing choices', { body: { success: true, result: {} } }, /no choices/],
    ['truncation', { choice: { finish_reason: 'length', message: { content: 'partial' } } }, /truncated/],
    ['empty answer', { choice: { message: { content: '  ' } } }, /empty content/],
    ['non-text answer', { choice: { message: { content: null } } }, /empty content/]
]) {
    test(`chat preserves its error for ${name}`, async () => {
        const body = response.body ?? { success: true, result: { choices: [response.choice] } };
        const { service } = fixture({ ...response, json: async () => body });
        await assert.rejects(service.chat([]), message);
    });
}

test('chat propagates transport timeouts unchanged', async () => {
    const timeout = new DOMException('request timed out', 'TimeoutError');
    const { service } = fixture({ json: async () => { throw timeout; } });
    await assert.rejects(service.chat([]), error => error === timeout);
});
