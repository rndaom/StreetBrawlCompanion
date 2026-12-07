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

# Card ring colours sampled from the draft screen; edge colours and the stamp from mod/src/sbc.css.
BG, EDGE, CREAM, LINE = '#0E100C', '#1C1E19', '#F2E6CE', '#D8CBB6'
CAT = {'weapon': '#D08A1C', 'vitality': '#6FA51C', 'spirit': '#A372CB'}
POS, NEG = '#8CF0B8', '#FF9C8A'

HEAD = f'''<!doctype html><meta charset=utf8><style>
@font-face{{font-family:Oracle;src:url("file://{FONTS}/valveoracle-semibold.ttf")}}
@font-face{{font-family:Pulp;src:url("file://{FONTS}/valvepulp-bold.ttf")}}
html,body{{margin:0;background:transparent}}
.art{{position:relative;overflow:hidden;background:{BG};color:{CREAM}}}
.art svg{{position:absolute;inset:0}}
.t{{position:absolute;left:0;right:0;text-align:center;font-family:Oracle;line-height:.98;white-space:nowrap}}
.stamp{{position:absolute;transform:translate(-50%,-50%) rotate(-2deg);background:linear-gradient(#FFF4E2,#EAD9B8);border:2px solid {BG};
  border-radius:2px;font-family:Oracle;color:{BG};white-space:nowrap;display:flex;align-items:baseline;box-shadow:0 4px 12px #0008}}
.stamp i{{font-style:normal;opacity:.8}}
.edge{{position:absolute;transform:translate(-50%,-50%);background:#0E100CEB;border:1px solid #D4B47566;border-radius:2px;
  font-family:Pulp;letter-spacing:.06em;white-space:nowrap}}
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


def board(xs, y, r, stamp_px, edge_px):
    """Vitality, weapon (best) and spirit cards in a row on the draft board's doubled rule, each with the mod's tag."""
    x0, x1 = xs[0] - r * 2.2, xs[-1] + r * 2.2
    svg = (f'<line x1="{x0}" y1="{y}" x2="{x1}" y2="{y}" stroke="{LINE}" stroke-opacity=".12" stroke-width="3"/>'
           f'<line x1="{x0}" y1="{y + 9}" x2="{x1}" y2="{y + 9}" stroke="{LINE}" stroke-opacity=".07" stroke-width="1"/>'
           + ''.join(f'<circle cx="{x}" cy="{y}" r="{r * 1.55:.1f}" fill="none" stroke="{LINE}" stroke-opacity=".08" stroke-width="1.5"/>' for x in xs)
           + card(xs[0], y, r, 'vitality', True) + card(xs[2], y, r, 'spirit', True) + card(xs[1], y, r, 'weapon'))
    s = stamp_px
    html = (f'<div class="stamp" style="left:{xs[1]}px;top:{y - r - 4}px;font-size:{s}px;padding:{s * .2:.0f}px {s * .8:.0f}px {s * .12:.0f}px;gap:{s * .38:.0f}px">'
            f'BEST PICK<i style="font-size:{s * .92:.1f}px">+3.1</i></div>')
    for x, val in ((xs[0], '+0.4'), (xs[2], '-1.2')):
        html += (f'<div class="edge" style="left:{x}px;top:{y - r - 2}px;font-size:{edge_px}px;color:{POS if val[0] == "+" else NEG};'
                 f'padding:{edge_px * .22:.0f}px {edge_px * .6:.0f}px {edge_px * .12:.0f}px">{val}</div>')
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


svg, html = board([440, 600, 760], 132, 56, 20, 13)
render('readme-header', 1200, 375, 2, svg, html + '<div class="t" style="top:248px;font-size:64px">Street Brawl Companion</div>', True)
svg, html = board([430, 640, 850], 200, 88, 27, 18)
render('social-preview', 1280, 640, 1, svg, html + '<div class="t" style="top:360px;font-size:112px">Street Brawl<br>Companion</div>', False)
