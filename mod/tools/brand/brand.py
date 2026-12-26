"""README banner and GitHub share card, drawn with Deadlock's own fonts from the local game install.
No Valve files are stored in the repo: the fonts are read from <Deadlock>/game/citadel/panorama/fonts at render time.
usage (from the repo root): python3 -I mod/tools/brand/brand.py
writes docs/media/readme-header.png (2400x750) and docs/media/social-preview.png (1280x640).
Set SBC_FONTS=<fonts folder> if the game is not in a usual Steam folder, and CHROMIUM=<binary> if chromium is not on PATH."""
import math, os, subprocess, sys, tempfile

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
GAME_GUESSES = [
    '/mnt/fast/SteamLibrary/steamapps/common/Deadlock',
    os.path.expanduser('~/.local/share/Steam/steamapps/common/Deadlock'),
    os.path.expanduser('~/.steam/steam/steamapps/common/Deadlock'),
    'C:/Program Files (x86)/Steam/steamapps/common/Deadlock',
]
FONTS = os.environ.get('SBC_FONTS') or next(
    (f for f in (os.path.join(g, 'game/citadel/panorama/fonts') for g in GAME_GUESSES) if os.path.isfile(os.path.join(f, 'valveoracle-semibold.ttf'))), '')
if not FONTS:
    sys.exit('Deadlock fonts not found: set SBC_FONTS=<Deadlock>/game/citadel/panorama/fonts')

# Card ring colours sampled from the draft screen; the tag and its ring from mod/src/sbc.css.
BG, EDGE, CREAM, LINE = '#0E100C', '#1C1E19', '#F2E6CE', '#D8CBB6'
CAT = {'weapon': '#D08A1C', 'vitality': '#6FA51C', 'spirit': '#A372CB'}
TAG, RING = '#365B92', '#85B5FF'

HEAD = f'''<!doctype html><meta charset=utf8><style>
@font-face{{font-family:Oracle;src:url("file://{FONTS}/valveoracle-semibold.ttf")}}
@font-face{{font-family:Radiance;font-weight:700;src:url("file://{FONTS}/radiance-bold.otf")}}
html,body{{margin:0;background:transparent}}
.art{{position:relative;overflow:hidden;background:{BG};color:{CREAM}}}
.art svg{{position:absolute;inset:0}}
.t{{position:absolute;left:0;right:0;text-align:center;font-family:Oracle;line-height:.98;white-space:nowrap}}
.tag{{position:absolute;transform:translate(-50%,-50%);background:{TAG};border-radius:4px;font-family:Radiance;font-weight:700;
  letter-spacing:.02em;white-space:nowrap}}
</style>'''


def star(cx, cy, r, c, width):
    """The faint seven-point seal inside a card face."""
    a = [math.radians(-90 + k * 3 * 360 / 7) for k in range(7)]
    pts = ' '.join(f'{cx + r * math.cos(t):.1f},{cy + r * math.sin(t):.1f}' for t in a)
    return f'<polygon points="{pts}" fill="none" stroke="{c}" stroke-opacity=".3" stroke-width="{width:.1f}" stroke-linejoin="round"/>'


def card(cx, cy, r, cat, dim=False):
    """A draft card as the game draws it: thick category ring, dark tinted face, seal, pale slot ring."""
    c, w, thin = CAT[cat], r * 0.09, max(1, r * 0.018)
    return (f'<g opacity="{0.42 if dim else 1}">'
            f'<circle cx="{cx}" cy="{cy}" r="{r + w * 1.9:.1f}" fill="none" stroke="{LINE}" stroke-opacity=".2" stroke-width="{w * .55:.1f}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{c}" fill-opacity=".13"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r * .86:.1f}" fill="{BG}" fill-opacity=".55"/>'
            + star(cx, cy, r * .74, c, thin)
            + f'<circle cx="{cx}" cy="{cy}" r="{r * .74:.1f}" fill="none" stroke="{c}" stroke-opacity=".3" stroke-width="{thin:.1f}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r * .36:.1f}" fill="none" stroke="{c}" stroke-opacity=".22" stroke-width="{thin:.1f}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{c}" stroke-width="{w:.1f}"/></g>')


def board(xs, y, r, tag_px):
    """Vitality, weapon (best) and spirit cards in a row on the draft board's doubled rule, the best one with the mod's tag."""
    x0, x1 = xs[0] - r * 2.2, xs[-1] + r * 2.2
    svg = (f'<line x1="{x0}" y1="{y}" x2="{x1}" y2="{y}" stroke="{LINE}" stroke-opacity=".12" stroke-width="3"/>'
           f'<line x1="{x0}" y1="{y + 9}" x2="{x1}" y2="{y + 9}" stroke="{LINE}" stroke-opacity=".07" stroke-width="1"/>'
           + ''.join(f'<circle cx="{x}" cy="{y}" r="{r * 1.55:.1f}" fill="none" stroke="{LINE}" stroke-opacity=".08" stroke-width="1.5"/>' for x in xs)
           + card(xs[0], y, r, 'vitality', True) + card(xs[2], y, r, 'spirit', True) + card(xs[1], y, r, 'weapon'))
    svg += f'<circle cx="{xs[1]}" cy="{y}" r="{r * 1.1:.1f}" fill="none" stroke="{RING}" stroke-width="{r * .075:.1f}"/>'
    s = tag_px
    html = (f'<div class="tag" style="left:{xs[1]}px;top:{y - r * 1.1:.0f}px;font-size:{s}px;'
            f'padding:{s * .16:.0f}px {s * .6:.0f}px {s * .2:.0f}px">RECOMMENDED</div>')
    return svg, html


def render(name, w, h, scale, svg, html, frame):
    style = f'width:{w}px;height:{h}px' + (f';border-radius:18px;box-shadow:inset 0 0 0 1px {EDGE}' if frame else '')
    doc = HEAD + f'<div class="art" style="{style}"><svg width="{w}" height="{h}" viewBox="0 0 {w} {h}">{svg}</svg>{html}</div>'
    with tempfile.TemporaryDirectory() as tmp:
        page = os.path.join(tmp, name + '.html')
        open(page, 'w').write(doc)
        out = os.path.join(REPO, 'docs', 'media', name + '.png')
        subprocess.run(['nice', os.environ.get('CHROMIUM', 'chromium'), '--headless', '--no-sandbox', '--hide-scrollbars',
                        f'--force-device-scale-factor={scale}', f'--window-size={w},{h}', '--virtual-time-budget=3000',
                        '--default-background-color=00000000', f'--screenshot={out}', 'file://' + page],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print('wrote', os.path.relpath(out, REPO))


svg, html = board([440, 600, 760], 132, 56, 17)
render('readme-header', 1200, 375, 2, svg, html + '<div class="t" style="top:248px;font-size:64px">Street Brawl Companion</div>', True)
svg, html = board([430, 640, 850], 200, 88, 25)
render('social-preview', 1280, 640, 1, svg, html + '<div class="t" style="top:360px;font-size:112px">Street Brawl<br>Companion</div>', False)
