export type Profile = {
    readonly department: string;
    readonly entranceYear: number;
};

export type IdentitySources = {
    readonly profile: Profile | null;
    readonly customImport?: { readonly departments: readonly string[]; readonly entranceYear?: number };
    readonly globalOverride?: Partial<Profile>;
    readonly guildOverride?: Partial<Profile>;
};

export type Identity =
    | { readonly kind: 'unverified' }
    | { readonly kind: 'verified'; readonly departments: readonly string[]; readonly entranceYear: number };

// Accounts created during Waterloo's Office 365 migration represent earlier cohorts.
// Only Microsoft timestamps use this convention. An explicitly chosen 2020 stays 2020.
export function microsoftEntranceYear(createdAt: Date): number {
    const year = createdAt.getUTCFullYear();
    return year === 2020 && createdAt.getUTCMonth() < 5 ? 2019 : year;
}

export function resolveIdentity({ profile, customImport, globalOverride, guildOverride }: IdentitySources): Identity {
    const department = guildOverride?.department ?? globalOverride?.department;
    const entranceYear = guildOverride?.entranceYear ?? globalOverride?.entranceYear;

    // An import can refine a linked profile but can never establish eligibility.
    if (!profile) {
        if (!department || entranceYear === undefined) return { kind: 'unverified' };
        return { kind: 'verified', departments: [department], entranceYear };
    }

    return {
        kind: 'verified',
        departments: department ? [department] : [profile.department, ...(customImport?.departments ?? [])],
        entranceYear: entranceYear ?? customImport?.entranceYear ?? profile.entranceYear,
    };
}
