import { moonPluginWeb } from "@moon/plugin-sdk/vite"

export default {
  root: import.meta.dirname,
  plugins: [
    moonPluginWeb({
      id: "example-note",
      entry: "web.tsx",
      application: "app.mjs",
    }),
  ],
}
