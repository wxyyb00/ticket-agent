import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { deleteEventCascade, filesOfEvent } from '../lib/deleteEvent.mjs'

// 用内存库建同构表（含外键约束），验证删除顺序真的不违反 FK。
function makeDb() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(`
    CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, artist TEXT NOT NULL, city TEXT);
    CREATE TABLE uploads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id),
      source_type TEXT, file_path TEXT, raw_text TEXT);
    CREATE TABLE face_check_ignored (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id),
      section TEXT NOT NULL);
    CREATE TABLE event_tiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id),
      section TEXT, face_price REAL,
      poster_upload_id INTEGER REFERENCES uploads(id));
    CREATE TABLE listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      upload_id INTEGER NOT NULL REFERENCES uploads(id),
      event_id INTEGER NOT NULL REFERENCES events(id),
      section TEXT, price REAL);
    CREATE TABLE watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id),
      position_key TEXT, UNIQUE(event_id, position_key));
  `)
  // 两场：1 = 要删的，2 = 必须毫发无伤的
  for (const [eid, artist] of [[1, 'PPW'], [2, 'TXT']]) {
    db.prepare('INSERT INTO events (id, artist, city) VALUES (?,?,?)').run(eid, artist, '曼谷')
    db.prepare('INSERT INTO uploads (id, event_id, source_type, file_path) VALUES (?,?,?,?)')
      .run(eid * 10, eid, 'image', `${artist}-a.jpg`)
    db.prepare('INSERT INTO uploads (id, event_id, source_type, raw_text) VALUES (?,?,?,?)')
      .run(eid * 10 + 1, eid, 'text', '粘贴的文本')          // 无 file_path
    db.prepare('INSERT INTO event_tiers (event_id, section, face_price) VALUES (?,?,?)').run(eid, 'A2', 7900)
    db.prepare('INSERT INTO listings (upload_id, event_id, section, price) VALUES (?,?,?,?)')
      .run(eid * 10, eid, 'A2', 18000)
    db.prepare('INSERT INTO listings (upload_id, event_id, section, price) VALUES (?,?,?,?)')
      .run(eid * 10, eid, 'B1', 9000)
    db.prepare('INSERT INTO watchlist (event_id, position_key) VALUES (?,?)').run(eid, '8.21|A2|AH')
  }
  return db
}

const count = (db, table, eid) => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE event_id=?`).get(eid).n

describe('deleteEventCascade 删除整场', () => {
  let db
  beforeEach(() => { db = makeDb() })

  it('四张子表 + events 全部清空（外键顺序正确，不报约束错误）', () => {
    expect(() => deleteEventCascade(db, 1)).not.toThrow()
    for (const t of ['listings', 'watchlist', 'event_tiers', 'uploads']) {
      expect(count(db, t, 1)).toBe(0)
    }
    expect(db.prepare('SELECT * FROM events WHERE id=1').get()).toBeUndefined()
  })

  it('**别的演唱会一条都不能少**（最关键）', () => {
    deleteEventCascade(db, 1)
    expect(count(db, 'listings', 2)).toBe(2)
    expect(count(db, 'watchlist', 2)).toBe(1)
    expect(count(db, 'event_tiers', 2)).toBe(1)
    expect(count(db, 'uploads', 2)).toBe(2)
    expect(db.prepare('SELECT artist FROM events WHERE id=2').get().artist).toBe('TXT')
  })

  it('返回的计数与实际删除数一致', () => {
    expect(deleteEventCascade(db, 1)).toMatchObject({ listings: 2, watchlist: 1, tiers: 1, uploads: 2 })
  })

  it('返回待删文件名：只含有图的 upload，文本来源不列入', () => {
    const r = deleteEventCascade(db, 1)
    expect(r.files).toEqual(['PPW-a.jpg'])
  })

  it('event 不存在 → 返回 null，不抛异常，也不误删别人', () => {
    expect(deleteEventCascade(db, 999)).toBeNull()
    expect(count(db, 'listings', 1)).toBe(2)
    expect(count(db, 'listings', 2)).toBe(2)
  })

  it('filesOfEvent 单独可用，且过滤掉 null file_path', () => {
    expect(filesOfEvent(db, 2)).toEqual(['TXT-a.jpg'])
  })

})

describe('新表 face_check_ignored 必须一起级联删（引用 events）', () => {
  it('删场次后忽略记录不残留，且外键不报错', () => {
    const db = makeDb()
    db.exec("INSERT INTO events (artist) VALUES ('A'), ('B')")
    db.exec("INSERT INTO face_check_ignored (event_id, section) VALUES (1,'F1'), (1,'F2'), (2,'K1')")
    deleteEventCascade(db, 1)
    const left = db.prepare('SELECT event_id, section FROM face_check_ignored').all()
    expect(left).toEqual([{ event_id: 2, section: 'K1' }])   // 只剩别场的
  })
})
