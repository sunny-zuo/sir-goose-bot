import { FileUploadBuilder, LabelBuilder, ModalBuilder, ModalSubmitFields, TextInputBuilder, TextInputStyle } from 'discord.js';
import type { Result } from '#types/index';

const fileLimit = 64 * 1024;

export function ruleImportModal() {
    return new ModalBuilder()
        .setCustomId('verifyRulesModal')
        .setTitle('Preview verification rules')
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Paste rules from the builder')
                .setDescription('You’ll review the changes before saving.')
                .setTextInputComponent(
                    new TextInputBuilder().setCustomId('ruleStringInput').setStyle(TextInputStyle.Paragraph).setRequired(false)
                ),
            new LabelBuilder()
                .setLabel('Or upload a JSON file')
                .setDescription('One .json file, up to 64 KB.')
                .setFileUploadComponent(new FileUploadBuilder().setCustomId('ruleFile').setMinValues(0).setMaxValues(1).setRequired(false))
        );
}

export async function readRuleInput(fields: ModalSubmitFields): Promise<Result<string, string>> {
    const text = fields.fields.has('ruleStringInput') ? (fields.getTextInputValue('ruleStringInput') ?? '').trim() : '';
    // A form opened before the update only has the paste field.
    const files = fields.fields.has('ruleFile') ? fields.getUploadedFiles('ruleFile') : null;
    const count = (text ? 1 : 0) + (files?.size ?? 0);
    if (count !== 1) {
        return { success: false, error: 'Paste your rules or upload one JSON file. Choose just one.' };
    }
    if (text.length > 4000) return { success: false, error: 'For more than 4,000 characters, upload a JSON file instead.' };
    if (text) return { success: true, value: text };

    const file = files?.first();
    if (!file || !/\.json$/i.test(file.name) || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > fileLimit) {
        return { success: false, error: 'Choose a .json file up to 64 KB from the rule builder.' };
    }

    // Only fetch the resolved Discord attachment. Never accept a URL in pasted text or follow redirects.
    const url = URL.parse(file.url);
    const path = url?.pathname.match(/^\/(?:ephemeral-)?attachments\/\d+\/(\d+)\/[^/]+$/);
    const unreadable = { success: false, error: 'I couldn’t read that file. Upload the JSON again or paste the rules.' } as const;
    if (url?.origin !== 'https://cdn.discordapp.com' || url.username || url.password || path?.[1] !== file.id) return unreadable;

    try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
        if (response.status !== 200 || !response.body) {
            await response.body?.cancel();
            return unreadable;
        }
        // Cap the actual bytes too, even when Content-Length is absent.
        const bytes = new Uint8Array(file.size);
        let offset = 0;
        for await (const chunk of response.body) {
            if (offset + chunk.length > bytes.length) return unreadable;
            bytes.set(chunk, offset);
            offset += chunk.length;
        }
        if (offset !== bytes.length) return unreadable;
        return { success: true, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
        // A download error can contain the signed URL.
        return unreadable;
    }
}
