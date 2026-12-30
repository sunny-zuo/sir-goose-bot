import fs from 'fs';
import path from 'path';
import { SHA256 } from 'crypto-js';
import { logger } from '#util/logger';

type CustomFile = { type: 'hash' | 'uwid'; department?: string | null; entranceYear?: number | null; ids: string[] };
type CustomValues = { departments: string[]; entranceYear?: number };
let imports = new Map<string, CustomValues>();

export function lookupCustomImport(uwid: string): Readonly<CustomValues> | undefined {
    return imports.get(SHA256(uwid).toString());
}

// Parser excerpts can contain student IDs. Report only the location.
function describeJsonError(source: string, message: string): string {
    const location = /\(line (\d+) column (\d+)\)$/.exec(message);
    if (location) return `Invalid JSON at line ${location[1]}, column ${location[2]}.`;

    // Older V8 versions give a zero-based offset, or just indicate EOF.
    const position = / in JSON at position (\d+)$/.exec(message);
    if (!position && message !== 'Unexpected end of JSON input') return 'Invalid JSON. Check for missing quotes or trailing commas.';
    const before = position ? source.slice(0, Number(position[1])) : source;
    const lines = before.split(/\r\n?|\n/);
    return `Invalid JSON at line ${lines.length}, column ${lines[lines.length - 1].length + 1}.`;
}

function readImport(directory: string, file: string): CustomFile {
    const invalid = (reason: string) => new Error(`Invalid custom verification import: ${file} — ${reason}`);
    const source = fs.readFileSync(path.join(directory, file), 'utf8');
    let data: CustomFile;
    try {
        data = JSON.parse(source);
    } catch (error) {
        throw invalid(describeJsonError(source, error.message));
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid('Expected a JSON object.');
    if (data.type !== 'hash' && data.type !== 'uwid') throw invalid('type must be "uwid" or "hash".');
    if (!Array.isArray(data.ids)) throw invalid('ids must be an array.');
    if (data.department != null && (typeof data.department !== 'string' || !data.department.trim())) {
        throw invalid('department must be a non-empty string.');
    }
    if (data.entranceYear != null && !Number.isInteger(data.entranceYear)) throw invalid('entranceYear must be a whole number.');
    for (const [index, id] of data.ids.entries()) {
        if (typeof id !== 'string' || !id.trim()) throw invalid(`ids[${index}] must be a non-empty string.`);
        if (data.type === 'hash' && !/^[a-f0-9]{64}$/i.test(id.trim())) {
            throw invalid(`ids[${index}] must be a 64-character hexadecimal hash.`);
        }
    }
    return data;
}

export function loadCustomImports(): void {
    const directory = path.join(process.cwd(), 'src', 'data', 'verification');
    const files = fs
        .readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .sort();
    const next = new Map<string, CustomValues>();

    // Missing import data can change which roles are removed. Publish the snapshot only
    // after every file loads, and use a stable order if multiple files set a year.
    for (const file of files) {
        const data = readImport(directory, file);
        for (const id of data.ids) {
            const key = data.type === 'hash' ? id.trim().toLowerCase() : SHA256(id.trim()).toString();
            const values: CustomValues = next.get(key) ?? { departments: [] };
            if (data.department) values.departments.push(data.department.trim());
            if (data.entranceYear != null) {
                if (values.entranceYear !== undefined && values.entranceYear !== data.entranceYear) {
                    logger.warn(`Conflicting imported entrance years. Using the value from ${file}.`);
                }
                values.entranceYear = data.entranceYear;
            }
            next.set(key, values);
        }
    }
    imports = next;
    logger.info(`Loaded custom verification data from ${files.length} files`);
}
