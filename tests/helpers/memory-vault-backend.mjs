/**
 * In-memory vault backend matching `ui/encrypted-vault.js`'s IndexedDB backend interface
 * for Node unit tests exercising real Web Crypto AES-GCM 256 without external dependencies.
 */
export function createMemoryVaultBackend() {
  /** @type {Map<string, any>} */
  const keys = new Map();
  /** @type {Map<number, any>} */
  const encounters = new Map();

  return {
    async getKey(id) {
      return keys.has(id) ? keys.get(id) : null;
    },
    async putKey(id, value) {
      keys.set(id, value);
    },
    async getEncounter(attId) {
      return encounters.has(attId) ? encounters.get(attId) : null;
    },
    async putEncounter(record) {
      encounters.set(record.attId, record);
    },
    async deleteEncounter(attId) {
      encounters.delete(attId);
    },
    async listEncounterMeta() {
      return Array.from(encounters.values()).map((r) => ({
        attId: r.attId,
        savedAt: r.savedAt,
      }));
    },
    async purge() {
      keys.clear();
      encounters.clear();
    },
    _keys: keys,
    _encounters: encounters,
  };
}
