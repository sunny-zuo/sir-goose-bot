import { insertionIndex, readRule, roleNames } from "./rules.js";
import { get, renderRoles } from "./ui.js";
import { anyDepartment, describeDepartment, preparePicker } from "./picker.js";
const dialog = get('editor');
const form = get('edit-form');
const department = get('dept');
const match = form.elements.namedItem('match');
const text = get('text-value');
const prefixes = get('prefixes');
const yearMatch = get('year-match');
const year = get('year');
const role = get('role');
const error = get('editor-error');
export function openEditor(draft, target, save) {
    const unverified = target === 'unverified';
    const source = typeof target === 'object' ? target : undefined;
    const existing = source && draft.rules[source.index];
    const duplicate = source?.action === 'duplicate';
    let roles = [...(unverified ? draft.unverified.roles : (existing?.roles ?? []))];
    form.reset();
    error.textContent = '';
    get('editor-title').textContent = source
        ? `${duplicate ? 'Copy of' : 'Edit'} rule ${source.index + 1}`
        : unverified ? 'Unverified roles' : 'Add rule';
    get('save').textContent = duplicate ? 'Add copy' : target === 'new' ? 'Add rule' : 'Save';
    get('conditions').hidden = unverified;
    get('role-label').classList.toggle('sr-only', unverified);
    const byText = existing?.match === 'begins' || existing?.match === 'contains';
    let selection = existing && !byText ? existing : anyDepartment;
    match.value = byText ? existing.match : 'exact';
    text.value = byText ? existing.department : '';
    department.textContent = describeDepartment(selection);
    function updateMatch() {
        error.textContent = '';
        department.hidden = match.value !== 'exact';
        get('text-match').hidden = text.disabled = unverified || match.value === 'exact';
        text.placeholder = match.value === 'begins' ? 'e.g. ENG/' : 'e.g. Engineering';
        prefixes.hidden = match.value !== 'begins';
    }
    function choosePrefix(code) {
        match.value = 'begins';
        text.value = code;
        updateMatch();
        text.focus();
    }
    department.onclick = () => preparePicker(department, 'rule', selection, (choice) => {
        if (choice.match === 'begins')
            return choosePrefix(choice.department);
        selection = choice;
        department.textContent = describeDepartment(choice);
        error.textContent = '';
    });
    prefixes.onclick = () => {
        const current = { match: 'begins', department: text.value };
        preparePicker(prefixes, 'prefix', current, (choice) => choosePrefix(choice.department));
    };
    get('match').onchange = updateMatch;
    text.oninput = () => {
        error.textContent = '';
    };
    updateMatch();
    yearMatch.value = existing?.yearMatch ?? 'all';
    year.value = existing && existing.yearMatch !== 'all' ? String(existing.year) : '';
    function updateYear() {
        error.textContent = '';
        year.hidden = year.disabled = unverified || yearMatch.value === 'all';
    }
    function showRoles() {
        renderRoles(get('edit-roles'), roles, (index) => {
            roles.splice(index, 1);
            showRoles();
            error.textContent = '';
            role.focus();
        });
    }
    function addRole() {
        try {
            roles = roleNames([...roles, role.value]);
            role.value = '';
            showRoles();
            error.textContent = '';
        }
        catch (problem) {
            error.textContent = problem.message;
        }
        role.focus();
    }
    yearMatch.onchange = updateYear;
    get('add-role').onclick = addRole;
    role.onkeydown = (event) => {
        if (event.key === 'Enter' && !event.isComposing && role.value) {
            event.preventDefault();
            addRole();
        }
    };
    form.onsubmit = (event) => {
        event.preventDefault();
        const pending = role.value.trim() ? [...roles, role.value] : roles;
        const next = { ...draft, rules: [...draft.rules] };
        const position = target === 'new' ? insertionIndex(draft.rules) : source?.index;
        try {
            if (position === undefined) {
                next.unverified = { roles: roleNames(pending, true) };
            }
            else {
                const rule = readRule({
                    roles: pending,
                    match: match.value === 'exact' ? selection.match : match.value,
                    department: match.value === 'exact' ? selection.department : text.value,
                    yearMatch: yearMatch.value,
                    year: year.value,
                });
                // Place a copy just above its source so a general rule can be copied into a specific one.
                if (source?.action === 'edit')
                    next.rules[position] = rule;
                else
                    next.rules.splice(position, 0, rule);
            }
        }
        catch (problem) {
            error.textContent = problem.message;
            error.scrollIntoView({ block: 'nearest' });
            return;
        }
        dialog.close();
        save(next, position);
    };
    updateYear();
    showRoles();
    dialog.showModal();
    if (duplicate && !year.disabled)
        year.select();
    else
        (unverified ? role : byText ? text : department).focus();
}
