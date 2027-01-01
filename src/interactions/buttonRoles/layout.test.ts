import { addRoles, addTargets, changeRole, destinations, initialRows, validLayout } from './layout';

it('seeds in submitted order and starts a new row with the entire suffix', () => {
    const rows = initialRows(['Math', 'CS', '2028', '2029', '2030', 'Clubs']);
    expect(rows).toEqual([['Math', 'CS', '2028', '2029', '2030'], ['Clubs']]);
    const split = changeRole(rows, '2028', 'split');
    expect(split).toEqual([['Math', 'CS'], ['2028', '2029', '2030'], ['Clubs']]);
    expect(changeRole(split, '2029', 'left')[1]).toEqual(['2029', '2028', '2030']);
    expect(changeRole(split, '2029', 'right')[1]).toEqual(['2028', '2030', '2029']);
    expect(changeRole(split, 'Clubs', 'remove')).toEqual([
        ['Math', 'CS'],
        ['2028', '2029', '2030'],
    ]);
    expect(rows[0]).toEqual(['Math', 'CS', '2028', '2029', '2030']);
});

it('moves before any button, after a row or onto a new row without repacking', () => {
    const rows = [['A'], ['B', 'C'], ['D', 'E']];
    expect(changeRole(rows, 'A', 0)).toEqual([
        ['A', 'B', 'C'],
        ['D', 'E'],
    ]);
    expect(changeRole(rows, 'A', 1)).toEqual([
        ['B', 'A', 'C'],
        ['D', 'E'],
    ]);
    expect(changeRole(rows, 'A', 5)).toEqual([
        ['B', 'C'],
        ['D', 'E', 'A'],
    ]);
    expect(changeRole(rows, 'A', 6)).toEqual([['B', 'C'], ['D', 'E'], ['A']]);
    expect(changeRole(rows, 'D', 0)).toEqual([['D', 'A'], ['B', 'C'], ['E']]);
    expect(changeRole([['A']], 'A', 'remove')).toEqual([]);
    expect(addRoles([], 0, ['A'])).toEqual([['A']]);
});

it('offers exact swaps on a full grid and declines unavailable actions', () => {
    const rows = initialRows(Array.from({ length: 25 }, (_, i) => String(i)));
    const options = destinations(rows, '24');
    expect(options).toHaveLength(20);
    expect(options.every((o) => o.swap)).toBe(true);
    const swapped = changeRole(rows, '24', 3);
    expect(swapped[0]).toEqual(['0', '1', '2', '24', '4']);
    expect(swapped[4]).toEqual(['20', '21', '22', '23', '3']);
    expect(addTargets(rows)).toEqual([]);
    expect(changeRole(rows, '24', 'split')).toBe(rows);
    expect(changeRole(rows, '24', 'right')).toBe(rows);
    expect(changeRole(rows, '0', 'left')).toBe(rows);
    expect(changeRole(rows, '0', 20)).toBe(rows);
    expect(changeRole(rows, 'missing', 'remove')).toBe(rows);
    expect(changeRole([['A', 'B']], 'A', 'split')).toEqual([['A', 'B']]);
});

it('can move a single-button row to the bottom even with five rows', () => {
    const rows = [['A'], ['B'], ['C'], ['D'], ['E']];
    const last = destinations(rows, 'A').length - 1;
    const result = changeRole(rows, 'A', last);
    expect(result).toEqual([['B'], ['C'], ['D'], ['E'], ['A']]);
    expect(destinations(result, 'A').every((option) => option.row < 5)).toBe(true);
});

it('keeps additions in the chosen row and rejects the whole selection on duplicates or overflow', () => {
    const rows = [['A', 'B', 'C', 'D'], ['E']];
    expect(addRoles(rows, 1, ['G', 'F'])).toEqual([rows[0], ['E', 'G', 'F']]);
    expect(addRoles(rows, 2, ['F'])).toEqual([...rows, ['F']]);
    expect(addRoles(rows, 0, ['G', 'F'])).toMatch(/Row 1 has 1 space/);
    expect(addRoles(rows, 1, ['G', 'C'])).toMatch(/C already has a button in row 1/);
    expect(addRoles(rows, 1, ['F', 'F'])).toMatch(/once/);
    expect(addRoles(rows, 1, [])).toMatch(/at least one/);
    expect(validLayout([[]])).toBe(false);
    expect(validLayout([['A'], ['B', 'A']])).toBe(false);
    expect(validLayout([['A', 'B', 'C', 'D', 'E', 'F']])).toBe(false);
    expect(validLayout([['A'], ['B'], ['C'], ['D'], ['E'], ['F']])).toBe(false);
});
