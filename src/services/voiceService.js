const { spawn } = require("node:child_process");
const { PassThrough } = require("node:stream");
const ffmpeg = require("ffmpeg-static");
const prism = require("prism-media");
const {
    joinVoiceChannel,
    entersState,
    VoiceConnectionStatus,
    EndBehaviorType,
    createAudioPlayer,
    createAudioResource,
    StreamType,
} = require("@discordjs/voice");
const ElevenLabsService = require("./elevenLabsService");
const AudioOutputQueue = require("./audioOutputQueue");

const sessions = new Map();

function stop(guildId) {
    const session = sessions.get(guildId);
    if (!session) 
        return false;
    sessions.delete(guildId);
    clearTimeout(session.timer);

    for (const stream of session.streams) 
        stream.destroy();

    for (const child of session.children) 
        child.kill();

    session.outputQueue?.close();

    session.output?.destroy();

    session.player.stop(true);

    session.agent.disconnect();

    session.connection.destroy();

    return true;
}

async function start(channel, userId) {
    const guildId = channel.guild.id;
    if (sessions.has(guildId)) throw new Error("Server đã có phiên trò chuyện.");

    const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: false,
    });
    // ElevenLabs can pause between turns. Keep the player alive with Discord
    // silence frames until the session's three-minute timeout expires.
    const session = {
        connection,
        player: createAudioPlayer({ behaviors: { maxMissedFrames: 10_000 } }),
        agent: new ElevenLabsService(),
        streams: new Set(),
        children: new Set(),
    };
    sessions.set(guildId, session);
    // Cap duration locally even if the remote configuration changes.
    session.timer = setTimeout(() => stop(guildId), 180_000);
    session.player.on("stateChange", (oldState, newState) => {
        if (oldState.status !== newState.status) {
            console.log(`[Voice player] ${oldState.status} -> ${newState.status}`);
        }
    });

    session.player.on("error", (error) => {
        console.error("[Voice player]", error);
        stop(guildId);
    });

    session.agent.on("connectionError", (error) => {
        console.error("[ElevenLabs]", error);
        stop(guildId);
    });

    session.agent.on("disconnected", () => stop(guildId));
    connection.on("error", (error) => {
        console.error("[Voice connection]", error);
        stop(guildId);
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
        console.log("[Voice] Discord connection disconnected");
        stop(guildId);
    });

    try {
        await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
        if (!sessions.has(guildId)) throw new Error("Phiên voice đã kết thúc.");
        connection.subscribe(session.player);
        const metadata = new Promise((resolve, reject) => {
            const timeout = setTimeout(
                () => reject(new Error("ElevenLabs metadata timeout")),
                15_000,
            );

            session.agent.once("metadata", (value) => {
                clearTimeout(timeout);
                resolve(value);
            });

            session.agent.once("connectionError", (error) => {
                clearTimeout(timeout);
                reject(error);
            });

            session.agent.once("disconnected", () => {
                clearTimeout(timeout);
                reject(new Error("ElevenLabs disconnected"));
            });
        });
        // Attach rejection handling before starting the asynchronous connection.
        const connecting = session.agent.connect();
        const [formats] = await Promise.all([metadata, connecting]);

        if (!sessions.has(guildId)) 
            throw new Error("Phiên voice đã kết thúc.");

        const inputRate = /^pcm_(\d+)$/.exec(formats.user_input_audio_format || "");
        const outputRate = /^pcm_(\d+)$/.exec(
            formats.agent_output_audio_format || "",
        );

        if (!inputRate || !outputRate)
            throw new Error("Unsupported ElevenLabs audio format");

        function beginOutput() {
            const output = new PassThrough();
            const converter = spawn(ffmpeg, [
                "-loglevel",
                "error",
                "-f",
                "s16le",
                "-ar",
                outputRate[1],
                "-ac",
                "1",
                "-i",
                "pipe:0",
                "-f",
                "s16le",
                "-ar",
                "48000",
                "-ac",
                "2",
                "pipe:1",
            ]);
            session.output = output;
            session.outputQueue = new AudioOutputQueue(output);
            session.children.add(converter);

            converter.once("close", () => session.children.delete(converter));

            converter.on("error", (error) => {
                console.error("[Audio output]", error);
                stop(guildId);
            });

            output.pipe(converter.stdin);

            converter.stdin.on("error", () => { });
            session.player.play(
                createAudioResource(converter.stdout, { inputType: StreamType.Raw }),
            );
        }

        session.agent.on("audio", (audio) => {
            if (!session.output || session.output.destroyed) 
                beginOutput();
            if (!session.outputQueue.write(audio)) {
                console.error("[Voice] Audio queue limit exceeded");
                stop(guildId);
            }
        });
        session.agent.on("interruption", () => {
            session.player.stop(true);
            session.outputQueue?.close();
            session.output?.destroy();
            for (const child of session.children)
                if (child !== session.inputChild) child.kill();
            session.output = null;
            session.outputQueue = null;
        });
        connection.receiver.speaking.on("start", (speakerId) => {
            if (speakerId !== userId || session.inputChild) return;
            const opus = connection.receiver.subscribe(speakerId, {
                end: { behavior: EndBehaviorType.AfterSilence, duration: 500 },
            });
            const decoder = new prism.opus.Decoder({
                rate: 48000,
                channels: 2,
                frameSize: 960,
            });
            const converter = spawn(ffmpeg, [
                "-loglevel",
                "error",
                "-f",
                "s16le",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-i",
                "pipe:0",
                "-f",
                "s16le",
                "-ar",
                inputRate[1],
                "-ac",
                "1",
                "pipe:1",
            ]);
            session.inputChild = converter;
            session.children.add(converter);
            session.streams.add(opus);
            session.streams.add(decoder);
            opus.pipe(decoder).pipe(converter.stdin);
            converter.stdout.on("data", (chunk) => session.agent.sendAudio(chunk));
            const fail = (error) => {
                console.error("[Voice input]", error);
                stop(guildId);
            };
            opus.on("error", fail);
            decoder.on("error", fail);
            converter.on("error", fail);
            converter.stdin.on("error", () => { });
            converter.once("close", () => {
                session.children.delete(converter);
                session.inputChild = null;
                session.streams.delete(opus);
                session.streams.delete(decoder);
            });
        });
    } catch (error) {
        stop(guildId);
        throw error;
    }
}

module.exports = { start, stop };
