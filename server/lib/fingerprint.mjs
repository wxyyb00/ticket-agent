// 跨批次追踪键：把"哪个来源(卖家)+哪一场+哪个位置"归一成稳定指纹。
// 同一 fingerprint 在不同上传批次里出现 → 串成价格时间序列（功能2）。
// 注意：**不含价格、不含时间**——价格本就会变，正是要追踪的量。
import crypto from 'node:crypto'

function norm(v) {
  return String(v ?? '').trim().toLowerCase().replace(/\s+/g, '')
}

export function fingerprint(listing) {
  const key = [
    norm(listing.seller_label),
    norm(listing.show_date),
    norm(listing.section_type),
    norm(listing.section),
    norm(listing.row_label),
    norm(listing.seat_no),
  ].join('|')
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)
}
