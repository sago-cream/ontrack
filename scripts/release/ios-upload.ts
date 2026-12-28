import { nextNumber } from './core';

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
            info?.previousBundleVersion === number &&
            typeof cause === 'string' &&
            /\bstatus=409,/.test(cause) &&
            /\bcode=ENTITY_ERROR\.ATTRIBUTE\.INVALID\.DUPLICATE,/.test(cause) &&
            /\bpointer\s*=\s*"\/data\/attributes\/cfBundleVersion";/.test(
                cause
            ) &&
            !result['product-successes']
        )
            return nextNumber([number], 0);
    }
    throw new Error(
        'IPA upload failed. No automatic retries remain for this response.'
    );
}
