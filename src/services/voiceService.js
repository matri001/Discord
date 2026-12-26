const { spawn } = require("node:child_process");
const { once } = require("node:events");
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

const SESSION_DURATION_MS = 180_000;
const CONNECTION_TIMEOUT_MS = 30_000;
const METADATA_TIMEOUT_MS = 15_000;

// Mỗi server chỉ có một phiên; Map lưu guildId → tài nguyên của phiên đó.
const sessions = new Map();

function stopSession(guildId, session) {
    // Callback của phiên cũ không được phép dừng phiên mới của cùng server.
    if (!session || sessions.get(guildId) !== session) 
        return false;
    sessions.delete(guildId);
    // Báo hủy cho các tác vụ đang chờ rồi thu hồi stream, FFmpeg và kết nối.
    session.abort.abort();
    clearTimeout(session.timer);
    if (session.onSpeaking) {
        session.connection.receiver.speaking.off("start", session.onSpeaking);
    }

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

function stop(guildId) {
    return stopSession(guildId, sessions.get(guildId));
}

async function start(channel, userId) {
    const guildId = channel.guild.id;
   
    if (sessions.has(guildId)) 
        throw new Error("Server đã có phiên trò chuyện.");

    const session = createSession(channel);
    sessions.set(guildId, session);
    const { signal } = session.abort;
    const stopCurrent = () => stopSession(guildId, session);
    
    // Bot tự giới hạn phiên ở 3 phút, kể cả khi cấu hình ElevenLabs thay đổi.
    session.timer = setTimeout(stopCurrent, SESSION_DURATION_MS);
    attachSessionEvents(session, stopCurrent);

    try {
        // Chờ Discord sẵn sàng, lấy định dạng ElevenLabs rồi nối hai chiều âm thanh.
        await entersState(session.connection, VoiceConnectionStatus.Ready, CONNECTION_TIMEOUT_MS);
        signal.throwIfAborted();
        session.connection.subscribe(session.player);
        const formats = await connectAgent(session);
        const { inputRate, outputRate } = parseAudioFormats(formats);
        attachOutputEvents(session, outputRate, stopCurrent);
        attachSpeakingEvents(session, userId, inputRate, stopCurrent);
    } catch (error) {
        stopCurrent();
        throw error;
    }
}

function createSession(channel) {
    const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: channel.guild.id,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: false,
    });
    // ElevenLabs có khoảng nghỉ giữa các lượt nói. Cho player chịu được khoảng
    // thiếu frame để phiên không bị ngừng phát sớm; timer vẫn giới hạn 3 phút.
    return {
        connection,
        player: createAudioPlayer({ behaviors: { maxMissedFrames: 10_000 } }),
        agent: new ElevenLabsService(),
        abort: new AbortController(),
        streams: new Set(),
        children: new Set(),
    };
}

function attachSessionEvents(session, stopCurrent) {
    const { connection } = session;
    session.player.on("stateChange", (oldState, newState) => {
        if (oldState.status !== newState.status) {
            console.log(`[Voice player] ${oldState.status} -> ${newState.status}`);
        }
    });

    session.player.on("error", (error) => {
        console.error("[Voice player]", error);
        stopCurrent();
    });

    session.agent.on("connectionError", (error) => {
        console.error("[ElevenLabs]", error);
        stopCurrent();
    });

    session.agent.on("disconnected", stopCurrent);
    connection.on("error", (error) => {
        console.error("[Voice connection]", error);
        stopCurrent();
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
        console.log("[Voice] Discord connection disconnected");
        stopCurrent();
    });
}

async function connectAgent(session) {
    const { signal } = session.abort;
    // Lắng nghe metadata trước connect để không bỏ lỡ thông báo định dạng audio.
    const metadata = once(session.agent, "metadata", { signal });
    const timeoutError = new Error("ElevenLabs metadata timeout");
    const timeout = setTimeout(() => session.abort.abort(timeoutError), METADATA_TIMEOUT_MS);
    let formats;
    try {
        [[formats]] = await Promise.all([metadata, session.agent.connect(signal)]);
    } catch (error) {
        throw signal.reason === timeoutError ? timeoutError : error;
    } finally {
        clearTimeout(timeout);
    }
    signal.throwIfAborted();

    return formats;
}

