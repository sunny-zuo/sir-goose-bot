import path from 'path';
import { SHA256 } from 'crypto-js';
import { loadCustomImports, lookupCustomImport } from './customImports';

const mockFiles = new Map<string, string>();
jest.mock('fs', () => ({
    readdirSync: () => [...mockFiles.keys()],
    readFileSync: (file: string) => mockFiles.get(path.basename(file)),
}));
jest.mock('#util/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));

const plain = { type: 'uwid', ids: ['student'], department: 'SE', entranceYear: 2021 };
const hashed = { type: 'hash', ids: [SHA256('student').toString()], department: 'CS', entranceYear: 2022 };

beforeEach(() => {
    mockFiles.clear();
    mockFiles.set('b.json', JSON.stringify(hashed));
    mockFiles.set('a.json', JSON.stringify(plain));
    mockFiles.set('convertFromText.ts', 'ignored');
    loadCustomImports();
});

it('combines hashed and plain imports in stable filename order even after reloading', () => {
    loadCustomImports();
    expect(lookupCustomImport('student')).toEqual({ departments: ['SE', 'CS'], entranceYear: 2022 });
    expect(lookupCustomImport('another')).toBeUndefined();
});

it.each([
    ['{"ids": ["sensitive identifier"', 'Invalid JSON at line 1, column 32.'],
    ['{\r\n  "type": "uwid",\r\n  "ids": ["sensitive identifier"]\r\n  "type": "uwid"\r\n}', 'Invalid JSON at line 4, column 3.'],
    ['null', 'Expected a JSON object.'],
    ['[]', 'Expected a JSON object.'],
    ['{"type":"other","ids":[]}', 'type must be "uwid" or "hash".'],
    ['{"type":"uwid","ids":null}', 'ids must be an array.'],
    ['{"type":"uwid","ids":["sensitive identifier"," "]}', 'ids[1] must be a non-empty string.'],
    ['{"type":"hash","ids":[null]}', 'ids[0] must be a non-empty string.'],
    ['{"type":"hash","ids":["sensitive identifier"]}', 'ids[0] must be a 64-character hexadecimal hash.'],
    ['{"type":"uwid","ids":[],"entranceYear":"bad"}', 'entranceYear must be a whole number.'],
    ['{"type":"uwid","ids":[],"department":" "}', 'department must be a non-empty string.'],
])('pinpoints the problem without publishing a partial import or leaking identifiers (%#)', (invalid, reason) => {
    mockFiles.delete('b.json');
    mockFiles.set('invalid.json', invalid);
    expect(loadCustomImports).toThrow(new Error('Invalid custom verification import: invalid.json — ' + reason));
    expect(lookupCustomImport('student')).toEqual({ departments: ['SE', 'CS'], entranceYear: 2022 });
});

it('keeps trailing-comma diagnostics private whether the parser supplies a position or a source excerpt', () => {
    mockFiles.set('invalid.json', '{"ids":["sensitive identifier",]}');
    expect(loadCustomImports).toThrow(
        /^Invalid custom verification import: invalid\.json — Invalid JSON(?: at line 1, column 32\.|\. Check for missing quotes or trailing commas\.)$/
    );
});

it('accepts uppercase hash text and whitespace without silently missing the same student', () => {
    mockFiles.set('b.json', JSON.stringify({ ...hashed, ids: [hashed.ids[0].toUpperCase()] }));
    mockFiles.set('a.json', JSON.stringify({ ...plain, ids: [' student '], department: ' SE ' }));
    loadCustomImports();
    expect(lookupCustomImport('student')).toEqual({ departments: ['SE', 'CS'], entranceYear: 2022 });
});
