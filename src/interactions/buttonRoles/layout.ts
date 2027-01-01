export const MAX_ROWS = 5;
export const ROW_SIZE = 5;

export type Layout = readonly (readonly string[])[];
export interface Draft {
    rows: Layout;
    message: string;
}

export function validLayout(rows: Layout): boolean {
    const ids = rows.flat();
    return rows.length <= MAX_ROWS && rows.every((row) => row.length > 0 && row.length <= ROW_SIZE) && new Set(ids).size === ids.length;
}

export function initialRows(ids: readonly string[]): Layout {
    const rows: string[][] = [];
    for (let i = 0; i < ids.length; i += ROW_SIZE) rows.push(ids.slice(i, i + ROW_SIZE));
    return rows;
}

export function addTargets(rows: Layout) {
    const targets = rows.map((row, index) => ({ index, space: ROW_SIZE - row.length })).filter(({ space }) => space > 0);
    if (rows.length < MAX_ROWS) targets.push({ index: rows.length, space: ROW_SIZE });
    return targets;
}

export function addRoles(rows: Layout, index: number, ids: readonly string[]): Layout | string {
    const target = addTargets(rows).find((t) => t.index === index);
    if (!target || ids.length > target.space) return `Those roles won’t fit in row ${index + 1}. Choose fewer roles or a different row.`;
    if (!ids.length) return 'Choose at least one role.';
    const next = [...rows];
    next[index] = [...(rows[index] ?? []), ...ids];
    return validLayout(next) ? next : 'Each role can only appear once. Choose roles that aren’t already on the post.';
}

export function locate(rows: Layout, id: string) {
    const row = rows.findIndex((r) => r.includes(id));
    return { row, position: rows[row]?.indexOf(id) ?? -1 };
}

export function destinations(rows: Layout, id: string) {
    const { row: source } = locate(rows, id);
    const options: { row: number; position: number; swap: boolean }[] = [];
    if (source === -1) return options;
    for (const [row, buttons] of rows.entries()) {
        if (row === source) continue;
        const swap = buttons.length === ROW_SIZE;
        for (let position = 0; position < buttons.length; position++) options.push({ row, position, swap });
        if (!swap) options.push({ row, position: buttons.length, swap });
    }
    if (rows.length < MAX_ROWS && (rows[source].length > 1 || source < rows.length - 1)) {
        options.push({ row: rows.length, position: 0, swap: false });
    }
    return options;
}

// The destination is an index into the same choices shown in the current draft.
export function changeRole(rows: Layout, id: string, action: 'left' | 'right' | 'split' | 'remove' | number): Layout {
    const { row, position } = locate(rows, id);
    if (row === -1) return rows;
    const next = rows.map((buttons) => [...buttons]);
    const buttons = next[row];
    if (action === 'left' || action === 'right') {
        const other = position + (action === 'left' ? -1 : 1);
        if (other < 0 || other >= buttons.length) return rows;
        [buttons[position], buttons[other]] = [buttons[other], id];
    } else if (action === 'split') {
        if (position === 0 || rows.length === MAX_ROWS) return rows;
        next.splice(row + 1, 0, buttons.splice(position));
    } else if (action === 'remove') {
        buttons.splice(position, 1);
    } else {
        const target = destinations(rows, id)[action];
        if (!target) return rows;
        if (target.swap) {
            const other = next[target.row];
            [buttons[position], other[target.position]] = [other[target.position], id];
        } else {
            buttons.splice(position, 1);
            if (target.row === rows.length) next.push([id]);
            else next[target.row].splice(target.position, 0, id);
        }
    }
    return next.filter((buttons) => buttons.length);
}
