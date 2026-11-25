/** Vite's import.meta.glob, as test/node/helpers.ts uses it to read the migrations as text. */
interface ImportMeta {
  glob<T>(pattern: string, options: { query: "?raw"; import: "default"; eager: true }): Record<string, T>;
}
