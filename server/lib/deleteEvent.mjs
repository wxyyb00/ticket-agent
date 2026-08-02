// 删除整场演唱会的级联逻辑。
// ⚠️ 四张子表(listings/watchlist/event_tiers/uploads)都 REFERENCES events(id) 但
// **没有 ON DELETE CASCADE**,且 foreign_keys=1 → 必须从叶子往根按序删,否则外键报错。
// 收 db 句柄而非 import 全局 db,是为了能用 :memory: 库单测（别在别处手写这套 DELETE）。

// 收集该 event 名下的原图文件名。模块本身不碰文件系统（保持可测），
// 由调用方按现有 unlink 模式删盘上文件。
export function filesOfEvent(db, eventId) {
  return db.prepare('SELECT file_path FROM uploads WHERE event_id=? AND file_path IS NOT NULL')
    .all(eventId).map((r) => r.file_path).filter(Boolean)
}

// 级联删除。返回各表删除条数 + 待删文件名。event 不存在则返回 null（调用方给 404）。
export function deleteEventCascade(db, eventId) {
  const id = Number(eventId)
  const ev = db.prepare('SELECT id FROM events WHERE id=?').get(id)
  if (!ev) return null

  const files = filesOfEvent(db, id)
  const del = (sql) => db.prepare(sql).run(id).changes

  db.exec('BEGIN')
  try {
    // 顺序即外键安全顺序：叶子 → 根。listings 同时引用 uploads，必须最先删。
    const listings = del('DELETE FROM listings  WHERE event_id=?')
    const watchlist = del('DELETE FROM watchlist WHERE event_id=?')
    const tiers = del('DELETE FROM event_tiers WHERE event_id=?')
    del('DELETE FROM face_check_ignored WHERE event_id=?')
    const uploads = del('DELETE FROM uploads    WHERE event_id=?')
    del('DELETE FROM events WHERE id=?')
    db.exec('COMMIT')
    return { listings, watchlist, tiers, uploads, files }
  } catch (e) {
    db.exec('ROLLBACK')   // 删一半失败 → 整体回滚，不留半残数据
    throw e
  }
}
