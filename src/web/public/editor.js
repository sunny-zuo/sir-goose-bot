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
    const existing = typeof target === 'number' ? draft.rules[target] : undefined;
    let adding = target === 'new';
    let roles = [...(unverified ? draft.unverified.roles : (existing?.roles ?? []))];
    form.reset();
    error.textContent = '';
    get('editor-title').textContent = typeof target === 'number' ? `Edit rule ${target + 1}` : unverified ? 'Unverified roles' : 'Add rule';
    get('save').textContent = adding ? 'Add rule' : 'Save';
    const duplicate = get('duplicate');
    duplicate.hidden = !existing;
    duplicate.onclick = () => {
        if (typeof target !== 'number')
            return;
        adding = true;
        duplicate.hidden = true;
        get('editor-title').textContent = `Copy of rule ${target + 1}`;
        get('save').textContent = 'Add copy';
        if (!year.disabled)
            year.select();
        else
            (department.hidden ? text : department).focus();
    };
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
        const position = target === 'new' ? insertionIndex(draft.rules) : target;
        try {
            if (position === 'unverified') {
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
                if (adding)
                    next.rules.splice(position, 0, rule);
                else
                    next.rules[position] = rule;
            }
        }
        catch (problem) {
            error.textContent = problem.message;
            error.scrollIntoView({ block: 'nearest' });
            return;
        }
        dialog.close();
        save(next, position === 'unverified' ? undefined : position);
    };
    updateYear();
    showRoles();
    dialog.showModal();
    (unverified ? role : byText ? text : department).focus();
}
