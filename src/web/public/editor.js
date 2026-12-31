import { insertionIndex, readRule, roleNames } from "./rules.js";
import { get, renderRoles } from "./ui.js";
import { anyDepartment, describeDepartment, openPicker } from "./picker.js";
const dialog = get('editor');
const form = get('edit-form');
const department = get('dept');
const yearMatch = get('year-match');
const year = get('year');
const role = get('role');
const error = get('editor-error');
export function openEditor(draft, target, save) {
    const unverified = target === 'unverified';
    const existing = typeof target === 'number' ? draft.rules[target] : undefined;
    let roles = [...(unverified ? draft.unverified.roles : (existing?.roles ?? []))];
    form.reset();
    error.textContent = '';
    get('editor-title').textContent = typeof target === 'number' ? `Edit rule ${target + 1}` : unverified ? 'Unverified roles' : 'Add rule';
    get('save').textContent = target === 'new' ? 'Add rule' : 'Save';
    get('conditions').hidden = unverified;
    get('role-label').classList.toggle('sr-only', unverified);
    let condition = existing ? { match: existing.match, department: existing.department } : anyDepartment;
    department.textContent = describeDepartment(condition);
    department.onclick = () => openPicker('rule', condition, (choice) => {
        condition = choice;
        department.textContent = describeDepartment(choice);
        error.textContent = '';
    });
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
                    ...condition,
                    yearMatch: yearMatch.value,
                    year: year.value,
                });
                if (target === 'new')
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
    (unverified ? role : department).focus();
}
