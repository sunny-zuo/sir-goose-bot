import { customImports, departmentName, departments, prefixes, searchDepartments } from "./departments.js";
import { get } from "./ui.js";
export const anyDepartment = { match: 'anything', department: 'any' };
function lookup(value, entries = departments) {
    return entries.find(({ code }) => code.toLowerCase() === value.toLowerCase());
}
function isKnownCode(value) {
    return Boolean(lookup(value) || lookup(value, customImports));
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
// The popover floats over the form, including when a short screen makes the dialog scroll.
function position(anchor) {
    const { left, top, bottom, width } = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const above = top - (viewport?.offsetTop ?? 0);
    const below = (viewport?.height ?? window.innerHeight) - above - (bottom - top);
    const flip = below < 280 && above > below;
    picker.style.left = `${left}px`;
    picker.style.width = `${width}px`;
    picker.style.top = flip ? 'auto' : `${bottom + 5}px`;
    picker.style.bottom = flip ? `${window.innerHeight - top + 5}px` : 'auto';
    picker.style.maxHeight = `${Math.max(0, (flip ? above : below) - 16)}px`;
}
function anchorPicker(trigger, prefix) {
    const dialog = trigger.closest('dialog');
    dialog.append(picker);
    const anchor = prefix ? trigger.parentElement : trigger;
    const reposition = () => position(anchor);
    picker.onbeforetoggle = ({ newState }) => {
        if (newState === 'open') {
            reposition();
            window.visualViewport?.addEventListener('resize', reposition);
            dialog.onscroll = reposition;
        }
        else {
            window.visualViewport?.removeEventListener('resize', reposition);
            dialog.onscroll = null;
        }
    };
    picker.ontoggle = ({ newState }) => {
        if (newState !== 'open')
            return;
        const selected = choices.querySelector('[aria-pressed="true"]');
        if (prefix)
            (selected ?? choices.querySelector('button'))?.focus();
        else
            selected?.scrollIntoView({ block: 'nearest' });
    };
}
export function preparePicker(trigger, mode, current, onSelect) {
    if (picker.matches(':popover-open'))
        return;
    const prefix = mode === 'prefix';
    anchorPicker(trigger, prefix);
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
        button.onclick = () => {
            picker.hidePopover();
            trigger.focus();
            onSelect(next);
        };
        choices.append(button);
    }
    function group(results, heading) {
        if (heading && results.length) {
            const title = document.createElement('h3');
            title.textContent = heading;
            choices.append(title);
        }
        for (const entry of results) {
            option({ match: prefix ? 'begins' : 'exact', department: entry.code }, departmentName(entry), entry.code);
        }
    }
    let selectFirst = false;
    function filter() {
        choices.replaceChildren();
        choices.scrollTop = 0;
        if (prefix) {
            group(prefixes);
            return;
        }
        const query = search.value.trim();
        const programs = searchDepartments(departments, query);
        const custom = searchDepartments(customImports, query);
        const firstGroup = programs.results.length ? programs : custom;
        const shortcut = mode === 'rule' && lookup(query, prefixes);
        selectFirst = !shortcut && (Boolean(firstGroup.exact) || programs.results.length + custom.results.length === 1);
        if (mode === 'rule' && !query)
            option(anyDepartment, 'Any department');
        if (shortcut) {
            option({ match: 'begins', department: shortcut.code }, departmentName(shortcut), `Starts with ${shortcut.code}`);
        }
        group(programs.results);
        group(custom.results, 'Custom imports');
        if (query && !isKnownCode(query)) {
            option({ match: 'exact', department: query }, `Use custom code “${query}”`);
        }
    }
    const customCode = current.match === 'exact' && !isKnownCode(current.department);
    search.value = customCode ? current.department : '';
    search.hidden = prefix;
    search.oninput = filter;
    filter();
    picker.onkeydown = (event) => {
        if (event.isComposing)
            return;
        const rows = [...choices.querySelectorAll('button')];
        if (event.key === 'Enter' && event.target === search) {
            event.preventDefault();
            // Imported literal codes can also be program aliases, such as CS.
            if (customCode && search.value === current.department)
                picker.hidePopover();
            else if (selectFirst)
                rows[0]?.click();
            else
                rows[0]?.focus();
            return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
            return;
        const index = rows.indexOf(event.target);
        if (index < 0 && event.target !== search)
            return;
        event.preventDefault();
        const next = index + (event.key === 'ArrowDown' ? 1 : -1);
        if (next < 0 && !prefix)
            search.focus();
        else
            rows[next]?.focus();
    };
}
