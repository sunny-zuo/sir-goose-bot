import { Collection } from 'discord.js';
import AdminConfigModel, { AdminConfig, AdminConfigEntry } from '#models/adminConfig.model';
import { logger } from '#util/logger';

// known admin config cache flags and their uses
export enum FLAGS {
    // true/false string that controls whether or not to apply guild whitelist for verification overrides
    VERIFY_OVERRIDE_PREVIEW = 'verify-override-preview',
    // comma separated list of guilds with access to verification overrides
    VERIFY_OVERRIDE_GUILDS = 'verify-override-guilds',
    // true/false string that controls whether imports of unverified rules should be allowed
    ENABLE_UNVERIFIED_RULES = 'enable-unverified-rules',
}

export class AdminConfigCache {
    static FLAGS = FLAGS;

    private static _cache = new Collection<string, AdminConfigEntry>();
    private static _isLoaded = false;

    /**
     * Retrieves a single configuration value by key
     * @param key The configuration key to retrieve
     * @param def Optional default value if not found
     * @returns The configuration value as a string, or null if not found
     */
    static async getConfig(key: string): Promise<string | null>;
    static async getConfig(key: string, def?: string): Promise<string>;
    static async getConfig(key: string, def?: string): Promise<string | null> {
        await this.ensureCacheLoaded();

        const entry = this._cache.get(key);
        return entry ? entry.value : (def ?? null);
    }

    /**
     * Retrieves all configuration entries
     * @returns Record of all configuration entries with their metadata
     */
    static async getAllConfigs(): Promise<Record<string, AdminConfigEntry>> {
        await this.ensureCacheLoaded();

        const configs: Record<string, AdminConfigEntry> = {};
        this._cache.forEach((entry, key) => {
            configs[key] = entry;
        });

        return configs;
    }

    /**
     * Creates or updates a configuration entry
     * @param key The configuration key
     * @param value The configuration value
     * @param comment Optional comment describing the configuration
     */
    static async setConfig(key: string, value: string, comment?: string): Promise<void> {
        await this.ensureCacheLoaded();
        const entry: AdminConfigEntry = {
            value,
            comment,
            updatedAt: new Date(),
        };

        // Publish a rollout change only after it is durable. Leave other flags alone.
        await this.updateDatabase({ $set: { [`configs.${key}`]: entry } });
        this._cache.set(key, entry);
    }

    /**
     * Deletes a configuration entry
     * @param key The configuration key to delete
     */
    static async deleteConfig(key: string): Promise<void> {
        await this.ensureCacheLoaded();
        if (!this._cache.has(key)) return;
        await this.updateDatabase({ $unset: { [`configs.${key}`]: 1 } });
        this._cache.delete(key);
    }

    /**
     * Reloads the cache from the database
     */
    static async reloadCache(): Promise<void> {
        // A failed lookup must never look like a missing preview flag.
        const config = await AdminConfigModel.findOne();
        this.updateCache(config ?? { configs: new Map() });
    }

    /**
     * Updates the cache with new data (used by model post-save hook)
     * @param adminConfig The updated admin config document
     */
    static updateCache(adminConfig: AdminConfig): void {
        this._cache.clear();

        if (adminConfig.configs) {
            adminConfig.configs.forEach((entry, key) => {
                this._cache.set(key, entry);
            });
        }

        this._isLoaded = true;
    }

    /**
     * Ensures the cache is loaded from database if empty
     */
    private static async ensureCacheLoaded(): Promise<void> {
        if (!this._isLoaded) {
            await this.reloadCache();
        }
    }

    private static async updateDatabase(change: { $set: Record<string, AdminConfigEntry> } | { $unset: Record<string, 1> }): Promise<void> {
        try {
            await AdminConfigModel.findOneAndUpdate({}, change, { upsert: true });
        } catch (error) {
            logger.error(error, 'Failed to update admin configs in database');
            throw error;
        }
    }

    /**
     * Test helper method to reset cache state
     * @internal This method is only intended for testing purposes
     */
    static _resetCacheForTesting(): void {
        this._cache.clear();
        this._isLoaded = false;
    }
}
