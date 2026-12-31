import { canExport, parseRules } from "./rules.js";
import { get } from "./ui.js";
const modalLimit = 4000;
const draftKey = 'sir-goose.rules.v2';
export function restoreDraft() {
    try {
        const saved = sessionStorage.getItem(draftKey);
        if (saved)
            return parseRules(saved);
    }
    catch {
        // Storage can be blocked or contain an outdated draft.
    }
    return { v: 2, rules: [], unverified: { roles: [] } };
}
export function storeDraft(draft) {
    try {
        // Don't restore an older ruleset if the replacement exceeds the storage quota.
        sessionStorage.removeItem(draftKey);
        if (canExport(draft))
            sessionStorage.setItem(draftKey, JSON.stringify(draft));
        return true;
    }
    catch {
        return false;
    }
}
export function openImport(draft, save) {
    const dialog = get('import-dialog');
    const form = get('import-form');
    const text = get('source');
    const file = get('file-input');
    const error = get('import-error');
    const hasDraft = canExport(draft);
    form.reset();
    error.textContent = '';
    get('import-hint').hidden = !hasDraft;
    get('import-submit').textContent = hasDraft ? 'Replace draft' : 'Import';
    get('choose-file').onclick = () => file.click();
    file.onchange = async () => {
        const chosen = file.files?.[0];
        if (!chosen)
            return;
        try {
            text.value = await chosen.text();
            error.textContent = '';
        }
        catch {
            error.textContent = 'Couldn’t open that file. Paste the JSON instead.';
        }
        file.value = '';
    };
    form.onsubmit = (event) => {
        event.preventDefault();
        let incoming;
        try {
            incoming = parseRules(text.value);
        }
        catch (problem) {
            error.textContent = problem.message;
            return;
        }
        dialog.close();
        save(incoming);
    };
    dialog.showModal();
}
async function copy(text, status, success) {
    try {
        await navigator.clipboard.writeText(text.value);
        status.textContent = success;
    }
    catch {
        text.hidden = false;
        text.focus();
        text.select();
        status.textContent = 'Copy the selected text manually.';
    }
}
export function copyPrompt() {
    const prompt = get('prompt');
    const guide = get('guide').href;
    prompt.value = `Use ${guide} to draft Sir Goose verification rules for my Discord server. Ask for the full /verifyrules JSON if editing, keep existing unverified roles unless I request a change, and confirm the exact role names. Check which rule matches each case first. Return one compact version 2 JSON object.`;
    return copy(prompt, get('prompt-status'), 'Prompt copied.');
}
export function openExport(draft) {
    if (!canExport(draft))
        return;
    const output = get('output');
    const status = get('copy-status');
    output.value = JSON.stringify(draft);
    status.textContent = '';
    const size = output.value.length;
    const useFile = size > modalLimit;
    const bytes = new TextEncoder().encode(output.value).length;
    const overLimit = bytes > 64 * 1024;
    get('export-method').textContent = useFile ? 'Upload the downloaded file to preview your rules.' : 'Paste or upload your rules to preview them.';
    get('export-steps').hidden = overLimit;
    get('length').textContent = overLimit
        ? 'This file exceeds the 64 KB upload limit. You can download a copy to edit.'
        : useFile
            ? `verification-rules.json · ${(bytes / 1024).toFixed(1)} KB`
            : `${size.toLocaleString()} of 4,000 characters`;
    get('length').classList.toggle('warning', overLimit);
    get('download').classList.toggle('primary', useFile && !overLimit);
    get('export-status').hidden = overLimit;
    get('export-status').textContent = !draft.rules.length
        ? 'Saving clears all rules for verified members.'
        : !draft.unverified.roles.length
            ? 'Saving clears any existing unverified roles from the server’s rules.'
            : 'Saving replaces all rules, including unverified roles.';
    get('download').href = 'data:application/json;charset=utf-8,' + encodeURIComponent(output.value);
    get('copy').onclick = () => copy(output, status, 'Rules copied.');
    get('copy').hidden = useFile;
    get('export-dialog').showModal();
}
