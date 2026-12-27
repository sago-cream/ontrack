import { describe, expect, test } from 'bun:test';

import { storyTrains } from './fixtures/storyFixtures';
import {
    createShareMessageTemplateValues,
    getSampleShareMessageTemplateValues,
    getShareMessagePresets,
    parseShareMessageTemplate,
    renderShareMessageTemplate,
    resolveStoredShareMessageTemplate,
} from './shareMessage';

describe('share message templates', () => {
    test('transfer messages use the saved format and final train number', () => {
        const first = { ...storyTrains[0], trainNo: '1135' };
        const second = { ...storyTrains[1], trainNo: '137', delay: 4 };
        const values = createShareMessageTemplateValues({
            train: {
                ...first,
                trainNo: '1135:1210:137',
                departureTime: '09:50',
                arrivalTime: '11:56',
                delay: undefined,
                transfer: {
                    first,
                    second,
                    via: '新竹',
                    viaId: '1210',
                    reach: '10:48',
                    leave: '11:03',
                    wait: 15,
                },
            },
            origin: '臺北',
            destination: '臺中',
            trainType: '自強',
            arrivalTime: '11:56',
            line: '',
            delay: '誤點 4 分鐘',
        });
        const render = (template: string) =>
            renderShareMessageTemplate(
                resolveStoredShareMessageTemplate(template, 'zh-TW'),
                values
            );
        expect(render('arrivalOnly')).toBe('11:56到臺中');
        expect(render('routeArrival')).toBe('臺北→臺中 11:56到');
        expect(
            render('{{departureTime}}–{{arrivalTime}} #{{trainNumber}}')
        ).toBe('09:50–11:56 #137');
    });

    test('renders text and selected train fields together', () => {
        const values = getSampleShareMessageTemplateValues('en');

        expect(
            renderShareMessageTemplate(
                'Taking {{trainType}} {{trainNumber}} to {{destination}} at {{arrivalTime}}',
                values
            )
        ).toBe('Taking Local 1120 to Taipei at 09:41');
    });

    test('keeps unknown fields visible so custom text is not lost', () => {
        const values = getSampleShareMessageTemplateValues('en');

        expect(
            renderShareMessageTemplate(
                '{{destination}} {{platform}} {{constructor}} {{toString}}',
                values
            )
        ).toBe('Taipei {{platform}} {{constructor}} {{toString}}');
    });

    test('renders adjacent fields once and keeps prototype names literal', () => {
        const values = {
            ...getSampleShareMessageTemplateValues('zh-TW'),
            destination: '{{origin}}',
            platform: 'not an editor token',
        };
        expect(
            renderShareMessageTemplate(
                '  到{{destination}}{{arrivalTime}} {{__proto__}}{{hasOwnProperty}} {{platform}}  ',
                values
            )
        ).toBe(
            '到{{origin}}09:41 {{__proto__}}{{hasOwnProperty}} {{platform}}'
        );
    });

    test('migrates both legacy format settings', () => {
        expect(resolveStoredShareMessageTemplate('arrivalOnly', 'en')).toBe(
            'Arrive at {{destination}} at {{arrivalTime}}'
        );
        expect(resolveStoredShareMessageTemplate('routeArrival', 'zh-TW')).toBe(
            '{{origin}}→{{destination}} {{arrivalTime}}到'
        );
    });

    test('parses known fields as inline tokens without hiding unknown text', () => {
        expect(
            parseShareMessageTemplate(
                'Take {{trainType}} to {{destination}} {{platform}}'
            )
        ).toEqual([
            { type: 'text', value: 'Take ' },
            { type: 'token', token: 'trainType' },
            { type: 'text', value: ' to ' },
            { type: 'token', token: 'destination' },
            { type: 'text', value: ' {{platform}}' },
        ]);
    });

    test('uses the composed ride message as the final preset', () => {
        expect(getShareMessagePresets('zh-TW').at(-1)).toEqual({
            id: 'ride',
            template:
                '我搭{{trainType}}{{trainNumber}} {{arrivalTime}}到{{destination}}',
        });
    });
});
