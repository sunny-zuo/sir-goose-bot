import { Collection, ComponentType, ModalSubmitFields } from 'discord.js';
import { readRuleInput } from './input';

const json = '{"v":2,"rules":[],"unverified":{"roles":["New 🪿"]}}';
const attachment = {
    id: '123',
    name: 'rules.json',
    url: 'https://cdn.discordapp.com/ephemeral-attachments/42/123/rules.json?ex=123&hm=private',
    size: Buffer.byteLength(json),
};

function fields(text: string, uploads?: (typeof attachment)[]): ModalSubmitFields {
    const input = { type: ComponentType.TextInput, customId: 'ruleStringInput', value: text };
    const files = {
        type: ComponentType.FileUpload,
        customId: 'ruleFile',
        attachments: uploads?.length ? new Collection(uploads.map((file) => [file.id, file])) : undefined,
    };
    // Exercise discord.js's own field extraction, including an unfilled file input.
    return Reflect.construct(ModalSubmitFields, [uploads ? [{ component: input }, { component: files }] : [{ component: input }]]);
}

afterEach(() => jest.restoreAllMocks());

it('accepts paste in old and new forms without treating pasted URLs as downloads', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected download'));
    for (const input of [fields(json), fields(json, []), fields(attachment.url, [])]) {
        expect(await readRuleInput(input)).toEqual({ success: true, value: input.getTextInputValue('ruleStringInput') });
    }
    expect(fetch).not.toHaveBeenCalled();
});

it.each([
    fields('  ', []),
    fields('a'.repeat(4001), []),
    fields(json, [attachment]),
    fields('', [attachment, { ...attachment, id: '456' }]),
    ...[
        { name: 'rules.json.txt' },
        { size: 0 },
        { size: 65537 },
        { url: 'http://cdn.discordapp.com/attachments/42/123/rules.json' },
        { url: 'https://example.com/attachments/42/123/rules.json' },
        { url: 'https://user@cdn.discordapp.com/attachments/42/123/rules.json' },
        { url: 'https://cdn.discordapp.com/attachments/42/456/other.json' },
        { url: 'https://cdn.discordapp.com/not-an-attachment' },
        { url: 'bad URL' },
    ].map((change) => fields('', [{ ...attachment, ...change }])),
])('rejects invalid input before any network access (case %#)', async (input) => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected download'));
    expect((await readRuleInput(input)).success).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
});

it('accepts exactly 64 KiB of UTF-8 and does not follow redirects', async () => {
    const text = json + ' '.repeat(65536 - attachment.size);
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(text));
    expect(await readRuleInput(fields('', [{ ...attachment, size: 65536 }]))).toEqual({ success: true, value: text });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
        new URL(attachment.url),
        expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) })
    );
});

it('cancels a stream as soon as the stated byte count is exceeded', async () => {
    const cancel = jest.fn();
    const stream = new ReadableStream({
        pull(controller) {
            controller.enqueue(new Uint8Array(32));
        },
        cancel,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream));
    expect((await readRuleInput(fields('', [attachment]))).success).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
});

it('rejects partial, non-UTF8, failed and interrupted responses without exposing signed URLs', async () => {
    const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(json.slice(1)))
        .mockResolvedValueOnce(new Response(new Uint8Array(attachment.size).fill(255)))
        .mockResolvedValueOnce(new Response(json, { status: 403 }))
        .mockRejectedValueOnce(new Error(attachment.url));
    for (let i = 0; i < 4; i++) {
        const result = await readRuleInput(fields('', [attachment]));
        expect(result.success).toBe(false);
        expect(JSON.stringify(result)).not.toContain('private');
    }
    expect(fetch).toHaveBeenCalledTimes(4);
});
