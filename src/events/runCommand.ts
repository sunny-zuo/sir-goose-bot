import { recordCommandError } from '#src/observability/metrics';
import { logger } from '#util/logger';

// Permission denials and invalid arguments exit before this point.
export async function runCommand(
    kind: 'slash' | 'menu' | 'message',
    command: string,
    server: string | undefined,
    execute: () => Promise<unknown>
) {
    try {
        await execute();
    } catch (err) {
        recordCommandError(kind);
        logger.error({ err, kind, command, server }, 'Command failed');
    }
}
