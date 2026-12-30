import { IdentitySources, microsoftEntranceYear, resolveIdentity } from './identity';

const profile = { department: 'SE', entranceYear: 2023 };
const customImport = { departments: ['CS'], entranceYear: 2022 };

describe('resolveIdentity', () => {
    const cases: [string, IdentitySources, string[], number][] = [
        ['uses the verified profile', { profile }, ['SE'], 2023],
        ['adds departments and replaces the profile year from imports', { profile, customImport }, ['SE', 'CS'], 2022],
        [
            'keeps imported departments on a year override',
            { profile, customImport, guildOverride: { entranceYear: 2020 } },
            ['SE', 'CS'],
            2020,
        ],
        [
            'replaces all departments but keeps the imported year',
            { profile, customImport, globalOverride: { department: 'ECE' } },
            ['ECE'],
            2022,
        ],
        ['inherits the missing guild year', { profile, globalOverride: profile, guildOverride: { department: 'Arts' } }, ['Arts'], 2023],
        [
            'inherits the missing guild department',
            { profile, globalOverride: { department: 'CS' }, guildOverride: { entranceYear: 2024 } },
            ['CS'],
            2024,
        ],
        ['accepts a complete guild override alone', { profile: null, guildOverride: profile }, ['SE'], 2023],
        ['accepts a complete global override alone', { profile: null, globalOverride: profile }, ['SE'], 2023],
        [
            'combines complementary overrides without a profile',
            { profile: null, globalOverride: { entranceYear: 2022 }, guildOverride: { department: 'CS' } },
            ['CS'],
            2022,
        ],
        [
            'uses the guild override even with a complete global override',
            { profile: null, globalOverride: profile, guildOverride: { department: 'ECE', entranceYear: 2024 } },
            ['ECE'],
            2024,
        ],
    ];

    it.each(cases)('%s', (_, sources, departments, entranceYear) => {
        expect(resolveIdentity(sources)).toEqual({ kind: 'verified', departments, entranceYear });
    });

    it.each([
        { profile: null },
        { profile: null, customImport },
        { profile: null, guildOverride: { department: 'CS' }, customImport },
        { profile: null, globalOverride: { entranceYear: 2022 }, customImport },
    ])('does not grant eligibility from incomplete sources %j', (sources) => {
        expect(resolveIdentity(sources)).toEqual({ kind: 'unverified' });
    });

    it('does not leak inherited data between previews and execution', () => {
        const guildOverride = Object.freeze({ department: 'ECE' });
        const before = resolveIdentity({ profile, guildOverride, globalOverride: { entranceYear: 2021 } });
        const after = resolveIdentity({ profile, guildOverride });
        expect(before).toMatchObject({ entranceYear: 2021 });
        expect(after).toMatchObject({ entranceYear: 2023 });
    });
});

it.each([
    ['2018-04-01T00:00:00Z', 2018],
    ['2020-01-01T00:00:00Z', 2019],
    ['2020-05-31T23:59:59Z', 2019],
    ['2020-06-01T00:00:00Z', 2020],
    ['2021-05-01T00:00:00Z', 2021],
])('maps the Microsoft timestamp %s to %i independently of the host timezone', (date, year) => {
    expect(microsoftEntranceYear(new Date(date))).toBe(year);
});
