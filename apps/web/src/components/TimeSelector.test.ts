import { expect, setSystemTime, test } from 'bun:test';
import {
    getScheduleDate,
    getScheduleTime,
    normalizeSelection,
} from './TimeSelector';

test('a fixed Taipei time rolls to today without changing the displayed hour', () => {
    try {
        setSystemTime(new Date('2027-01-01T00:05:00+08:00'));
        const yesterday = {
            mode: 'departure',
            dateDigits: '1231',
            timeDigits: '0900',
        } as const;
        const next = normalizeSelection(yesterday);
        expect(next.timeDigits).toBe('0900');
        expect(getScheduleDate(next.dateDigits)).toBe('2027-01-01');
        expect(getScheduleTime(next.timeDigits, next.mode)).toBe('09:00');
        const future = { ...yesterday, dateDigits: '0102' };
        expect(normalizeSelection(future)).toEqual(future);
        expect(
            normalizeSelection({ ...yesterday, mode: 'now' }).timeDigits
        ).toBe('0005');
    } finally {
        setSystemTime();
    }
});
