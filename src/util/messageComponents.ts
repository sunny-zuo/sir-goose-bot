import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, APIMessageTopLevelComponent, JSONEncodable } from 'discord.js';

export function roleButtonId(roleId: string, promptId: string): string {
    return `buttonRole|${JSON.stringify({ roleId, _id: promptId })}`;
}

export function roleButtonLabel(name: string): string {
    return name.length <= 80 ? name : name.slice(0, 79).replace(/[\uD800-\uDBFF]$/u, '') + '…';
}

// The stored list can be in a different order. Match each button exactly once.
export function roleButtonRows(
    components: readonly JSONEncodable<APIMessageTopLevelComponent>[],
    promptId: string,
    roles: readonly { id: string }[]
): string[][] | null {
    const ids = new Map(roles.map(({ id }) => [roleButtonId(id, promptId), id]));
    const rows: string[][] = [];
    for (const component of components) {
        const row = component.toJSON();
        if (row.type !== ComponentType.ActionRow) return null;
        const buttons: string[] = [];
        for (const button of row.components) {
            if (button.type !== ComponentType.Button || !('custom_id' in button)) return null;
            const id = ids.get(button.custom_id);
            if (!id) return null;
            buttons.push(id);
            ids.delete(button.custom_id);
        }
        rows.push(buttons);
    }
    return ids.size ? null : rows;
}

export function publicRoleButtons(rows: readonly (readonly string[])[], promptId: string, roles: readonly { id: string; name: string }[]) {
    const names = new Map(roles.map(({ id, name }) => [id, name]));
    return rows.map((row) =>
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            row.map((id) =>
                new ButtonBuilder()
                    .setStyle(ButtonStyle.Primary)
                    .setCustomId(roleButtonId(id, promptId))
                    .setLabel(roleButtonLabel(names.get(id)!))
            )
        )
    );
}
