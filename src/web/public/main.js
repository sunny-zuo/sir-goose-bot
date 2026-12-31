import { canExport, example, firstMatch, moveRule, ruleCoverage } from "./rules.js";
import { openEditor } from "./editor.js";
import { describeDepartment, preparePicker } from "./picker.js";
import { enableReorder, openMove } from "./reorder.js";
import { copyPrompt, openExport, openImport } from "./transfer.js";
import { confirmRemoval, get, renderRoles } from "./ui.js";
let draft = { v: 2, rules: [], unverified: { roles: [] } };
const list = get('rules');
const numbers = new Intl.ListFormat('en');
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
    render({ ...draft, rules }, to, 'move');
    get('announcement').textContent = `Rule ${from + 1} moved to position ${to + 1}.`;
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
        const covering = coverage[index].map((i) => String(i + 1));
        if (covering.length) {
            const warning = row.querySelector('.warning');
            warning.hidden = false;
            const label = covering.length === 1 ? 'rule' : 'rules';
            warning.textContent = `Skipped · Covered by ${label} ${numbers.format(covering)}`;
            warning.title = 'This rule never applies. Move it earlier or change the conditions.';
        }
        function action(name, label, onClick) {
            const button = row.querySelector(`[data-action="${name}"]`);
            button.ariaLabel = button.title = label;
            button.onclick = onClick;
            return button;
        }
        const grip = action('move', `Move rule ${number}`, () => openMove(index, rules.length, move));
        grip.title = 'Drag to reorder or click to choose a position';
        grip.disabled = rules.length === 1;
        action('edit', `Edit rule ${number}`, () => openEditor(draft, index, render));
        action('remove', `Remove rule ${number}`, () => {
            confirmRemoval(`Remove rule ${number}?`, 'Members will use the next matching rule, if any.', () => {
                render({ ...draft, rules: rules.filter((_, i) => i !== index) });
            });
        });
        list.append(row);
    });
}
function render(next, position, action = 'edit') {
    draft = next;
    const hasRules = draft.rules.length > 0;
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
    if (position !== undefined) {
        const row = list.rows[position];
        const button = row.querySelector(`[data-action="${action}"]`);
        button?.focus({ preventScroll: true });
        row.scrollIntoView({ block: 'nearest' });
        if (action === 'edit')
            row.classList.add('recent');
    }
}
for (const button of document.querySelectorAll('[data-close]')) {
    button.onclick = () => button.closest('dialog').close();
}
get('help').onclick = () => get('help-dialog').showModal();
get('copy-prompt').onclick = copyPrompt;
get('import').onclick = () => openImport(draft, render);
get('export').onclick = () => openExport(draft);
get('example').onclick = () => render({ ...draft, rules: example.rules });
get('add').onclick = () => openEditor(draft, 'new', render);
get('edit-unverified').onclick = () => openEditor(draft, 'unverified', render);
get('clear').onclick = () => {
    confirmRemoval('Clear verified rules?', 'Unverified roles will stay in the draft.', () => render({ ...draft, rules: [] }));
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
render(draft);
