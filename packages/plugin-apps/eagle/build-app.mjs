import { agentTools } from "./agent-tools.mjs"
import { topics } from "./guide.mjs"

export const { operations, piTools } = agentTools
export const assets = [
  ...Object.keys(topics).map((topic) => "guides/" + topic + ".md"),
  "sheet.py",
  "quality.py",
  "raw.py",
  "develop.py",
]
