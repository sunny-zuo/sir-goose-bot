import { ActionRowBuilder, ButtonBuilder, ComponentType, APIMessageTopLevelComponent, JSONEncodable } from 'discord.js';

export function roleButtonId(roleId: string, promptId: string): string {
    return `buttonRole|${JSON.stringify({ roleId, _id: promptId })}`;
}

// An edit replaces the entire layout. Never silently drop unfamiliar components.
export function roleButtonRows(
    components: readonly JSONEncodable<APIMessageTopLevelComponent>[]
): ActionRowBuilder<ButtonBuilder>[] | null {
    const rows: ActionRowBuilder<ButtonBuilder>[] = [];
    for (const component of components) {
        const row = component.toJSON();
        if (row.type !== ComponentType.ActionRow) return null;
        const builder = new ActionRowBuilder<ButtonBuilder>();
        for (const button of row.components) {
            if (button.type !== ComponentType.Button || !('custom_id' in button) || !button.custom_id.startsWith('buttonRole|'))
                return null;
            builder.addComponents(ButtonBuilder.from(button));
        }
        rows.push(builder);
    }
    return rows;
}

export function updateRoleButton(rows: ActionRowBuilder<ButtonBuilder>[], customId: string, label: string | null): boolean {
    for (const row of rows) {
        const index = row.components.findIndex(({ data }) => 'custom_id' in data && data.custom_id === customId);
        if (index === -1) continue;
        if (label === null) {
            row.components.splice(index, 1);
            if (!row.components.length) rows.splice(rows.indexOf(row), 1);
        } else {
            row.components[index].setLabel(label);
        }
        return true;
    }
    return false;
}
