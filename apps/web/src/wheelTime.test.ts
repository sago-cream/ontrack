import { expect, test } from 'bun:test';
import { committedTime } from './wheelTime';

test('Done commits the displayed wheel even without a scroll event', () => {
    expect(committedTime('departure', '2359')).toBe('0000');
    expect(committedTime('arrival', '0904')).toBe('0900');
    expect(committedTime('departure', '0956')).toBe('1000');
    expect(committedTime('lastTrain', '2359')).toBe('2359');
    expect(committedTime('now', '0904')).toBe('0904');
});
