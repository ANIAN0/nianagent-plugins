import tailwindcss from "@tailwindcss/vite";
import { moonPluginWeb } from "@moon/plugin-sdk/vite";

export default {
  root: import.meta.dirname,
  build: { rolldownOptions: { output: { sourcemapExcludeSources: true } } },
  plugins: [tailwindcss(), moonPluginWeb({ id: "file-workbench", entry: "web.tsx" })],
};
