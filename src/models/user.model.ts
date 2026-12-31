import { Snowflake } from 'discord.js';
import { Schema, model } from 'mongoose';

export interface User {
    discordId: string;
    verified: boolean;
    uwid?: string;
    givenName?: string;
    surname?: string;
    department?: string;
    o365CreatedDate?: Date;
    refreshToken?: string;
    refreshTokenClientId?: string;
    verifyRequestedAt?: Date;
    verifyLinkHash?: string;
    verifyAttempts?: { stateHash: string; verifier: string; clientId?: string }[];
    verifyRequestedServerId?: Snowflake;
    verifiedAt?: Date;
    verifiedClickedAt?: Date;
}

const schema = new Schema<User>(
    {
        discordId: { type: String, required: true },
        verified: { type: Boolean, required: true },
        uwid: String,
        givenName: String,
        surname: String,
        department: String,
        o365CreatedDate: Date,
        refreshToken: String,
        refreshTokenClientId: String,
        verifyRequestedAt: Date,
        verifyLinkHash: { type: String, select: false, index: true, sparse: true },
        verifyAttempts: {
            type: [
                { _id: false, stateHash: { type: String, required: true }, verifier: { type: String, required: true }, clientId: String },
            ],
            select: false,
            default: undefined,
        },
        verifyRequestedServerId: String,
        verifiedAt: Date,
        verifiedClickedAt: Date,
    },
    {
        timestamps: true,
    }
);

schema.index({ 'verifyAttempts.stateHash': 1 }, { sparse: true });

// Concurrent first requests can both try to insert a profile. Protect pending links
// without requiring historical profiles to be deduplicated during this rollout.
schema.index(
    { discordId: 1 },
    {
        name: 'one_pending_link_per_discord_user',
        unique: true,
        partialFilterExpression: { verifyLinkHash: { $exists: true } },
    }
);

const UserModel = model<User>('User', schema);

export default UserModel;
