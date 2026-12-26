const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');

module.exports = function loadModule(relativePath, overrides = {}, globals = {}) {
    const filename = resolve(__dirname, '../../src', relativePath);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    runInNewContext(readFileSync(filename, 'utf8'), {
        module,
        exports: module.exports,
        __dirname: resolve(filename, '..'),
        require(name) {
            return Object.hasOwn(overrides, name) ? overrides[name] : localRequire(name);
        },
        console: { log() {}, error() {} },
        process,
        Buffer,
        setTimeout,
        clearTimeout,
        AbortController,
        AbortSignal,
        ...globals
    }, { filename });
    return module.exports;
};
