import { get } from "./ui.js";
export function openMove(from, count, move) {
    const dialog = get('move-dialog');
    const position = get('position');
    get('move-title').textContent = `Move rule ${from + 1}`;
    get('position-range').textContent = `(1–${count})`;
    position.max = String(count);
    position.valueAsNumber = from + 1;
    get('move-form').onsubmit = (event) => {
        event.preventDefault();
        dialog.close();
        move(from, position.valueAsNumber - 1);
    };
    dialog.showModal();
    position.select();
}
export function enableReorder(list, move) {
    list.onkeydown = (event) => {
        const grip = event.target.closest('.grip');
        if (!grip || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown'))
            return;
        event.preventDefault();
        const from = grip.closest('tr').sectionRowIndex;
        move(from, from + (event.key === 'ArrowUp' ? -1 : 1));
    };
    list.onpointerdown = (start) => {
        if (!start.isPrimary || start.button !== 0 || list.rows.length < 2)
            return;
        const target = start.target;
        const row = target.closest('tr');
        if (!row || target.closest('button:not(.grip)'))
            return;
        trackDrag(list, row, start, move);
    };
}
// Preview with transforms and change the rule order only when the pointer is released inside the list.
function trackDrag(list, row, start, move) {
    const rows = [...list.rows];
    const from = row.sectionRowIndex;
    const bounds = list.getBoundingClientRect();
    const source = row.getBoundingClientRect();
    const min = bounds.top - source.top;
    const max = bounds.bottom - source.bottom;
    const centers = rows.filter((item) => item !== row).map((item) => {
        const rect = item.getBoundingClientRect();
        return rect.top + rect.height / 2;
    });
    let to = from;
    let pointer = start;
    let frame = 0;
    const drag = new AbortController();
    const { signal } = drag;
    let active = false;
    function begin() {
        active = true;
        list.setPointerCapture(start.pointerId);
        row.classList.add('dragging');
    }
    // Swipe to scroll, hold to drag. The grip always responds immediately.
    const hold = start.pointerType === 'touch' && !start.target.closest('.grip');
    const timer = hold ? window.setTimeout(begin, 300) : undefined;
    if (hold) {
        list.addEventListener('touchmove', (event) => {
            if (active && event.cancelable)
                event.preventDefault();
        }, { passive: false, signal });
    }
    function distance() {
        return pointer.clientY + window.scrollY - start.pageY;
    }
    function preview() {
        const dy = Math.max(min, Math.min(max, distance()));
        row.style.transform = `translateY(${dy}px)`;
        // Move a neighbor aside when the dragged edge crosses its midpoint.
        const edge = (dy > 0 ? source.bottom : source.top) + dy;
        const next = centers.filter((center) => center < edge).length;
        if (next === to)
            return;
        to = next;
        rows.forEach((item, i) => {
            if (item === row)
                return;
            const offset = i >= to && i < from ? source.height : i > from && i <= to ? -source.height : 0;
            item.style.transform = offset ? `translateY(${offset}px)` : '';
        });
    }
    function scroll() {
        frame = 0;
        if (pointer.clientX < bounds.left || pointer.clientX > bounds.right)
            return;
        // Stop at the first or last slot so the pointer stays inside the list on release.
        const y = pointer.clientY;
        const dy = distance();
        let step = 0;
        if (y < 48 && dy > min)
            step = Math.max(-10, min - dy);
        if (y > innerHeight - 48 && dy < max)
            step = Math.min(10, max - dy);
        if (Math.abs(step) < 1)
            return;
        const previous = window.scrollY;
        window.scrollBy(0, step);
        if (window.scrollY !== previous)
            frame = requestAnimationFrame(scroll);
    }
    function finish(commit = false) {
        drag.abort();
        clearTimeout(timer);
        if (!active)
            return;
        cancelAnimationFrame(frame);
        if (list.hasPointerCapture(start.pointerId))
            list.releasePointerCapture(start.pointerId);
        row.classList.remove('dragging');
        for (const item of rows)
            item.style.transform = '';
        if (commit && from !== to)
            move(from, to);
    }
    window.addEventListener('scroll', () => active ? preview() : finish(), { signal });
    window.addEventListener('pointermove', (event) => {
        if (event.pointerId !== start.pointerId)
            return;
        if (!active) {
            if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6)
                return;
            if (hold)
                return finish();
            begin();
        }
        pointer = event;
        preview();
        if (!frame)
            frame = requestAnimationFrame(scroll);
    }, { signal });
    window.addEventListener('pointerup', (event) => {
        if (event.pointerId !== start.pointerId)
            return;
        if (!active)
            return finish();
        pointer = event;
        preview();
        const box = list.getBoundingClientRect();
        finish(event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom);
    }, { signal });
    window.addEventListener('pointercancel', (event) => {
        if (event.pointerId === start.pointerId)
            finish();
    }, { signal });
    list.addEventListener('lostpointercapture', (event) => {
        if (event.target === list && event.pointerId === start.pointerId)
            finish();
    }, { signal });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape')
            finish();
    }, { signal });
}
