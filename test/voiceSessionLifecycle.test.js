const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

function loadService(file, overrides, globals = {}) {
    const filename = resolve(__dirname, "../src/services", file);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    runInNewContext(readFileSync(filename, "utf8"), {
        module,
        require(name) {
            return Object.hasOwn(overrides, name)
                ? overrides[name]
                : localRequire(name);
        },
        console: { log() {}, error() {} },
        setTimeout,
        clearTimeout,
        AbortController,
        ...globals,
    }, { filename });
    return module.exports;
}

function fixture(t) {
    const requests = [];
    const sockets = [];
    const connections = [];

    class Socket extends EventEmitter {
        static OPEN = 1;
        readyState = 0;
        closed = false;
        sent = [];

        constructor(url) {
            super();
            this.url = url;
            sockets.push(this);
        }

        open() {
            this.readyState = Socket.OPEN;
            this.emit("open");
        }

        send(data) {
            this.sent.push(JSON.parse(data));
        }

        close() {
            this.closed = true;
            this.readyState = 2;
            // Simulate ws delivering the close event later.
        }

        metadata() {
            this.emit("message", JSON.stringify({
                type: "conversation_initiation_metadata",
                conversation_initiation_metadata_event: {
                    user_input_audio_format: "pcm_16000",
                    agent_output_audio_format: "pcm_16000",
                },
            }));
        }
    }

    const ElevenLabsService = loadService("elevenLabsService.js", { ws: Socket }, {
        process: { env: { ELEVENLABS_API_KEY: "stub", ELEVENLABS_AGENT_ID: "stub" } },
        fetch(_url, { signal }) {
            // Deliberately ignore abort to model an already-resolving response.
            return new Promise((resolveRequest) => {
                requests.push({
                    signal,
                    finish(id) {
                        resolveRequest({
                            ok: true,
                            json: async () => ({ signed_url: "wss://mock.invalid/" + id }),
                        });
                    },
                });
            });
        },
    });
    const voice = loadService("voiceService.js", {
        "./elevenLabsService": ElevenLabsService,
        "ffmpeg-static": null,
        "prism-media": {},
        "@discordjs/voice": {
            VoiceConnectionStatus: { Ready: "ready", Disconnected: "disconnected" },
            entersState: async () => {},
            joinVoiceChannel() {
                const connection = new EventEmitter();
                connection.receiver = { speaking: new EventEmitter() };
                connection.subscribe = () => {};
                connection.destroy = () => { connection.destroyed = true; };
                connections.push(connection);
                return connection;
            },
            createAudioPlayer() {
                const player = new EventEmitter();
                player.stop = () => {};
                return player;
            },
        },
    });
    const channel = { id: "voice", guild: { id: "guild" } };
    t.after(() => {
        voice.stop(channel.guild.id);
        for (const socket of sockets) socket.emit("close", 1000);
    });
    return { voice, channel, requests, sockets, connections };
}

const flush = () => new Promise((done) => setImmediate(done));

test("leaving during signed URL fetch does not open a stale socket", async (t) => {
    const { voice, channel, requests, sockets, connections } = fixture(t);
    const oldStart = voice.start(channel, "speaker");
    // Attach a rejection handler before stopping the session.
    oldStart.catch(() => {});
    await flush();
    assert.equal(requests.length, 1);
    assert.equal(voice.stop(channel.guild.id), true);

    const newStart = voice.start(channel, "speaker");
    newStart.catch(() => {});
    await flush();
    requests[1].finish("replacement");
    await flush();
    const replacement = sockets[0];
    replacement.open();
    replacement.metadata();
    await newStart;

    requests[0].finish("old");
    await flush();
    assert.equal(sockets.length, 1, "stopped session must not open a WebSocket");
    assert.equal(requests[0].signal.aborted, true);
    await assert.rejects(oldStart, { name: "AbortError" });
    assert.equal(replacement.closed, false);
    assert.equal(connections[1].destroyed, undefined);
    assert.equal(replacement.sent[0].type, "conversation_initiation_client_data");
});

test("late events from a closed session do not stop the replacement", async (t) => {
    const { voice, channel, requests, sockets, connections } = fixture(t);
    const oldStart = voice.start(channel, "speaker");
    oldStart.catch(() => {});
    await flush();
    requests[0].finish("old");
    await flush();
    const old = sockets[0];
    assert.equal(voice.stop(channel.guild.id), true);
    assert.equal(old.closed, true);

    const newStart = voice.start(channel, "speaker");
    newStart.catch(() => {});
    await flush();
    requests[1].finish("replacement");
    await flush();
    const replacement = sockets[1];
    replacement.open();
    replacement.metadata();
    await newStart;

    old.open();
    old.emit("error", new Error("late transport error"));
    old.emit("close", 1000);
    connections[0].emit("disconnected");
    await flush();
    assert.equal(connections[1].destroyed, undefined);
    assert.equal(replacement.closed, false);
    assert.equal(old.sent.length, 0);
    await assert.rejects(oldStart, { name: "AbortError" });
    assert.equal(voice.stop(channel.guild.id), true);
    assert.equal(replacement.closed, true);
    assert.equal(connections[1].receiver.speaking.listenerCount("start"), 0);
});
