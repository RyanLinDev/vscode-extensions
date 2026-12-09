"""Render the extension icon: a keycap with a bolt, 512px downsampled to 128px."""

from pathlib import Path

from PIL import Image, ImageDraw

S = 512
OUT = Path(__file__).with_name("icon.png")

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# canvas
d.rounded_rectangle((8, 8, S - 8, S - 8), radius=104, fill="#141414", outline="#2e2e2e", width=8)

# keycap
d.rounded_rectangle((82, 138, 430, 374), radius=56, fill="#232323", outline="#4a4a4a", width=6)
d.line((134, 188, 378, 188), fill="#343434", width=4)

# bolt
bolt = [
    (296, 164),
    (204, 286),
    (254, 286),
    (220, 356),
    (314, 236),
    (262, 236),
]
d.polygon(bolt, fill="#4dabf7")

img.resize((128, 128), Image.LANCZOS).save(OUT)
print(f"wrote {OUT}")
