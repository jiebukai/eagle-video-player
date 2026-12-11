"""生成插件占位图标 logo.png（256x256，深色圆角背景 + 播放三角 + 左右方向箭头）。"""
from PIL import Image, ImageDraw

SIZE = 256
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 圆角矩形背景（渐变感：上下两条略不同的深色）
BG_TOP = (32, 36, 48, 255)
BG_BOTTOM = (18, 20, 28, 255)
for y in range(SIZE):
    t = y / (SIZE - 1)
    color = tuple(int(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(4))
    d.line([(0, y), (SIZE, y)], fill=color)

# 用圆角遮罩裁出圆角矩形
mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=56, fill=255)
img.putalpha(mask)

ACCENT = (79, 140, 255, 255)
WHITE = (232, 234, 240, 255)

# 中央播放三角
cx, cy = 128, 118
d.polygon([(cx - 26, cy - 42), (cx - 26, cy + 42), (cx + 44, cy)], fill=WHITE)

# 下方的左右方向箭头（象征 seek）
y_arrow = 196
d.line([(52, y_arrow), (104, y_arrow)], fill=ACCENT, width=12)
d.polygon([(40, y_arrow), (62, y_arrow - 20), (62, y_arrow + 20)], fill=ACCENT)

d.line([(152, y_arrow), (204, y_arrow)], fill=ACCENT, width=12)
d.polygon([(216, y_arrow), (194, y_arrow - 20), (194, y_arrow + 20)], fill=ACCENT)

img.save("logo.png")
print("logo.png written:", img.size)
