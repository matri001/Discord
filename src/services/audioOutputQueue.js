// stream.write() trả false vẫn có nghĩa là đã nhận chunk hiện tại.
// Tạm xếp các chunk tiếp theo vào hàng đợi, chờ drain rồi mới ghi tiếp để giữ đúng thứ tự.
class AudioOutputQueue {
    constructor(stream, maxBytes = 4 * 1024 * 1024) {
        this.stream = stream;
        this.maxBytes = maxBytes;
        this.queue = [];
        this.queuedBytes = 0;
        this.blocked = false;
        this.closed = false;
        this.onDrain = () => this.flush();
        stream.on('drain', this.onDrain);
    }

    write(chunk) {
        if (this.closed) return false;
        if (!this.blocked) {
            this.blocked = !this.stream.write(chunk);
            return true;
        }
        if (this.queuedBytes + chunk.length > this.maxBytes) return false;
        this.queue.push(chunk);
        this.queuedBytes += chunk.length;
        return true;
    }

    flush() {
        if (this.closed) return;
        this.blocked = false;
        while (!this.blocked && this.queue.length) {
            const chunk = this.queue.shift();
            this.queuedBytes -= chunk.length;
            this.blocked = !this.stream.write(chunk);
        }
    }

    close() {
        this.closed = true;
        this.stream.removeListener('drain', this.onDrain);
        this.queue.length = 0;
        this.queuedBytes = 0;
    }
}

module.exports = AudioOutputQueue;
