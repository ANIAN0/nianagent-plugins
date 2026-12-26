import {
  RESOURCE_REF_VERSION,
  RESOURCE_RESOLVE_PURPOSES,
} from "./resource-ref.mjs"

// JSON wire shape for operation declarations. Runtime validation belongs to the SDK.
const text = (maxLength) => ({
  type: "string",
  minLength: 1,
  maxLength,
  pattern: "\\S",
})

export const resourcePurposeSchema = {
  type: "string",
  enum: [...RESOURCE_RESOLVE_PURPOSES],
}

export const resourceRefSchema = {
  type: "object",
  properties: {
    version: { type: "integer", enum: [RESOURCE_REF_VERSION] },
    provider: {
      type: "string",
      pattern: "^[a-z][a-z0-9-]{0,63}$",
      maxLength: 64,
    },
    kind: text(128),
    id: text(2048),
    revision: text(512),
    snapshot: {
      type: "object",
      properties: {
        title: text(512),
        mimeType: text(256),
        thumbnail: { type: "string" },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  required: ["version", "provider", "kind", "id"],
  additionalProperties: false,
}
