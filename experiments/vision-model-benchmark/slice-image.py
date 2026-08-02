#!/usr/bin/env python3
"""把长报价表竖切成若干片，每片顶部补上表头。

两条经验（都是实测踩出来的）：

  1) **每片必须带表头**——第 2 片之后模型看不到列名就会猜错列。

  2) **切口要落在行与行之间**，不要用「固定像素 + 重叠」。
     固定像素切会把某一行劈成两半；靠重叠 + 内容对齐来补，实测**不可靠**——
     模型在相邻的近似重复行上会漏读（真实 3200/3000/3000/2450 被读成 3200/3000/2450），
     导致两片的重叠区对不齐，拼接要么重复要么丢行。
     这里改成先探测表格的水平网格线，把切口对齐到最近的一条线上 → **零重叠、直接拼接**。

用法: slice-image.py <图片> <输出目录> [片数] [表头高度px]
"""
import sys, os
from PIL import Image

src, outdir = sys.argv[1], sys.argv[2]
parts = int(sys.argv[3]) if len(sys.argv) > 3 else 4
header_h = int(sys.argv[4]) if len(sys.argv) > 4 else 180

os.makedirs(outdir, exist_ok=True)
im = Image.open(src).convert('L')          # 灰度用于找线
color = Image.open(src).convert('RGB')     # 原色用于输出
W, H = im.size
px = im.load()

# ── 找水平网格线：某一行里「明显比背景暗」的像素占比超过阈值，就认为是一条线
def darkness_profile():
    prof = []
    step = max(1, W // 300)                # 横向抽样，够用且快
    for y in range(H):
        dark = sum(1 for x in range(0, W, step) if px[x, y] < 200)
        prof.append(dark / len(range(0, W, step)))
    return prof

prof = darkness_profile()
# 网格线 = 横向暗像素占比高的那些 y
lines = [y for y, v in enumerate(prof) if v > 0.85]

def snap(y):
    """把目标切点吸附到最近的一条网格线上（找不到就原样返回）"""
    if not lines:
        return y
    best = min(lines, key=lambda l: abs(l - y))
    return best if abs(best - y) <= 40 else y

body_top = header_h
step_h = (H - body_top) // parts
cuts = [body_top] + [snap(body_top + i * step_h) for i in range(1, parts)] + [H]

header = color.crop((0, 0, W, header_h))
made = []
for i in range(parts):
    top, bottom = cuts[i], cuts[i + 1]
    if bottom - top < 20:
        continue
    body = color.crop((0, top, W, bottom))
    canvas = Image.new('RGB', (W, header_h + body.size[1]), 'white')
    canvas.paste(header, (0, 0))
    canvas.paste(body, (0, header_h))
    p = os.path.join(outdir, f'slice-{i + 1}.jpg')
    canvas.save(p, quality=92)
    made.append(p)
    print(f'{p}  {canvas.size[0]}x{canvas.size[1]}  (原图 y {top}~{bottom})')

print(f'共 {len(made)} 片，原图 {W}x{H}，表头 {header_h}px，探测到 {len(lines)} 条网格线，切口 {cuts[1:-1]}')
