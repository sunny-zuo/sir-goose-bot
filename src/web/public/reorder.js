// Preview the move with transforms. Commit just once, through the same move as the arrows.
export function enableReorder(list, move) {
    list.onpointerdown = (start) => {
        if (!start.isPrimary || start.button !== 0 || list.rows.length < 2)
            return;
        const grip = start.target.closest('.grip');
        if (!grip)
            return;
        start.preventDefault();
        list.setPointerCapture(start.pointerId);
        const row = grip.closest('tr');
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
        row.classList.add('dragging');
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
            cancelAnimationFrame(frame);
            if (list.hasPointerCapture(start.pointerId))
                list.releasePointerCapture(start.pointerId);
            row.classList.remove('dragging');
            for (const item of rows)
                item.style.transform = '';
            if (commit && from !== to)
                move(from, to);
        }
        window.addEventListener('scroll', preview, { signal });
        list.addEventListener('pointermove', (event) => {
            if (event.pointerId !== start.pointerId)
                return;
            pointer = event;
            preview();
            if (!frame)
                frame = requestAnimationFrame(scroll);
        }, { signal });
        list.addEventListener('pointerup', (event) => {
            if (event.pointerId !== start.pointerId)
                return;
            pointer = event;
            preview();
            const box = list.getBoundingClientRect();
            finish(event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom);
        }, { signal });
        list.addEventListener('lostpointercapture', (event) => {
            if (event.pointerId === start.pointerId)
                finish();
        }, { signal });
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape')
                finish();
        }, { signal });
    };
}
