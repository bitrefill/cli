import { describe, expect, it } from 'vitest';
import { detectInitInvocation, firstOperand } from './argv.js';

const argv = (...args: string[]): string[] => ['/node', '/bitrefill', ...args];

describe('firstOperand', () => {
    it('returns the first non-option token', () => {
        expect(firstOperand(argv('--json', 'search-products'))).toBe(
            'search-products'
        );
    });

    it('returns undefined when there is no operand', () => {
        expect(firstOperand(argv('--json'))).toBeUndefined();
        expect(firstOperand(argv())).toBeUndefined();
    });
});

describe('detectInitInvocation', () => {
    it('detects the init subcommand', () => {
        expect(detectInitInvocation(argv('init')).isInit).toBe(true);
        expect(detectInitInvocation(argv('init', '--openclaw')).isInit).toBe(
            true
        );
        expect(detectInitInvocation(argv('--json', 'init')).isInit).toBe(true);
    });

    it('reports --help and -h on the init subcommand', () => {
        expect(detectInitInvocation(argv('init', '--help'))).toEqual({
            isInit: true,
            hasHelp: true,
        });
        expect(detectInitInvocation(argv('init', '-h'))).toEqual({
            isInit: true,
            hasHelp: true,
        });
        expect(detectInitInvocation(argv('init')).hasHelp).toBe(false);
    });

    it('does not treat an option value of "init" as the subcommand', () => {
        expect(
            detectInitInvocation(argv('search-products', '--query', 'init'))
                .isInit
        ).toBe(false);
        expect(
            detectInitInvocation(argv('llm-context', '-o', 'init')).isInit
        ).toBe(false);
    });

    it('leaves `help init` to the help command', () => {
        expect(detectInitInvocation(argv('help', 'init')).isInit).toBe(false);
    });

    it('returns false without arguments', () => {
        expect(detectInitInvocation(argv()).isInit).toBe(false);
    });
});
