import { ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { addRolesForm, createForm, editTextForm } from './forms';
import { initialRows } from './layout';
import { preview } from './views';

const name = (id: string) => (id === '1' ? 'CS' : '🪿'.repeat(50));
const settings = { editing: { url: 'https://discord.com/post', changed: true }, version: 2, canUndo: false };

it('serializes a required role picker, optional text and a row-aware add form', () => {
    const create = createForm().toJSON();
    expect(create.components).toMatchObject([
        { type: ComponentType.Label, component: { type: ComponentType.RoleSelect, min_values: 1, max_values: 25 } },
        { type: ComponentType.Label, component: { type: ComponentType.TextInput, required: false, max_length: 4000 } },
    ]);
    const add = addRolesForm('add', [['1'], ['2', '3'], ['4', '5', '6', '7', '8']], name).toJSON();
    expect(add.components).toMatchObject([
        {
            component: {
                options: [
                    { value: '0', label: 'Row 1 · After CS', default: true },
                    { value: '1', description: '3 spaces left' },
                    { value: '3', label: 'New row (row 4)' },
                ],
            },
        },
        { component: { type: ComponentType.RoleSelect, max_values: 5 } },
    ]);
    const almostFull = initialRows(Array.from({ length: 24 }, (_, i) => String(i)));
    const lastSpace = addRolesForm('add', almostFull, name).toJSON();
    expect(lastSpace.title).toBe('Add a role to row 5');
    expect(lastSpace.components).toMatchObject([{ component: { type: ComponentType.RoleSelect, max_values: 1 } }]);
    expect(editTextForm('text', 'Pick a year').toJSON().components[0]).toMatchObject({ component: { value: 'Pick a year' } });
    const long = editTextForm('text', 'X'.repeat(4096)).toJSON();
    expect(long.components[0]).not.toHaveProperty('component.value');
});

it('fits a full selected layout into the Discord component limit and keeps member actions out of the preview', () => {
    const rows = initialRows(Array.from({ length: 25 }, (_, i) => String(i)));
    const draft = { message: 'A'.repeat(3649) + '🪿'.repeat(175), rows };
    const view = preview({ ...settings, draft, selected: '1' }, name);
    expect(view.flags).toBe(MessageFlags.IsComponentsV2);
    expect(view.allowedMentions).toEqual({ parse: [] });
    const components = view.components.map((c) => c.toJSON());
    const count = components.reduce((total, c) => total + 1 + ('components' in c ? c.components.length : 0), 0);
    expect(count).toBe(40);
    expect(JSON.stringify(components)).not.toContain('buttonRole|');
    const text = components[0];
    if (text.type !== ComponentType.TextDisplay) throw Error('Expected a preview');
    expect(text.content.length).toBeLessThan(4000);
    expect(text.content.isWellFormed()).toBe(true);
    const first = components[1];
    if (first.type !== ComponentType.ActionRow) throw Error('Expected buttons');
    expect(first.components[1]).toMatchObject({ style: ButtonStyle.Success, label: 'CS' });
    const menu = components.at(-2);
    if (menu?.type !== ComponentType.ActionRow || menu.components[0].type !== ComponentType.StringSelect)
        throw Error('Expected destinations');
    const options = menu.components[0].options;
    expect(options).toHaveLength(20);
    expect(options[0].label).toMatch(/Row 2 · Swap with/);
    expect(options[0].description).not.toEqual(options[1].description);
    expect(options.every((o) => o.label.length <= 100)).toBe(true);
});
