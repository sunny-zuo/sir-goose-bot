export const example = {
    v: 2,
    rules: [
        { roles: ['Verified', 'SE', 'SE 2030'], department: 'VPA/Software Engineering', match: 'exact', yearMatch: 'equal', year: 2025 },
        { roles: ['Verified', 'SE'], department: 'VPA/Software Engineering', match: 'exact', yearMatch: 'all' },
        { roles: ['Verified'], department: 'any', match: 'anything', yearMatch: 'all' },
    ],
    unverified: { roles: [] },
};
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function roleNames(value, allowEmpty = false) {
    if (!Array.isArray(value))
        throw new Error('Use a list of role names.');
    if (!allowEmpty && !value.length)
        throw new Error('Add at least one role.');
    const names = new Set();
    for (const raw of value) {
        if (typeof raw !== 'string' || !raw.trim())
            throw new Error('Each role needs a name.');
        const name = raw.trim();
        if (name === '@everyone')
            throw new Error('Sir Goose can’t assign @everyone. Choose another role.');
        if (names.has(name))
            throw new Error(`“${name}” is already in this list.`);
        names.add(name);
    }
    return [...names];
}
export function readRule(value) {
    if (!isObject(value))
        throw new Error('Use a rule from the builder or /verifyrules.');
    const { match, yearMatch, department, year } = value;
    const roles = roleNames(value.roles);
    if (match !== 'anything' && match !== 'exact' && match !== 'begins' && match !== 'contains') {
        throw new Error('Use anything, exact, begins or contains for the department match.');
    }
    if (!department || (typeof department !== 'string' && typeof department !== 'number') || !String(department).trim()) {
        throw new Error('Enter a department. For any department, use “any”.');
    }
    const name = match === 'anything' ? 'any' : String(department);
    if (yearMatch === 'all')
        return { roles, department: name, match, yearMatch };
    if (yearMatch !== 'equal' && yearMatch !== 'upper' && yearMatch !== 'lower') {
        throw new Error('Use all, equal, upper or lower for the start year match.');
    }
    const number = typeof year === 'string' && year.trim() ? Number(year) : year;
    if (typeof number !== 'number' || !Number.isInteger(number))
        throw new Error('Enter a whole year, such as 2025.');
    return { roles, department: name, match, yearMatch, year: number };
}
export function canExport({ rules, unverified }) {
    return rules.length > 0 || unverified.roles.length > 0;
}
export function parseRules(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        throw new Error('Paste the complete JSON from /verifyrules, including the opening and closing braces.');
    }
    if (!isObject(value) || value.v !== 2 || !Array.isArray(value.rules)) {
        throw new Error('Use version 2 JSON with a “rules” list. Run /verifyrules to get a fresh copy.');
    }
    const rules = value.rules.map((rule, index) => {
        try {
            return readRule(rule);
        }
        catch (error) {
            throw new Error(`Rule ${index + 1} — ${error.message}`);
        }
    });
    // Import a complete draft. Older bot exports omit unverified roles when the list is empty.
    const result = { v: 2, rules, unverified: { roles: [] } };
    if (value.unverified !== undefined) {
        if (!isObject(value.unverified))
            throw new Error('Use a list of roles for unverified members.');
        try {
            result.unverified = { roles: roleNames(value.unverified.roles, true) };
        }
        catch (error) {
            throw new Error(`Unverified members — ${error.message}`);
        }
    }
    if (!canExport(result))
        throw new Error('Include at least one rule or unverified role.');
    return result;
}
function matchesDepartment(rule, value) {
    const subject = rule.department.toLowerCase();
    switch (rule.match) {
        case 'anything':
            return true;
        case 'exact':
            return value === subject;
        case 'begins':
            return value.startsWith(subject);
        case 'contains':
            return value.includes(subject);
    }
}
export function firstMatch(rules, department, entranceYear) {
    const name = department.toLowerCase();
    return rules.findIndex((rule) => {
        // Upper and lower refer to the student's seniority. Earlier entrance years are upper years.
        if (rule.yearMatch === 'equal' && entranceYear !== rule.year)
            return false;
        if (rule.yearMatch === 'upper' && entranceYear >= rule.year)
            return false;
        if (rule.yearMatch === 'lower' && entranceYear <= rule.year)
            return false;
        return matchesDepartment(rule, name);
    });
}
// A prefix can have any suffix. A contains match can also have text before it.
// Never assume the picker lists every possible department or custom roster.
function coversDepartment(earlier, later) {
    if (earlier.match === 'anything')
        return true;
    if (later.match === 'anything')
        return false;
    if (earlier.match === 'exact' && later.match !== 'exact')
        return false;
    if (earlier.match === 'begins' && later.match === 'contains')
        return false;
    return matchesDepartment(earlier, later.department.toLowerCase());
}
function yearRange(rule) {
    switch (rule.yearMatch) {
        case 'all': return { first: -Infinity, last: Infinity };
        case 'equal': return { first: rule.year, last: rule.year };
        case 'upper': return { first: -Infinity, last: rule.year - 1 };
        case 'lower': return { first: rule.year + 1, last: Infinity };
    }
}
// Earlier rules must cover the entire department condition and leave no gap in the start years.
function coveredBy(target, earlier) {
    const years = yearRange(target);
    const ranges = [];
    for (const { rule, index } of earlier) {
        if (!coversDepartment(rule, target))
            continue;
        const { first, last } = yearRange(rule);
        if (first <= years.first && last >= years.last)
            return [index];
        if (first <= years.last && last >= years.first)
            ranges.push({ first, last, index });
    }
    // Several rules can cover consecutive start years together.
    ranges.sort((a, b) => a.first - b.first || b.last - a.last);
    const covering = [];
    let nextYear = years.first;
    for (const range of ranges) {
        if (range.first > nextYear)
            break;
        if (range.last < nextYear)
            continue;
        covering.push(range.index);
        if (range.last >= years.last)
            return covering.sort((a, b) => a - b);
        nextYear = range.last + 1;
    }
    return [];
}
// Point warnings at rules that can actually win, never at another skipped rule.
export function ruleCoverage(rules) {
    const reachable = [];
    return rules.map((rule, index) => {
        const covering = coveredBy(rule, reachable);
        if (covering.length === 0)
            reachable.push({ rule, index });
        return covering;
    });
}
// New, specific rules go before a final "everyone" rule. Never reorder an imported list.
export function insertionIndex(rules) {
    const fallback = rules.findIndex((rule) => rule.match === 'anything' && rule.yearMatch === 'all');
    return fallback < 0 ? rules.length : fallback;
}
export function moveRule(rules, from, to) {
    if (from === to || !rules[from] || !rules[to])
        return rules;
    const reordered = [...rules];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    return reordered;
}
