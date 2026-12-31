import { canExport, example, firstMatch, moveRule, ruleCoverage } from "./rules.js";
import { openEditor } from "./editor.js";
import { describeDepartment, preparePicker } from "./picker.js";
import { enableReorder, openMove } from "./reorder.js";
import { copyPrompt, openExport, openImport, restoreDraft, storeDraft } from "./transfer.js";
import { confirmRemoval, get, renderRoles } from "./ui.js";
let draft = restoreDraft();
const undoStack = [];
const list = get('rules');
const testDialog = get('test-dialog');
const testDepartment = get('test-dept');
let sample = { match: 'exact', department: example.rules[0].department };
function preview() {
    const year = get('test-year').valueAsNumber;
    const ready = Number.isInteger(year);
    const winner = ready ? firstMatch(draft.rules, sample.department, year) : -1;
    get('outcome').textContent = !ready ? 'Enter a whole year, such as 2025.' : winner < 0 ? 'No match. No roles assigned.' : `Matches rule ${winner + 1}`;
    renderRoles(get('test-roles'), draft.rules[winner]?.roles ?? []);
}
function move(from, to) {
    const rules = moveRule(draft.rules, from, to);
    if (rules === draft.rules)
        return;
    commit({ ...draft, rules }, to, 'move');
    get('announcement').textContent = `Rule ${from + 1} moved to position ${to + 1}.`;
}
function showCoveringRules(warning, covering) {
    warning.hidden = false;
    warning.textContent = 'Skipped · Covered by ';
    covering.forEach((index, i) => {
        if (i > 0)
            warning.append(i === covering.length - 1 ? ' and ' : ', ');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `rule ${index + 1}`;
        button.ariaLabel = button.title = `Show rule ${index + 1}`;
        button.onclick = () => {
            const row = list.rows[index];
            row.classList.remove('recent');
            row.tabIndex = -1;
            row.focus({ preventScroll: true });
            row.scrollIntoView({ block: 'center' });
            row.classList.add('recent');
        };
        warning.append(button);
    });
}
function renderList() {
    const { rules } = draft;
    const coverage = ruleCoverage(rules);
    const template = get('rule-row');
    list.replaceChildren();
    rules.forEach((rule, index) => {
        const row = template.content.cloneNode(true);
        const number = index + 1;
        row.querySelector('.number').textContent = String(number);
        const name = row.querySelector('.department span');
        name.textContent = describeDepartment(rule);
        if (rule.match === 'exact')
            name.title = rule.department;
        const year = row.querySelector('.year');
        year.dataset.match = rule.yearMatch;
        year.textContent = rule.yearMatch === 'all' ? 'Any year' : `${{ equal: '', upper: 'Before ', lower: 'After ' }[rule.yearMatch]}${rule.year}`;
        renderRoles(row.querySelector('.roles'), rule.roles);
        if (coverage[index].length)
            showCoveringRules(row.querySelector('.warning'), coverage[index]);
        function action(name, label, onClick) {
            const button = row.querySelector(`[data-action="${name}"]`);
            button.ariaLabel = button.title = label;
            button.onclick = onClick;
            return button;
        }
        const grip = action('move', `Move rule ${number}`, () => openMove(index, rules.length, move));
        grip.title = 'Drag to reorder or click to choose a position';
        grip.disabled = rules.length === 1;
        action('edit', `Edit rule ${number}`, () => openEditor(draft, { action: 'edit', index }, commit));
        action('duplicate', `Duplicate rule ${number}`, () => openEditor(draft, { action: 'duplicate', index }, commit));
        action('remove', `Remove rule ${number}`, () => {
            confirmRemoval(`Remove rule ${number}?`, 'Members will use the next matching rule, if any.', () => {
                commit({ ...draft, rules: rules.filter((_, i) => i !== index) });
            });
        });
        list.append(row);
    });
}
function commit(next, position, action = 'edit') {
    // All changes create a new draft. Saving an unchanged form shouldn't consume an undo.
    if (JSON.stringify(next) === JSON.stringify(draft))
        return;
    undoStack.push(draft);
    if (undoStack.length > 20)
        undoStack.shift();
    updateDraft(next);
    if (position !== undefined) {
        const row = list.rows[position];
        const button = row.querySelector(`[data-action="${action}"]`);
        button?.focus({ preventScroll: true });
        row.scrollIntoView({ block: 'nearest' });
        if (action === 'edit')
            row.classList.add('recent');
    }
}
function undo() {
    const previous = undoStack.pop();
    if (!previous)
        return;
    updateDraft(previous);
    get('announcement').textContent = 'Last change undone.';
}
function updateDraft(next) {
    draft = next;
    get('storage-warning').hidden = storeDraft(draft) || !canExport(draft);
    render();
}
function render() {
    const hasRules = draft.rules.length > 0;
    get('undo').hidden = undoStack.length === 0;
    get('empty').hidden = hasRules;
    get('rule-table').hidden = !hasRules;
    get('test').hidden = !hasRules;
    get('apply').hidden = !canExport(draft);
    get('clear').hidden = !hasRules;
    get('export').disabled = !canExport(draft);
    const unverified = get('unverified-roles');
    renderRoles(unverified, draft.unverified.roles);
    if (!draft.unverified.roles.length)
        unverified.textContent = 'None';
    renderList();
}
get('undo').onclick = undo;
document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || event.shiftKey || event.altKey)
        return;
    if (event.defaultPrevented || event.isComposing || !undoStack.length || document.querySelector('dialog[open], .dragging'))
        return;
    if (document.activeElement?.closest('input, textarea, select, [contenteditable]'))
        return;
    event.preventDefault();
    undo();
});
for (const button of document.querySelectorAll('[data-close]')) {
    button.onclick = () => button.closest('dialog').close();
}
get('help').onclick = () => get('help-dialog').showModal();
get('copy-prompt').onclick = copyPrompt;
get('import').onclick = () => openImport(draft, commit);
get('export').onclick = () => openExport(draft);
get('example').onclick = () => commit({ ...draft, rules: example.rules });
get('add').onclick = () => openEditor(draft, 'new', commit);
get('edit-unverified').onclick = () => openEditor(draft, 'unverified', commit);
get('clear').onclick = () => {
    confirmRemoval('Clear verified rules?', 'Unverified roles will stay in the draft.', () => commit({ ...draft, rules: [] }));
};
enableReorder(list, move);
testDepartment.onclick = () => preparePicker(testDepartment, 'test', sample, (choice) => {
    sample = { match: 'exact', department: choice.department };
    testDepartment.textContent = describeDepartment(sample);
    preview();
});
get('test').onclick = () => {
    testDepartment.textContent = describeDepartment(sample);
    preview();
    testDialog.showModal();
};
get('test-year').oninput = preview;
render();
