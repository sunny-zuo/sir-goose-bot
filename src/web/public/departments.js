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
// These are historical roster tags, separate from Waterloo profile departments.
const tags = ['BME 26', 'BME 27', 'CivE 26', 'MECH 26', 'MECH 27', 'SE', 'TRON 26', 'TRON 27'];
export const customImports = tags.map((tag) => ({ code: `CUSTOM/${tag}`, name: tag }));
export function departmentName({ name, except }) {
    return except ? `${name} (except ${except})` : name;
}
export function matchesSearch(department, query) {
    const { name, code, aliases = '' } = department;
    if (query.includes('/'))
        return code.toLowerCase().startsWith(query.trim().toLowerCase());
    const words = `${name} ${code} ${aliases}`.toLowerCase().split(/[^a-z0-9]+/);
    return query.toLowerCase().split(/[^a-z0-9]+/).every((term) => words.some((word) => word.startsWith(term)));
}
