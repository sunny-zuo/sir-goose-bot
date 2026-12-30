import type Client from '#src/Client';
import { fetchGooseImage } from './fun/goose';
import { Course } from './uwaterloo/course';

jest.mock('#util/logger', () => ({ logger: { error: jest.fn() } }));
afterEach(() => jest.restoreAllMocks());

it('requests a random photo with Unsplash credentials in the headers', async () => {
    const photo = { urls: { small: 'https://example.com/goose' }, user: { name: 'Photographer' } };
    const request = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(photo));
    const env = process.env;
    process.env = { ...env, UNSPLASH_ACCESS_KEY: 'test-key' };
    try {
        expect(await fetchGooseImage()).toEqual(photo);
        expect(request).toHaveBeenCalledWith(
            'https://api.unsplash.com/photos/random?query=goose',
            expect.objectContaining({ headers: { Authorization: 'Client-ID test-key', 'Accept-Version': 'v1' }, redirect: 'error' })
        );
    } finally {
        process.env = env;
    }
});

it('rejects unsuccessful HTTP status codes without exposing the response', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message: 'private' }, { status: 429 }));
    await expect(fetchGooseImage()).rejects.toThrow('Request to api.unsplash.com returned HTTP 429');
});

async function lookup(response: object) {
    const request = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(response));
    const editReply = jest.fn();
    const interaction = { deferReply: jest.fn(), editReply };
    const options = { getString: () => 'MATH 135' };
    const command = new Course({} as Client);
    type Args = Parameters<Course['execute']>;
    await command.execute(interaction as unknown as Args[0], options as unknown as Args[1]);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe('https://uwflow.com/graphql');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string).variables).toEqual({ code: 'math135' });
    return editReply.mock.calls[0][0].embeds[0].toJSON();
}

it('renders course information from a GraphQL response', async () => {
    const course = { code: 'math135', name: 'Algebra', description: 'Description', rating: { liked: 1, easy: 0.65, useful: 1 } };
    expect((await lookup({ data: { course: [course] } })).title).toBe('MATH135: Algebra');
});

it('distinguishes a GraphQL error with HTTP 200 from a missing course', async () => {
    const response = await lookup({ data: { course: [] }, errors: [{ message: 'provider failure' }] });
    expect(response.description).toContain('An error occurred');
});
