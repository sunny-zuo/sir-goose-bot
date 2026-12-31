export const departments = [
    { code: 'ART/Arts Accounting and Finance', name: 'Accounting and Financial Management', aliases: 'AFM' },
    { code: 'Alumni', name: 'Alumni' },
    { code: 'ENG/Architectural Engineering', name: 'Architectural Engineering', aliases: 'ArchEng' },
    { code: 'ENG/Architecture', name: 'Architecture' },
    { code: 'ART/Arts', name: 'Arts', except: 'AFM' },
    { code: 'ENG/Engineering', name: 'Biomedical, Nanotechnology and Geological Engineering', aliases: 'BME Nano GeoE' },
    { code: 'ENG/Chemical', name: 'Chemical Engineering', aliases: 'ChE ChemEng' },
    { code: 'ENG/Civil & Environmental', name: 'Civil and Environmental Engineering', aliases: 'CivE EnvE' },
    { code: 'MAT/Mathematics Computer Science', name: 'Computer Science', aliases: 'CS' },
    { code: 'ENG/Electrical and Computer', name: 'Electrical and Computer Engineering', aliases: 'ECE EE CE' },
    { code: 'ENV/Environment', name: 'Environment' },
    { code: 'HLTH/Faculty of Health', name: 'Health' },
    { code: 'ENG/MGMT Management Sciences', name: 'Management Engineering', aliases: 'Mgmt' },
    { code: 'MAT/Mathematics', name: 'Mathematics', except: 'Computer Science' },
    { code: 'ENG/Mechanical & Mechatronics', name: 'Mechanical and Mechatronics Engineering', aliases: 'Mech Tron' },
    { code: 'SCI/Science Optometry', name: 'Optometry' },
    { code: 'SCI/Science Pharmacy', name: 'Pharmacy' },
    { code: 'SCI/Science', name: 'Science', except: 'Pharmacy and Optometry' },
    { code: 'VPA/Software Engineering', name: 'Software Engineering', aliases: 'SE' },
    { code: 'ENG/Systems Design', name: 'Systems Design Engineering', aliases: 'SYDE' },
];
// These are shortcuts for matching the start of a code, not additional department values.
export const prefixes = [
    { code: 'ART/', name: 'Arts (including AFM)' },
    { code: 'ENG/', name: 'Engineering', except: 'Software Engineering' },
    { code: 'ENV/', name: 'Environment' },
    { code: 'HLTH/', name: 'Health' },
    { code: 'MAT/', name: 'Mathematics (including Computer Science)' },
    { code: 'SCI/', name: 'Science (including Pharmacy and Optometry)' },
    { code: 'VPA/', name: 'Software Engineering' },
    { code: 'CUSTOM/', name: 'Custom imports' },
];
// These are historical roster tags, separate from Waterloo profile departments.
const tags = ['BME 26', 'BME 27', 'CivE 26', 'MECH 26', 'MECH 27', 'SE', 'TRON 26', 'TRON 27'];
export const customImports = tags.map((tag) => ({ code: `CUSTOM/${tag}`, name: tag }));
export function departmentName({ name, except }) {
    return except ? `${name} (except ${except})` : name;
}
// An exact code or program name takes priority over longer codes sharing its prefix.
export function searchDepartments(entries, query) {
    const text = query.trim().toLowerCase();
    if (!text)
        return { results: entries };
    const terms = text.split(/[^a-z0-9]+/).filter(Boolean);
    const results = [];
    let exact;
    for (const entry of entries) {
        const { name, code, aliases = '' } = entry;
        if ([code, name, ...aliases.split(' ')].some((label) => label.toLowerCase() === text)) {
            exact = entry;
            results.unshift(entry);
        }
        else if (text.includes('/')) {
            if (code.toLowerCase().startsWith(text))
                results.push(entry);
        }
        else if (terms.length) {
            const words = `${name} ${code} ${aliases}`.toLowerCase().split(/[^a-z0-9]+/);
            if (terms.every((term) => words.some((word) => word.startsWith(term))))
                results.push(entry);
        }
    }
    return { results, exact };
}
