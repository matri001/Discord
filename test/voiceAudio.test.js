const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const loadModule = require('./helpers/loadModule');

function fixture(t, formats = { user_input_audio_format: 'pcm_16000', agent_output_audio_format: 'pcm_24000' }) {
    const children = [];
    const subscriptions = [];
    const agents = [];
    const timers = [];
    const players = [];
    const connection = new EventEmitter();
    connection.receiver = {
        speaking: new EventEmitter(),
        subscribe(userId, options) {
            const stream = new PassThrough();
            subscriptions.push({ userId, options, stream });
            return stream;
        }
    };
    connection.subscribe = player => { connection.player = player; };
    connection.destroy = () => { connection.destroyed = true; };
    class Agent extends EventEmitter {
        constructor() { super(); this.received = []; agents.push(this); }
        async connect() { this.emit('metadata', formats); }
        sendAudio(chunk) { this.received.push(chunk); }
        disconnect() { this.disconnected = true; }
    }
    class Decoder extends PassThrough {}
    const voice = loadModule('services/voiceService.js', {
        './elevenLabsService': Agent,
        'ffmpeg-static': 'mock-ffmpeg',
        'prism-media': { opus: { Decoder } },
        'node:child_process': { spawn(command, args) {
            assert.equal(command, 'mock-ffmpeg');
            const child = new EventEmitter();
            Object.assign(child, { args, stdin: new PassThrough(), stdout: new PassThrough() });
            child.kill = () => { child.killed = true; };
            children.push(child);
            return child;
        } },
        '@discordjs/voice': {
            VoiceConnectionStatus: { Ready: 'ready', Disconnected: 'disconnected' },
            entersState: async () => {},
            joinVoiceChannel: () => connection,
            EndBehaviorType: { AfterSilence: 'silence' },
            StreamType: { Raw: 'raw' },
            createAudioResource: (stream, options) => ({ stream, options }),
            createAudioPlayer() {
                const player = new EventEmitter();
                player.play = resource => { player.resource = resource; };
                player.stop = () => { player.stops = (player.stops ?? 0) + 1; };
                players.push(player);
                return player;
            }
        }
    }, {
        setTimeout(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer; },
        clearTimeout(timer) { timer.cleared = true; }
    });
    const channel = { id: 'voice', guild: { id: 'guild' } };
    t.after(() => voice.stop('guild'));
    return { voice, channel, connection, children, subscriptions, agents, timers, players };
}

test('voice converts both PCM directions and accepts only the initiating speaker', async t => {
    const { voice, channel, connection, agents, subscriptions, children, players } = fixture(t);
    await voice.start(channel, 'caller');
    connection.receiver.speaking.emit('start', 'other-user');
    assert.equal(subscriptions.length, 0);
    connection.receiver.speaking.emit('start', 'caller');
    connection.receiver.speaking.emit('start', 'caller');
    assert.equal(subscriptions.length, 1, 'overlapping input is ignored');
    assert.equal(subscriptions[0].options.end.duration, 500);
    assert.deepEqual(Array.from(children[0].args), [
        '-loglevel', 'error', '-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0',
        '-f', 's16le', '-ar', '16000', '-ac', '1', 'pipe:1'
    ]);
    const input = Buffer.from('converted speech');
    children[0].stdout.emit('data', input);
    assert.equal(agents[0].received[0], input);
    agents[0].emit('audio', Buffer.from('agent reply'));
    assert.deepEqual(Array.from(children[1].args), [
        '-loglevel', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0',
        '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'
    ]);
    assert.equal(players[0].resource.stream, children[1].stdout);
    assert.equal(players[0].resource.options.inputType, 'raw');
    children[0].emit('close');
    connection.receiver.speaking.emit('start', 'caller');
    assert.equal(subscriptions.length, 2, 'next utterance starts after converter closes');
});

test('interruption stops output while keeping input, then resumes on the next audio chunk', async t => {
    const { voice, channel, connection, agents, children } = fixture(t);
    await voice.start(channel, 'caller');
    connection.receiver.speaking.emit('start', 'caller');
    agents[0].emit('audio', Buffer.from('reply'));
    agents[0].emit('interruption');
    assert.equal(children[0].killed, undefined);
    assert.equal(children[1].killed, true);
    agents[0].emit('audio', Buffer.from('new reply'));
    assert.equal(children.length, 3);
    assert.equal(voice.stop('guild'), true);
    assert.equal(voice.stop('guild'), false);
    assert.equal(connection.destroyed, true);
    assert.equal(agents[0].disconnected, true);
    assert.equal(connection.receiver.speaking.listenerCount('start'), 0);
    assert.ok(children.every(child => child.killed));
    agents[0].emit('audio', Buffer.from('late'));
    connection.receiver.speaking.emit('start', 'caller');
    assert.equal(children.length, 3);
});

test('unsupported audio formats reject startup and clean up the session', async t => {
    const { voice, channel, connection, agents } = fixture(t, { user_input_audio_format: 'ulaw_8000' });
    await assert.rejects(voice.start(channel, 'caller'), /Unsupported ElevenLabs audio format/);
    assert.equal(connection.destroyed, true);
    assert.equal(agents[0].disconnected, true);
    assert.equal(voice.stop('guild'), false);
});

test('duplicate sessions are rejected and the three-minute timeout stops the active session', async t => {
    const { voice, channel, connection, timers } = fixture(t);
    await voice.start(channel, 'caller');
    await assert.rejects(voice.start(channel, 'caller'), /Server đã có phiên trò chuyện/);
    assert.equal(timers.find(timer => timer.delay === 15_000).cleared, true);
    timers.find(timer => timer.delay === 180_000).callback();
    assert.equal(connection.destroyed, true);
    assert.equal(voice.stop('guild'), false);
});

test('audio conversion errors clean up the whole session', async t => {
    const { voice, channel, agents, children, connection } = fixture(t);
    await voice.start(channel, 'caller');
    agents[0].emit('audio', Buffer.from('reply'));
    children[0].emit('error', new Error('converter failed'));
    assert.equal(connection.destroyed, true);
    assert.equal(children[0].killed, true);
    assert.equal(voice.stop('guild'), false);
});
