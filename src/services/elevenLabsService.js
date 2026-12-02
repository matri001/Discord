const WebSocket = require("ws");
const EventEmitter = require("node:events");

class ElevenLabsService extends EventEmitter {

    constructor() {
        super();

        this.apiKey = process.env.ELEVENLABS_API_KEY;
        this.agentId = process.env.ELEVENLABS_AGENT_ID;
        this.ws = null;
    }

    async getSignedUrl() {

        if (!this.apiKey || !this.agentId) {
            throw new Error('Missing ELEVENLABS_API_KEY or ELEVENLABS_AGENT_ID');
        }

        const url =
            "https://api.elevenlabs.io/v1/convai/" +
            "conversation/get-signed-url" +
            `?agent_id=${encodeURIComponent(this.agentId)}`;

        const response = await fetch(url, {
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

    async connect() {

        const signedUrl = await this.getSignedUrl();

        this.ws = new WebSocket(signedUrl);

        this.ws.on("open", () => {

            console.log("[ElevenLabs] Connected");

            this.send({
                type: "conversation_initiation_client_data"
            });
        });

        this.ws.on("message", (rawData) => {

            try {
                const data = JSON.parse(rawData.toString());
                this.handleMessage(data);

            } catch (error) {
                console.error(error);
            }
        });

        this.ws.on("error", (error) => {
            console.error("[ElevenLabs]", error);
            this.emit("connectionError", error);
        });

        this.ws.on("close", (code) => {
            console.log(`[ElevenLabs] Disconnected (code ${code})`);
            this.emit("disconnected");
        });
    }

    handleMessage(data) {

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

        if (
            this.ws &&
            this.ws.readyState === WebSocket.OPEN
        ) {
            this.ws.send(JSON.stringify(data));
        }
    }

    sendAudio(buffer) {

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

        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
    }
}

module.exports = ElevenLabsService;
