import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Error throwing rule (see README "Error rule"): only AppError subclasses may be thrown.
const THROW_RULES = [
  {
    selector: "ThrowStatement > NewExpression[callee.name='Error']",
    message: 'Do not throw generic Error. Throw an AppError subclass from src/errors.ts.',
  },
  {
    selector: "ThrowStatement > NewExpression[callee.name=/^(TypeError|RangeError|SyntaxError)$/]",
    message: 'Do not throw built-in errors. Throw an AppError subclass from src/errors.ts.',
  },
  {
    selector: 'ThrowStatement > Literal',
    message: 'Never throw literals. Throw an AppError subclass.',
  },
  {
    selector: 'ThrowStatement > TemplateLiteral',
    message: 'Never throw strings. Throw an AppError subclass.',
  },
];

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      'no-throw-literal': 'error',
      'no-restricted-syntax': ['error', ...THROW_RULES],
    },
  },
  {
    // errors.ts is the only place that defines error types.
    files: ['src/errors.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
);
