/**
 * Subcommand detection for the pre-connect dispatch in `index.ts`, kept here
 * so it can be unit tested without importing the CLI entry point.
 */
export interface InitInvocation {
    isInit: boolean;
    hasHelp: boolean;
}

/** The subcommand is the first operand; an option value is never one. */
export function firstOperand(argv: readonly string[]): string | undefined {
    return argv.slice(2).find((arg) => !arg.startsWith('-'));
}

export function detectInitInvocation(argv: readonly string[]): InitInvocation {
    const args = argv.slice(2);
    return {
        isInit: firstOperand(argv) === 'init',
        hasHelp: args.includes('--help') || args.includes('-h'),
    };
}