function parseAudioFormats(formats) {
    // Ví dụ pcm_16000 là PCM với tần số lấy mẫu 16.000 Hz; chỉ hỗ trợ dạng pcm_<số>.
    const inputRate = /^pcm_(\d+)$/.exec(formats.user_input_audio_format || "");
    const outputRate = /^pcm_(\d+)$/.exec(formats.agent_output_audio_format || "");
    if (!inputRate || !outputRate) {
        throw new Error("Unsupported ElevenLabs audio format");
    }
    return { inputRate: inputRate[1], outputRate: outputRate[1] };
}

function attachOutputEvents(session, outputRate, stopCurrent) {
    const { signal } = session.abort;
    session.agent.on("audio", (audio) => {
        if (signal.aborted) return;
        if (!session.output || session.output.destroyed)
            beginOutput(session, outputRate, stopCurrent);
        if (!session.outputQueue.write(audio)) {
            console.error("[Voice] Audio queue limit exceeded");
            stopCurrent();
        }
    });
    session.agent.on("interruption", () => {
        if (signal.aborted) return;
        // Khi người dùng ngắt lời, bỏ audio AI đang chờ phát nhưng giữ đường thu giọng nói.
        session.player.stop(true);
        session.outputQueue?.close();
        session.output?.destroy();
        for (const child of session.children)
            if (child !== session.inputChild) child.kill();
        session.output = null;
        session.outputQueue = null;
    });
}

function beginOutput(session, outputRate, stopCurrent) {
    // Chiều phát: PCM mono của ElevenLabs → PCM stereo 48 kHz cho Discord.
    const output = new PassThrough();
    const converter = createPcmConverter(
        { rate: outputRate, channels: "1" },
        { rate: "48000", channels: "2" },
    );
    session.output = output;
    session.outputQueue = new AudioOutputQueue(output);
    session.children.add(converter);

    converter.once("close", () => session.children.delete(converter));

    converter.on("error", (error) => {
        console.error("[Audio output]", error);
        stopCurrent();
    });

    output.pipe(converter.stdin);

    converter.stdin.on("error", () => { });
    session.player.play(
        createAudioResource(converter.stdout, { inputType: StreamType.Raw }),
    );
}

function attachSpeakingEvents(session, userId, inputRate, stopCurrent) {
    const { connection } = session;
    const { signal } = session.abort;
    session.onSpeaking = (speakerId) => {
        // Chỉ thu người gọi /join, mỗi lần chỉ có một luồng chuyển đổi đầu vào.
        if (signal.aborted || speakerId !== userId || session.inputChild) return;
        beginInput(session, speakerId, inputRate, stopCurrent);
    };
    connection.receiver.speaking.on("start", session.onSpeaking);
}

function beginInput(session, speakerId, inputRate, stopCurrent) {
    // Chiều thu: Opus Discord → PCM stereo 48 kHz → PCM mono theo định dạng ElevenLabs.
    const { connection } = session;
    const opus = connection.receiver.subscribe(speakerId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: 500 },
    });
    const decoder = new prism.opus.Decoder({
        rate: 48000,
        channels: 2,
        frameSize: 960,
    });
    const converter = createPcmConverter(
        { rate: "48000", channels: "2" },
        { rate: inputRate, channels: "1" },
    );
    session.inputChild = converter;
    session.children.add(converter);
    session.streams.add(opus);
    session.streams.add(decoder);
    opus.pipe(decoder).pipe(converter.stdin);
    converter.stdout.on("data", (chunk) => session.agent.sendAudio(chunk));
    const fail = (error) => {
        console.error("[Voice input]", error);
        stopCurrent();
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
}

function createPcmConverter(input, output) {
    // FFmpeg đọc PCM từ stdin (pipe:0) và trả PCM đã đổi định dạng qua stdout (pipe:1).
    return spawn(ffmpeg, [
        "-loglevel", "error",
        "-f", "s16le", "-ar", input.rate, "-ac", input.channels,
        "-i", "pipe:0",
        "-f", "s16le", "-ar", output.rate, "-ac", output.channels,
        "pipe:1",
    ]);
}

module.exports = { start, stop };
