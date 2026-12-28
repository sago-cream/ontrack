import { expect, test } from 'bun:test';
import { assertWorkerOrder, deploymentTransaction } from './worker';

const current = '1'.repeat(40),
    candidate = '2'.repeat(40);
const bindings = [{ name: 'RELEASE_SHA', type: 'plain_text', text: current }];
test.each(['behind', 'diverged', 'unknown'])(
    'a %s publication cannot deploy or roll back the active Worker',
    async (status) => {
        const writes: string[] = [];
        const run = async () => {
            assertWorkerOrder(bindings, candidate, (from, to) => {
                expect([from, to]).toEqual([current, candidate]);
                return status;
            });
            await deploymentTransaction(
                (operation) => {
                    writes.push(operation);
                },
                async () => {}
            );
        };
        await expect(run()).rejects.toThrow('descend');
        expect(writes).toEqual([]);
    }
);
test('only verified forward changes and same-source retries proceed', () => {
    assertWorkerOrder(bindings, candidate, () => 'ahead');
    assertWorkerOrder(bindings, current, () => {
        throw new Error('unexpected comparison');
    });
    expect(() => assertWorkerOrder([], candidate, () => 'ahead')).toThrow(
        'verify'
    );
    expect(() =>
        assertWorkerOrder(bindings, candidate, () => {
            throw new Error('offline');
        })
    ).toThrow('offline');
});
