/** OCW_State.gs (SAFE REPLACE)
 * Version: OCW_STATE_2026-02-12A
 * Store per channel+sender_id state: top3_room_ids
 */

function OCW_STATE_key(channel, senderId) {
  return "OCW_STATE|" + String(channel || "") + "|" + String(senderId || "");
}

function OCW_STATE_get(channel, senderId) {
  const key = OCW_STATE_key(channel, senderId);
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (_) {} }

  const raw = PropertiesService.getScriptProperties().getProperty(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function OCW_STATE_set(channel, senderId, obj, ttlSeconds) {
  const key = OCW_STATE_key(channel, senderId);
  const payload = JSON.stringify(obj || {});
  const ttl = Math.max(60, Math.min(21600, ttlSeconds || 1800)); // 1m..6h
  CacheService.getScriptCache().put(key, payload, ttl);
  PropertiesService.getScriptProperties().setProperty(key, payload);
  return true;
}
