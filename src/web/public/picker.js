import { customImports, departmentName, departments, searchDepartments } from "./departments.js";
import { get } from "./ui.js";
export const anyDepartment = { match: 'anything', department: 'any' };
function lookup(value) {
    return departments.find(({ code }) => code.toLowerCase() === value.toLowerCase());
}
export function describeDepartment({ match, department }) {
    switch (match) {
        case 'anything':
            return 'Any department';
        case 'exact': {
            const entry = lookup(department);
            if (entry)
                return departmentName(entry);
            return department.startsWith('CUSTOM/') ? department : `Exactly “${department}”`;
        }
        case 'begins':
            return `Starts with “${department}”`;
        case 'contains':
            return `Contains “${department}”`;
    }
}
const picker = get('picker');
const search = get('search');
const choices = get('choices');
const form = get('text-match');
const match = get('match');
const value = get('text-value');
export function openPicker(mode, current, onSelect) {
    const testing = mode === 'test';
    function select(next) {
        picker.close();
        onSelect(next);
    }
    function option(next, label, detail) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (detail && detail !== label) {
            const code = document.createElement('small');
            code.textContent = detail;
            button.append(code);
        }
        button.ariaPressed = String(current.match === next.match && current.department.toLowerCase() === next.department.toLowerCase());
        button.onclick = () => select(next);
        choices.append(button);
    }
    function group(results, heading) {
        if (heading && results.length) {
            const title = document.createElement('h3');
            title.textContent = heading;
            choices.append(title);
        }
        for (const entry of results) {
            option({ match: 'exact', department: entry.code }, departmentName(entry), entry.code);
        }
    }
    let selectFirst = false;
    function filter() {
        const programs = searchDepartments(departments, search.value);
        const custom = searchDepartments(customImports, search.value);
        const firstGroup = programs.results.length ? programs : custom;
        selectFirst = Boolean(firstGroup.exact) || programs.results.length + custom.results.length === 1;
        choices.replaceChildren();
        if (!testing && !search.value.trim())
            option(anyDepartment, 'Any department');
        group(programs.results);
        group(custom.results, 'Custom imports');
        if (!choices.childElementCount) {
            const empty = document.createElement('p');
            empty.textContent = 'No departments found.';
            choices.append(empty);
        }
        choices.scrollTop = 0;
    }
    function showText(manual) {
        form.hidden = !manual;
        get('department-list').hidden = manual;
        get('picker-title').textContent = manual ? (testing ? 'Enter a department' : 'Match department text') : 'Choose a department';
        if (picker.open)
            (manual ? value : search).focus();
    }
    search.value = '';
    search.oninput = filter;
    picker.onkeydown = (event) => {
        if (!form.hidden || event.isComposing)
            return;
        const rows = [...choices.querySelectorAll('button')];
        if (event.key === 'Enter' && event.target === search && search.value.trim()) {
            event.preventDefault();
            if (selectFirst)
                rows[0]?.click();
            else
                rows[0]?.focus();
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
            return;
        const index = rows.indexOf(event.target);
        if (index < 0 && event.target !== search)
            return;
        event.preventDefault();
        const next = index + (event.key === 'ArrowDown' ? 1 : -1);
        if (next < 0)
            search.focus();
        else
            rows[next]?.focus();
    };
    const any = current.match === 'anything';
    match.value = any || testing ? 'exact' : current.match;
    value.value = any ? '' : current.department;
    function updatePlaceholder() {
        value.placeholder = match.value === 'begins' ? 'e.g. ENG/' : match.value === 'contains' ? 'e.g. Engineering' : 'Department value';
    }
    match.onchange = updatePlaceholder;
    updatePlaceholder();
    value.setCustomValidity('');
    value.oninput = () => value.setCustomValidity('');
    get('match-label').hidden = testing;
    get('manual').textContent = testing ? 'Enter manually' : 'Match text';
    get('manual').onclick = () => {
        if (search.value.trim())
            value.value = search.value.trim();
        value.setCustomValidity('');
        showText(true);
    };
    get('browse').onclick = () => showText(false);
    form.onsubmit = (event) => {
        event.preventDefault();
        if (!value.value.trim()) {
            value.setCustomValidity('Enter a department value.');
            value.reportValidity();
            return;
        }
        select({ match: match.value, department: value.value });
    };
    filter();
    const known = lookup(current.department) || customImports.some(({ code }) => code === current.department);
    showText(!any && (current.match !== 'exact' || !known));
    picker.showModal();
    if (!form.hidden)
        value.focus();
    else
        choices.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
}
