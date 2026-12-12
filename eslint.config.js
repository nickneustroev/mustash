import tseslint from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";

export default [
  { ignores: ["**/dist/**", "**/node_modules/**", "temp/**", "apps/web/*.d.ts"] },
  {
    files: ["**/*.ts"],
    ignores: ["dist/**", "apps/auto-playlists/dist/**", "node_modules/**"],
    languageOptions: {
      parser,
      ecmaVersion: 2022,
      sourceType: "module",
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
];
