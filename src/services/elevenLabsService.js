const WebSocket = require("ws");
const EventEmitter = require("node:events");

class ElevenLabsService extends EventEmitter {
    constructor() {
        super();
        this.apiKey = process.env.ELEVENLABS_API_KEY;
        this.agentId = process.env.ELEVENLABS_AGENT_ID;
        this.ws = null;
    }

    async getSignedUrl(signal) {
        // Đổi API key lấy URL có chữ ký để mở kết nối hội thoại WebSocket.
        if (!this.apiKey || !this.agentId) {
            throw new Error('Missing ELEVENLABS_API_KEY or ELEVENLABS_AGENT_ID');
        }
        const url =
            "https://api.elevenlabs.io/v1/convai/" +
            "conversation/get-signed-url" +
            `?agent_id=${encodeURIComponent(this.agentId)}`;
        const response = await fetch(url, {
            signal,
            headers: {
                "xi-api-key": this.apiKey
            }
        });
        if (!response.ok) {
            throw new Error(
                `ElevenLabs HTTP ${response.status}`
            );
        }
        const data = await response.json();
        if (!data.signed_url) throw new Error('ElevenLabs returned no signed URL');
        return data.signed_url;
    }

    async connect(signal) {
        signal?.throwIfAborted();
        const signedUrl = await this.getSignedUrl(signal);
        // Người dùng có thể /leave trong lúc lấy URL; khi đó không mở socket mới.
        signal?.throwIfAborted();
        const socket = new WebSocket(signedUrl);
        this.ws = socket;
        // Mỗi callback chỉ xử lý socket hiện tại, bỏ qua sự kiện đến muộn từ socket cũ.
        socket.on("open", () => {
            if (this.ws !== socket) 
                return;
            console.log("[ElevenLabs] Connected");
            this.send({
                type: "conversation_initiation_client_data"
            });
        });
        socket.on("message", (rawData) => {
            if (this.ws !== socket) return;
            try {
                const data = JSON.parse(rawData.toString());
                this.handleMessage(data);
            } catch (error) {
                console.error(error);
            }
        });
        socket.on("error", (error) => {
            if (this.ws !== socket) 
                return;
            console.error("[ElevenLabs]", error);
            this.emit("connectionError", error);
        });
        socket.on("close", (code) => {
            if (this.ws !== socket) 
                return;
            this.ws = null;
            console.log(`[ElevenLabs] Disconnected (code ${code})`);
            this.emit("disconnected");
        });
    }

    handleMessage(data) {
        // Đổi thông điệp ElevenLabs thành sự kiện để voiceService xử lý audio và ngắt lời.
        switch (data.type) {
            case "conversation_initiation_metadata":
                this.emit(
                    "metadata",
                    data.conversation_initiation_metadata_event
                );
                break;
            case "ping":
                this.send({
                    type: "pong",
                    event_id: data.ping_event.event_id
                });
                break;
            case "user_transcript":
                this.emit(
                    "transcript",
                    data.user_transcription_event.user_transcript
                );
                break;
            case "agent_response":
                this.emit(
                    "response",
                    data.agent_response_event.agent_response
                );
                break;
            case "audio":
                this.emit(
                    "audio",
                    Buffer.from(
                        data.audio_event.audio_base_64,
                        "base64"
                    )
                );
                break;
            case "interruption":
                this.emit("interruption");
                break;
        }
    }

    send(data) {
        if (this.ws &&this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    }

    sendAudio(buffer) {
        // Giao thức ElevenLabs nhận audio dưới dạng chuỗi base64 trong JSON.
        this.send({
            user_audio_chunk: buffer.toString("base64")
        });
    }

    sendText(text) {
        this.send({
            type: "user_message",
            text
        });
    }

    disconnect() {
        const socket = this.ws;
        // Bỏ tham chiếu trước khi đóng để sự kiện close đến muộn không ảnh hưởng phiên mới.
        this.ws = null;
        socket?.close();
    }
}

module.exports = ElevenLabsService;
