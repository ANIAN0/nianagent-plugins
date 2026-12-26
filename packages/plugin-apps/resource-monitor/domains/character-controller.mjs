import { monitorOperations } from "../contract.mjs"

export function createCharacterOperations(gateway) {
  return {
    characterList: {
      ...monitorOperations.characterList,
      execute: gateway.listCharacters,
    },
    characterMedia: {
      ...monitorOperations.characterMedia,
      execute: gateway.media,
    },
    characterSave: {
      ...monitorOperations.characterSave,
      execute: gateway.saveCharacter,
    },
    characterUploadAsset: {
      ...monitorOperations.characterUploadAsset,
      execute: gateway.uploadAsset,
    },
    characterApply: {
      ...monitorOperations.characterApply,
      execute: gateway.apply,
    },
  }
}
