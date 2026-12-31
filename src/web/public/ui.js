export function get(id) {
    const element = document.getElementById(id);
    if (!element)
        throw new Error(`Missing element #${id}`);
    return element;
}
export function renderRoles(container, roles, remove) {
    container.replaceChildren();
    roles.forEach((role, index) => {
        const tag = document.createElement('span');
        tag.className = 'role';
        tag.textContent = role;
        if (remove) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = '×';
            button.setAttribute('aria-label', `Remove ${role}`);
            button.onclick = () => remove(index);
            tag.append(button);
        }
        container.append(tag);
    });
}
export function confirmRemoval(title, description, remove) {
    const dialog = get('confirm');
    get('confirm-title').textContent = title;
    get('confirm-note').textContent = description;
    get('confirm-remove').onclick = () => {
        dialog.close();
        remove();
    };
    dialog.showModal();
}
