import tailwindcss from "@tailwindcss/vite";
import { moonPluginWeb } from "@moon/plugin-sdk/vite";

export default {
  root: import.meta.dirname,
  plugins: [tailwindcss(), moonPluginWeb({ id: "project-manager", entry: "web.tsx" })],
};
