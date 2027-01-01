import { ActionRowBuilder, ButtonBuilder, ButtonStyle, TextDisplayBuilder } from 'discord.js';
import { roleButtonId, roleButtonRows, publicRoleButtons, roleButtonLabel } from '../messageComponents';

function row(...ids: string[]) {
    const buttons = ids.map((id) =>
        new ButtonBuilder().setStyle(ButtonStyle.Primary).setLabel('Same name').setCustomId(roleButtonId(id, 'prompt'))
    );
    return new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
}

it('reads existing rows by exact button ID, even with duplicate names and an out-of-order database list', () => {
    const original = [row('1234', '123'), row('567')];
    const roles = ['567', '123', '1234'].map((id) => ({ id, name: id === '123' ? 'New name' : 'Same name' }));
    const rows = roleButtonRows(original, 'prompt', roles)!;
    expect(rows).toEqual([['1234', '123'], ['567']]);
    const edited = publicRoleButtons(rows, 'prompt', roles);
    expect(edited[0].toJSON().components).toMatchObject([
        { label: 'Same name' },
        { label: 'New name', custom_id: 'buttonRole|{"roleId":"123","_id":"prompt"}' },
    ]);
    expect(roleButtonRows(original, 'other', roles)).toBeNull();
    expect(roleButtonRows(original, 'prompt', roles.slice(1))).toBeNull();
    expect(roleButtonRows([row('123', '123')], 'prompt', [{ id: '123' }])).toBeNull();
    expect(roleButtonRows([row('123')], 'prompt', roles)).toBeNull();
});

it('shortens button labels without splitting an emoji or changing the stored name', () => {
    const name = 'a'.repeat(78) + '🪿';
    expect(roleButtonLabel(name)).toBe(name);
    expect(roleButtonLabel(name + 'x')).toBe('a'.repeat(78) + '…');
    expect(roleButtonLabel('b'.repeat(100))).toBe('b'.repeat(79) + '…');
});

it('refuses to replace a mixed layout or an unrelated button', () => {
    const text = new TextDisplayBuilder().setContent('Preserve this text');
    expect(roleButtonRows([row('1'), text], 'prompt', [{ id: '1' }])).toBeNull();
    const other = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('verifyRules').setStyle(ButtonStyle.Primary).setLabel('Verify')
    );
    expect(roleButtonRows([row('1'), other], 'prompt', [{ id: '1' }])).toBeNull();
});
