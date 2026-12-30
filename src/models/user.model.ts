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
    verifyRequestedAt?: Date;
    verifyLinkHash?: string;
    verifyStateHash?: string;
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
        verifyRequestedAt: Date,
        verifyLinkHash: { type: String, select: false, index: true, sparse: true },
        verifyStateHash: { type: String, select: false, index: true, sparse: true },
        verifyRequestedServerId: String,
        verifiedAt: Date,
        verifiedClickedAt: Date,
    },
    {
        timestamps: true,
    }
);

const UserModel = model<User>('User', schema);

export default UserModel;
