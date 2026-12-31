// Only text from the receipt goes into the page. The key stays out of URLs sent to servers.
const key = location.hash.slice(1);
const result = document.getElementById('result');
const details = document.querySelector('details');
const servers = document.getElementById('servers');
const progress = document.getElementById('progress');

function setText(node, text) {
    // Avoid repeated screen reader announcements while polling.
    if (node.textContent !== text) node.textContent = text;
}

function append(parent, tag, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
}

function showRoles(list, roles = []) {
    for (const role of roles) append(list, 'li', role);
}

function showServer({ server, status, roles, title, message }) {
    const row = document.createElement('section');
    append(row, 'h2', server);
    if (status === 'notice') {
        append(row, 'strong', title);
        append(row, 'p', message);
        servers.prepend(row);
        return;
    }
    if (status === 'no-match') append(row, 'p', title);
    else showRoles(append(row, 'ul'), roles);
    servers.append(row);
}

function render(view) {
    if (result.dataset.status !== view.status) {
        result.dataset.status = view.status;
        document.title = view.title + ' · Sir Goose';
        setText(result.querySelector('.label span'), view.status === 'ready' ? '' : 'Waterloo account linked');
        setText(result.querySelector('h1'), view.title);
        setText(result.querySelector('bdi'), view.server ?? '');
        setText(result.querySelector('p span'), view.message);
        showRoles(result.querySelector('ul'), view.roles);
    }

    // Each poll includes earlier results. Add new rows without reopening a collapsed list.
    if (view.servers.length > servers.childElementCount) {
        if (details.hidden) details.open = view.fromDM;
        details.hidden = false;
        for (const update of view.servers.slice(servers.childElementCount)) showServer(update);
        const label = view.fromDM ? 'Your servers' : 'Other servers';
        setText(details.querySelector('summary span'), label + ' (' + view.servers.length + ')');
        const issues = view.servers.filter((server) => server.status === 'notice').length;
        setText(details.querySelector('small'), issues ? issues + (issues === 1 ? ' needs attention' : ' need attention') : '');
    }
    setText(progress, view.note);
}

async function checkRoles() {
    try {
        const response = await fetch('/verified/status', {
            credentials: 'omit',
            headers: { Authorization: 'Bearer ' + key },
            signal: AbortSignal.timeout(5000),
        });
        if (response.status === 404 && !result.dataset.status) return;
        if (!response.ok) throw new Error();
        const view = await response.json();
        render(view);
        if (view.checking) setTimeout(checkRoles, 2000);
    } catch {
        const retry = 'Refresh this page or run /verify in your Discord server to check your roles.';
        if (result.dataset.status && result.dataset.status !== 'checking') {
            setText(progress, retry);
        } else {
            setText(result.querySelector('h1'), 'Couldn’t load your result');
            setText(result.querySelector('p span'), retry);
        }
    }
}

if (/^[\w-]{43}$/.test(key)) checkRoles();
