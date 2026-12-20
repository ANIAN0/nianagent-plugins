import { topics } from "./guide.mjs"
import manifest from "./package.json" with { type: "json" }

export const { operations, piTools } = manifest.moon
export const assets = [
  ...Object.keys(topics).map((topic) => "guides/" + topic + ".md"),
  "sheet.py",
  "quality.py",
  "raw.py",
  "develop.py",
]
