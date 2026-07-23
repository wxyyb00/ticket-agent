// 从海报读到的 event_info 计算「该补哪些空白基本信息列」（纯函数，可单测）。
// 规则：只填 event **空白**的列，不覆盖用户已填；补上已知币种(THB/KRW)且汇率还是默认 1 时，顺带填默认汇率。
// 票面币种 → 人民币的近似汇率，仅作建场时的默认值（用户可在「票面→人民币汇率」框改）。
export const FX_DEFAULT = { CNY: 1, THB: 0.21, KRW: 0.0053, HKD: 0.92, MOP: 0.89, JPY: 0.048, USD: 7.2, EUR: 7.8 }

// 币种下拉选项（代码 + 显示名）——**唯一事实源**。建场(EventModal)和编辑(EditEventModal)弹窗都 import 这一份，
// 别在组件里各写一份 <option>（曾漏改编辑弹窗）。加币种：这里加一项 + 上面 FX_DEFAULT 加默认汇率。
export const CURRENCIES = [
  { code: 'CNY', label: '人民币 CNY' },
  { code: 'THB', label: '泰铢 THB' },
  { code: 'KRW', label: '韩元 KRW' },
  { code: 'HKD', label: '港币 HKD' },
  { code: 'MOP', label: '澳门币 MOP' },
  { code: 'JPY', label: '日元 JPY' },
  { code: 'USD', label: '美元 USD' },
  { code: 'EUR', label: '欧元 EUR' },
  { code: 'other', label: '其他' },
]

export function isCurrencyCode(value) {
  return CURRENCIES.some((currency) => currency.code === value)
}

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
