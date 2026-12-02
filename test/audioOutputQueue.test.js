const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const AudioOutputQueue = require('../src/services/audioOutputQueue');

test('waits for drain and preserves chunks in order', () => {
    const stream = new EventEmitter();
    const received = [];
    stream.write = chunk => { received.push(chunk.toString()); return received.length !== 1; };
    const queue = new AudioOutputQueue(stream);
    assert.equal(queue.write(Buffer.from('a')), true);
    assert.equal(queue.write(Buffer.from('b')), true);
    assert.equal(queue.write(Buffer.from('c')), true);
    assert.deepEqual(received, ['a']);
    stream.emit('drain');
    assert.deepEqual(received, ['a', 'b', 'c']);
    queue.close();
});

test('bounds queued data and clears pending audio on close', () => {
    const stream = new EventEmitter();
    const received = [];
    stream.write = chunk => { received.push(chunk.toString()); return false; };
    const queue = new AudioOutputQueue(stream, 2);
    queue.write(Buffer.from('a'));
    assert.equal(queue.write(Buffer.from('bc')), true);
    assert.equal(queue.write(Buffer.from('d')), false);
    queue.close();
    stream.emit('drain');
    assert.deepEqual(received, ['a']);
    assert.equal(queue.write(Buffer.from('e')), false);
});
