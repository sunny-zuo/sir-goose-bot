import { RESTJSONErrorCodes } from 'discord.js';

// Discord and database errors can include request bodies, credentials or messages.
// Only return categories we recognize, never properties supplied by the caller.
export function errorCategory(error: unknown) {
    if (!error || typeof error !== 'object') return 'unknown';
    if ('code' in error) {
        switch (error.code) {
            case RESTJSONErrorCodes.MissingAccess:
                return 'missing_access';
            case RESTJSONErrorCodes.MissingPermissions:
                return 'missing_permissions';
            case RESTJSONErrorCodes.UnknownRole:
                return 'unknown_role';
            case RESTJSONErrorCodes.UnknownMember:
                return 'unknown_member';
            case RESTJSONErrorCodes.UnknownMessage:
                return 'unknown_message';
            case RESTJSONErrorCodes.UnknownInteraction:
                return 'unknown_interaction';
            case RESTJSONErrorCodes.CannotSendMessagesToThisUser:
                return 'dms_closed';
            case 'TokenInvalid':
                return 'invalid_discord_token';
            case 'EADDRINUSE':
                return 'port_in_use';
            case 'ECONNRESET':
            case 'ECONNREFUSED':
            case 'ENOTFOUND':
                return 'connection';
            case 'ETIMEDOUT':
                return 'timeout';
            case 11000:
                return 'duplicate_record';
        }
    }
    if ('name' in error) {
        switch (error.name) {
            case 'TimeoutError':
            case 'AbortError':
                return 'timeout';
            case 'MongoServerSelectionError':
            case 'MongooseServerSelectionError':
            case 'MongoNetworkError':
                return 'database_connection';
        }
    }
    return 'unknown';
}
