// 加价倍数计算（纯函数，可单测）。这是涉钱的核心：
// 黄牛售价 item.price 一律人民币 CNY；票面 faceLocal 是当地币种(THB/KRW…)，
// 乘汇率 fx 折成人民币后才能比：markup = price / (faceLocal × fx)。
// 优先用该行自带的 face_price（黄牛表里的票面），否则查海报 event_tiers（faces: section→faceLocal）。
export function attachFace(item, faces, fx) {
  const key = String(item.section ?? '').trim().toUpperCase()
  const faceLocal = item.face_price != null ? item.face_price : (faces && faces.get(key))
  if (faceLocal == null || !item.price) return item
  const faceCny = faceLocal * (fx || 1)
  return {
    ...item,
    face_price: faceLocal,
    face_cny: Math.round(faceCny),
    markup: faceCny > 0 ? Math.round((item.price / faceCny) * 100) / 100 : null,
  }
}
