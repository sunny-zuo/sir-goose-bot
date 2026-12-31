const assert = require('node:assert/strict');
const { Events } = require('discord.js');
const Client = require('#src/Client').default;
const { logger } = require('#util/logger');

async function checkClient() {
    logger.level = 'warn';
    const client = new Client({ intents: [] });
    try {
        assert.equal(client.listenerCount(Events.ClientReady), 1, 'Expected one ready handler');
        assert(client.chatCommands.has('verify'), 'Missing /verify');

        // The loader logs constructor failures and duplicate names overwrite earlier commands.
        const registries = [
            ['chat', client.chatCommands, require('#commands/chat/index').default],
            ['message', client.messageContextMenuCommands, require('#commands/contextMenu/message/index').default],
            ['user', client.userContextMenuCommands, require('#commands/contextMenu/user/index').default],
        ];
        for (const [kind, loaded, registered] of registries) {
            assert.equal(loaded.size, registered.length, `Check ${kind} commands for failed constructors or duplicate names`);
        }
        console.log('Loaded the compiled Discord client and command registries without logging in.');
    } finally {
        await client.destroy();
    }
}

checkClient().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
