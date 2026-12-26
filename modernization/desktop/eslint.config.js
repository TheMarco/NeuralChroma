import parser from "@typescript-eslint/parser";

import hooks from "eslint-plugin-react-hooks";

export default [{
  plugins: { "react-hooks": hooks },
  files: ["src/**/*.{ts,tsx}"],
  languageOptions: { parser },
  rules: {
    "no-async-promise-executor": "error",
    "no-constant-binary-expression": "error",
    "react-hooks/rules-of-hooks": "error",
    "react-hooks/exhaustive-deps": "warn",
    "no-debugger": "error",
    "no-duplicate-case": "error",
    "no-fallthrough": "error",
    "no-self-compare": "error",
    "no-unreachable": "error",
    "valid-typeof": "error",
  },
}];
