import { nextNumber } from './core';

// altool embeds the IrisAPI cause as an NSError description, not a JSON object.
// Reject combined causes even when one of them describes the expected collision.
function duplicateCause(cause: string, number: string) {
    if (
        !/^Error Domain=IrisAPI Code=-19241\b.* UserInfo=\{[\s\S]*\}$/.test(
            cause
        )
    )
        return false;
    for (const key of [
        'Domain',
        'Code',
        'UserInfo',
        'status',
        'source',
        'pointer',
        'code',
    ]) {
        if (cause.match(new RegExp('\\b' + key + '\\s*=', 'g'))?.length !== 1)
            return false;
    }
    const previous = cause.match(/\bpreviousBundleVersion\b/g);
    if (
        previous &&
        (previous.length !== 1 ||
            cause.match(/\bpreviousBundleVersion\s*=\s*(\d+);/)?.[1] !== number)
    )
        return false;
    return (
        /\bstatus=409,/.test(cause) &&
        /\bsource=\{\s*pointer\s*=\s*"\/data\/attributes\/cfBundleVersion";\s*\},/.test(
            cause
        ) &&
        /\bcode=ENTITY_ERROR\.ATTRIBUTE\.INVALID\.DUPLICATE,/.test(cause)
    );
}

export function retryNumber(
    exitCode: number,
    stdout: string,
    stderr: string,
    number: string,
    allowRebuild: boolean
) {
    if (exitCode === 0) return;
    if (exitCode === 1 && allowRebuild && !stderr.trim()) {
        let result;
        try {
            result = JSON.parse(stdout);
        } catch {
            throw new Error('Unrecognized Apple upload failure.');
        }
        const errors = result?.['product-errors'];
        const error =
            Array.isArray(errors) && errors.length === 1
                ? errors[0]
                : undefined;
        const info = error?.userInfo;
        const cause = info?.NSUnderlyingError;
        if (
            error?.code === -19232 &&
            info?.['iris-code'] ===
                'ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE' &&
            Object.keys(result).every((key) =>
                [
                    'tool-version',
                    'tool-path',
                    'os-version',
                    'product-errors',
                ].includes(key)
            ) &&
            Object.keys(error).every((key) =>
                ['code', 'message', 'userInfo'].includes(key)
            ) &&
            Object.keys(info).every((key) =>
                [
                    'NSUnderlyingError',
                    'NSLocalizedDescription',
                    'NSLocalizedFailureReason',
                    'previousBundleVersion',
                    'iris-code',
                ].includes(key)
            ) &&
            info?.previousBundleVersion === number &&
            typeof cause === 'string' &&
            duplicateCause(cause, number)
        )
            return nextNumber([number], 0);
    }
    throw new Error(
        'IPA upload failed. No automatic retries remain for this response.'
    );
}
