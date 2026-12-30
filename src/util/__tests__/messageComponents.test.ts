import { ActionRowBuilder, ButtonBuilder, ButtonStyle, TextDisplayBuilder } from 'discord.js';
import { roleButtonId, roleButtonRows, updateRoleButton } from '../messageComponents';

function row(...ids: string[]) {
    const buttons = ids.map((id) =>
        new ButtonBuilder().setStyle(ButtonStyle.Primary).setLabel('Same name').setCustomId(roleButtonId(id, 'prompt'))
    );
    return new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
}

it('edits the exact role on an existing prompt and drops rows that become empty', () => {
    const original = [row('1234', '123'), row('567')];
    const rows = roleButtonRows(original)!;
    const customId = 'buttonRole|{"roleId":"123","_id":"prompt"}';
    expect(updateRoleButton(rows, customId, 'New name')).toBe(true);
    expect(rows[0].toJSON().components).toMatchObject([{ label: 'Same name' }, { label: 'New name', custom_id: customId }]);
    expect(updateRoleButton(rows, roleButtonId('123', 'other'), null)).toBe(false);
    expect(updateRoleButton(rows, roleButtonId('567', 'prompt'), null)).toBe(true);
    expect(rows).toHaveLength(1);
    expect(original[0].toJSON().components[1]).toMatchObject({ label: 'Same name' });
});

it('refuses to replace a mixed layout or an unrelated button', () => {
    const text = new TextDisplayBuilder().setContent('Preserve this text');
    expect(roleButtonRows([row('1'), text])).toBeNull();
    const other = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('verifyRules').setStyle(ButtonStyle.Primary).setLabel('Verify')
    );
    expect(roleButtonRows([row('1'), other])).toBeNull();
});
