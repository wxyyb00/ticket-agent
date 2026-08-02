// SQLite 初始化与建表，用 Node 24 内置的 node:sqlite（免原生编译）。
// 单文件库，零配置；量大再迁 Postgres。
// 设计要点：listings 是**快照式**——每次上传都新插入行，永不覆盖，
// 从而天然保留价格时间序列（功能 2/3）。溯源字段随每条 listing 落库。
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, '..', 'data')
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads')

fs.mkdirSync(UPLOAD_DIR, { recursive: true })

const db = new DatabaseSync(path.join(DATA_DIR, 'ticket.db'))
db.exec('PRAGMA journal_mode = WAL;')

db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  artist         TEXT NOT NULL,
  tour_name      TEXT,
  city           TEXT,
  venue          TEXT,
  show_dates     TEXT,                    -- 巡演多场日期，逗号分隔，如 "8.21,8.22,8.23"
  face_currency  TEXT DEFAULT 'CNY',      -- 票面原价的币种（泰国站=THB）
  face_fx_to_cny REAL DEFAULT 1,          -- 票面币种 → 人民币汇率（THB≈0.21）；黄牛售价本身就是 CNY
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 官方海报解析出的"分区 → 原价"基准（功能0，可选）。
CREATE TABLE IF NOT EXISTS event_tiers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id         INTEGER NOT NULL REFERENCES events(id),
  tier_name        TEXT,                     -- 票种/档位名：VIP/MG/内场… 同价不同票种靠它区分
  section_type     TEXT,                     -- 内场 | 看台 | 山顶 | 其他
  section          TEXT,                     -- 区
  face_price       REAL,                     -- 票面原价
  currency         TEXT DEFAULT 'CNY',
  poster_upload_id INTEGER REFERENCES uploads(id),
  source_excerpt   TEXT,                     -- 海报上逐字读到的原文
  provisional      INTEGER DEFAULT 0,        -- 1=报价截图自动建、待核对；0=海报确认/手动/权威
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS uploads (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id          INTEGER NOT NULL REFERENCES events(id),
  source_type       TEXT NOT NULL,           -- 'image' | 'text' | 'poster'
  file_path         TEXT,                    -- 图片：相对 data/uploads 的文件名
  raw_text          TEXT,                    -- 文本：原文全文
  original_filename TEXT,
  seller_label      TEXT,                    -- 来源/卖家标签（同名不同色的表用户命名）
  quote_date        TEXT,                    -- 报价日期（这批价格是哪天的），YYYY-MM-DD 或 M.D
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 用户在「找位置」里关注的位置（跨表聚合，position_key = 归一 show_date|section|row_label）
CREATE TABLE IF NOT EXISTS watchlist (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     INTEGER NOT NULL REFERENCES events(id),
  position_key TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, position_key)
);

-- 被用户「删掉」的报价校对建议。建议本身是实时算出来的，没有实体行可删，
-- 所以把「别再提示这个区」记在这里。**引用 events → 必须进 deleteEventCascade。**
CREATE TABLE IF NOT EXISTS face_check_ignored (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL REFERENCES events(id),
  section    TEXT    NOT NULL,
  created_at TEXT    DEFAULT (datetime('now')),
  UNIQUE(event_id, section)
);

CREATE TABLE IF NOT EXISTS listings (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  upload_id      INTEGER NOT NULL REFERENCES uploads(id),
  event_id       INTEGER NOT NULL REFERENCES events(id),
  seller_label   TEXT,                       -- 来源/卖家标签（同名不同色的表由用户区分命名）
  show_date      TEXT,                       -- 该座位对应的演出日期，如 "8.21"
  section_type   TEXT,                       -- 由分区代码推断：内场/看台/三层（可空）
  section        TEXT,                       -- 分区代码，如 A2 / B2 / SM / R
  section_scope  TEXT DEFAULT 'exact',       -- exact | face_tier_random（同票面档所有区随机）
  row_label      TEXT,                       -- 排的原始标签（字母或数字），如 "AH" / "3"
  row_rank       INTEGER,                    -- 排的名次估计（A=1…；双字母 base-26），用于"前N排"筛选
  seat_no        TEXT,
  quantity       INTEGER,                    -- 张数（连坐数），可空
  price          REAL,                       -- 黄牛售价，**人民币 CNY**
  face_price     REAL,                       -- 票面原价（当地币种，如 THB），若表中/海报有
  currency       TEXT DEFAULT 'CNY',         -- 售价币种，固定 CNY
  status         TEXT DEFAULT 'available',   -- available | sold
  note           TEXT,                       -- 备注：贴台/皇帝位/连坐/反贴/第一排 等选位信息
  source_excerpt TEXT,                       -- 模型逐字读到的原文
  source_bbox    TEXT,                       -- JSON [x,y,w,h] 图片内近似框，可空
  source_locator TEXT,                       -- 文本：字符区间/行号，可空
  fingerprint    TEXT,                       -- 归一(卖家+日期+区+排)，用于跨批次追踪
  captured_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_listings_event       ON listings(event_id);
CREATE INDEX IF NOT EXISTS idx_listings_fingerprint ON listings(fingerprint);
CREATE INDEX IF NOT EXISTS idx_uploads_event         ON uploads(event_id);
CREATE INDEX IF NOT EXISTS idx_event_tiers_event     ON event_tiers(event_id);
CREATE INDEX IF NOT EXISTS idx_watchlist_event       ON watchlist(event_id);
`)

// 兼容已存在的旧库：guarded ADD COLUMN（重复列会抛错，忽略即可）。
for (const stmt of [
  "ALTER TABLE uploads ADD COLUMN seller_label TEXT",
  "ALTER TABLE uploads ADD COLUMN quote_date TEXT",
  "ALTER TABLE event_tiers ADD COLUMN tier_name TEXT",   // 票种/档位名：VIP/MG/内场… 支持同价不同票种
  // provisional=1：报价截图自动建的原价基准，待人工核对；0=海报确认/手动/老数据，均视为权威。
  // 存量库 ADD 后老档全默认 0（不误标待核对）。
  "ALTER TABLE event_tiers ADD COLUMN provisional INTEGER DEFAULT 0",
  "ALTER TABLE listings ADD COLUMN section_scope TEXT DEFAULT 'exact'",
]) {
  try { db.exec(stmt) } catch { /* 列已存在 */ }
}

export default db
