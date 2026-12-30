import fs from 'fs';
import path from 'path';

const conversionPath = process.argv[2];
const conversionType = process.argv[3] ?? 'file';

function execute() {
    if (!conversionPath) {
        console.log('Usage: (conversion path) (file|directory)');
        return;
    }

    if (conversionType === 'file') {
        processFile(conversionPath);
    } else if (conversionType === 'directory') {
        for (const entry of fs.readdirSync(conversionPath, { withFileTypes: true })) {
            if (entry.isFile()) processFile(path.join(conversionPath, entry.name));
        }
    } else {
        console.log('Invalid conversion type provided. Conversion type must be either "file" or "directory"');
    }
}

function processFile(filePath: string) {
    const { dir, name, ext } = path.parse(filePath);
    if (ext.toLowerCase() === '.json') return;
    const outputPath = path.join(dir, `${name}.json`);
    const suffix = '@uwaterloo.ca';
    const ids: string[] = [];
    for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
        const email = line.split(/\s+/).find((word) => word.endsWith(suffix));
        if (email && email.length > suffix.length) ids.push(email.slice(0, -suffix.length));
    }
    if (!ids.length) return;

    // Preserve department and year settings an admin already added to an import.
    if (fs.existsSync(outputPath)) {
        console.log(`Skipping ${filePath} because ${outputPath} already exists.`);
        return;
    }
    fs.writeFileSync(outputPath, JSON.stringify({ type: 'uwid', ids }, null, 4), { flag: 'wx' });
    console.log(`Converted to ${outputPath}. Set department or entranceYear before using the import.`);
}

execute();
