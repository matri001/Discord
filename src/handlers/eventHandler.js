
const fs = require('node:fs');
const path = require('node:path');

module.exports = function loadEvents(client) {
    const eventsPath = path.join(__dirname, '../events');

    const eventFiles = fs.readdirSync(eventsPath)
        .filter(file => file.endsWith('.js'));

    for (const file of eventFiles) {
        const filePath = path.join(eventsPath, file);
        const event = require(filePath);

        const listener = (...args) => event.execute(...args);
        // Sự kiện có once chỉ chạy một lần; các sự kiện khác tiếp tục lắng nghe.
        if (event.once) {
            client.once(event.name, listener);
        } else {
            client.on(event.name, listener);
        }
        console.log(`Loaded event: ${event.name}`);
    }
};
