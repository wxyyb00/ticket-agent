// 从海报读到的 event_info 计算「该补哪些空白基本信息列」（纯函数，可单测）。
// 规则：只填 event **空白**的列，不覆盖用户已填；补上已知币种(THB/KRW)且汇率还是默认 1 时，顺带填默认汇率。
export const FX_DEFAULT = { THB: 0.21, KRW: 0.0053, CNY: 1 }
const FILLABLE = ['tour_name', 'city', 'venue', 'show_dates', 'face_currency']

const isBlank = (v) => v == null || String(v).trim() === ''

// 返回一个 patch 对象（只含需要写入的列），无则空对象。ev=当前 event 行，info=海报读到的 event_info。
export function computeEventInfoFill(ev, info) {
  if (!ev || !info || typeof info !== 'object') return {}
  const patch = {}
  for (const col of FILLABLE) {
    if (isBlank(ev[col]) && !isBlank(info[col])) patch[col] = String(info[col]).trim()
  }
  const cur = patch.face_currency || ev.face_currency
  const fxBlankOrDefault = ev.face_fx_to_cny == null || Number(ev.face_fx_to_cny) === 1
  if (patch.face_currency && fxBlankOrDefault && FX_DEFAULT[cur] != null && FX_DEFAULT[cur] !== 1) {
    patch.face_fx_to_cny = FX_DEFAULT[cur]
  }
  return patch
}
