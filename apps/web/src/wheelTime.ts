import type { TimeMode } from './components/TimeSelector';

export const TIME_PICKER_MINUTE_INTERVAL = 10;

export const TIME_DIGIT_COUNT = 4;

export function getCurrentTimeDigits() {
    return new Date()
        .toLocaleTimeString('en-CA', {
            hourCycle: 'h23',
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Asia/Taipei',
        })
        .replace(':', '');
}

export function getTimeParts(timeDigits: string) {
    const fallback = getCurrentTimeDigits();
    const digits =
        timeDigits.length === TIME_DIGIT_COUNT ? timeDigits : fallback;
    const hour = Number(digits.slice(0, 2));
    const minute = Number(digits.slice(2, 4));

    if (hour > 23 || minute > 59) {
        return getTimeParts(fallback);
    }

    return { hour, minute };
}

export function getWheelTimeParts(timeDigits: string) {
    const { hour, minute } = getTimeParts(timeDigits);
    const snappedMinute =
        Math.round(minute / TIME_PICKER_MINUTE_INTERVAL) *
        TIME_PICKER_MINUTE_INTERVAL;

    if (snappedMinute >= 60) {
        return {
            hour: (hour + 1) % 24,
            minute: 0,
        };
    }

    return {
        hour,
        minute: snappedMinute,
    };
}

export function committedTime(mode: TimeMode, digits: string) {
    if (mode === 'now' || mode === 'lastTrain') return digits;
    const { hour, minute } = getWheelTimeParts(digits);
    return String(hour).padStart(2, '0') + String(minute).padStart(2, '0');
}
