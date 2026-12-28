import { expect, test } from 'bun:test';
import { releaseRecorded } from './record';

const entry = {
    tag_name: 'release/v1.2.3',
    draft: false,
    prerelease: false,
    target_commitish: 'source',
    body: 'Source: source\nMetadata: reviewed\n\nNotes\n',
};
const check = (values: Partial<typeof entry>[], tag = true) =>
    releaseRecorded(
        entry.tag_name,
        entry.target_commitish,
        entry.body,
        tag,
        () =>
            JSON.stringify([
                [{ ...entry, tag_name: 'unrelated' }],
                values.map((v) => ({ ...entry, ...v })),
            ])
    );
test('only a matching published release completes a retry', () => {
    expect(
        check([{ body: entry.body.replaceAll('\n', '\r\n').trimEnd() }])
    ).toBe(true);
    expect(check([], false)).toBe(false);
    expect(check([])).toBe(false);
    for (const difference of [
        { draft: true },
        { prerelease: true },
        { target_commitish: 'other' },
        { body: entry.body.replace('reviewed', 'other') },
        { body: entry.body.replace('Notes', 'Stale') },
    ]) {
        expect(() => check([difference])).toThrow('differs');
    }
    expect(() => check([{}], false)).toThrow('differs');
    expect(() => check([{}, {}])).toThrow('differs');
    expect(() =>
        releaseRecorded('tag', 'sha', 'body', false, () => {
            throw new Error('offline');
        })
    ).toThrow('offline');
});
