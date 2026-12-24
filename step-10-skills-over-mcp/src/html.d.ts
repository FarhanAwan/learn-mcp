// Vite's "?raw": import a file's text as a string.
declare module "*.html?raw" {
  const text: string;
  export default text;
}
declare module "*.md?raw" {
  const text: string;
  export default text;
}
