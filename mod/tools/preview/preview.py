"""Rough browser preview of the mod's panels over a game screenshot: translates the Panorama style sheet to web CSS.
usage: preview.py <repo> <dom.html fragment> <screenshot.png, or - for plain stand-ins from stock.html> <out.html> [width]"""
import os, re, sys
repo, dom, shot, out = sys.argv[1:5]
width = int(sys.argv[5]) if len(sys.argv) > 5 else 1920
stock = open(os.path.join(os.path.dirname(dom), 'stock.html')).read() if shot == '-' else ''
backdrop = '#332b3a' if shot == '-' else f'url("file://{shot}") no-repeat'
aspect = 'AspectRatio16x10' if width == 1728 else 'AspectRatio21x9' if width > 1920 else 'AspectRatio16x9'
css = re.sub(r'/\*.*?\*/', '', open(repo + '/mod/src/sbc.css').read(), flags=re.S)
def grad(m):
    kind, body = m.group(1), m.group(2)
    stops = re.findall(r'(from|to|color-stop)\(\s*([^)]*?)\s*\)', body)
    cols = []
    for k, v in stops:
        if k == 'from': cols.append(v + ' 0%')
        elif k == 'to': cols.append(v + ' 100%')
        else: p, c = [x.strip() for x in v.split(',')]; cols.append(f'{c} {float(p)*100}%')
    cols.sort(key=lambda c: float(c.split()[-1][:-1]))
    if kind == 'radial': return 'radial-gradient(circle, ' + ', '.join(cols) + ')'
    pts = re.findall(r'(\d+)%\s+(\d+)%', body)[:2]
    return f'linear-gradient(to {"right" if pts[0][0] != pts[1][0] else "bottom"}, ' + ', '.join(cols) + ')'
def decl(k, v):
    v = re.sub(r'gradient\(\s*(linear|radial),(.*)\)\s*$', grad, v)
    if k == 'flow-children': return f'--flow:{v}'
    if k == 'horizontal-align': return f'--ha:{v}'
    if k == 'vertical-align': return f'--va:{v}'
    if k == 'ignore-parent-flow': return '--ipf:1'
    if k == 'background-color' and 'gradient' in v: return f'background:{v}'
    if k == 'width' and 'fill-parent-flow' in v: return 'flex:1;min-width:0'
    if k == 'text-shadow': a = v.split(); return f'text-shadow:{a[0]} {a[1]} {a[2]} {a[4]}'
    if k == 'box-shadow': a = v.split(); return f'outline:0px solid transparent;filter:drop-shadow({a[1]} {a[2]} {a[3]} {a[0]})'
    if k == 'visibility' and v == 'collapse': return 'display:none'
    if k == 'visibility' and v == 'visible': return 'display:revert-layer;--show:1'
    if k == 'pre-transform-scale2d': return f'transform:scale({v})'
    if k == 'transform': m = re.search(r"[-0-9.]+deg", v); return f'rotate:{m.group(0)}' if m else ''
    if k == 'font-family': return 'font-family:' + {'oracle': 'GOracle,"Impact","Arial Narrow",sans-serif', 'block': 'GPulp,"Arial Black","Helvetica",sans-serif', 'sans': 'GSans,"Helvetica",sans-serif'}[v]
    if k == 'font-weight' and v == 'semi-bold': return 'font-weight:600'
    if k == 'ui-scale': return f'zoom:{v}'
    if k == 'text-overflow' and v == 'shrink': return 'overflow:hidden'
    if k.startswith(('animation', 'transition')): return ''
    return f'{k}:{v}'
def rule(m):
    sel, body = m.group(1), m.group(2)
    if sel.strip().startswith('@'): return ''
    sel = re.sub(r'\bImage\b', 'img', re.sub(r'\bLabel\b', 'span', sel))
    return sel + '{' + ';'.join(filter(None, (decl(*[x.strip() for x in d.split(':', 1)]) for d in body.split(';') if ':' in d))) + '}\n'
web = re.sub(r'@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}', '', css)
web = re.sub(r'([^{}]+)\{([^{}]*)\}', rule, web)
# The game's own fonts, read from the game folder when SBC_FONTS points at <Deadlock>/game/citadel/panorama/fonts.
fonts = os.environ.get('SBC_FONTS', '')
face = lambda name, file, weight='400', style='normal': f'@font-face{{font-family:{name};src:url("file://{fonts}/{file}");font-weight:{weight};font-style:{style}}}\n' if fonts else ''
faces = (face('GOracle', 'valveoracle-medium.ttf') + face('GOracle', 'valveoracle-semibold.ttf', '700') + face('GPulp', 'valvepulp-bold.ttf', '100 900')
         + face('GSans', 'radiance-regular.otf') + face('GSans', 'radiance-semibold.otf', '600') + face('GSans', 'radiance-bold.otf', '700')
         + face('GSans', 'radiance-regularitalic.otf', '400', 'italic') + face('GSans', 'radiance-semibolditalic.otf', '600', 'italic'))
html = f'''<!doctype html><meta charset=utf8><style>
{faces}@property --flow{{syntax:"*";inherits:false}} @property --ha{{syntax:"*";inherits:false}} @property --va{{syntax:"*";inherits:false}} @property --ipf{{syntax:"*";inherits:false}}
html,body{{margin:0;width:{width}px;height:1080px;overflow:hidden;background:{backdrop};color:#fff}}
*{{box-sizing:border-box}} span{{display:block;line-height:1.15}} img{{display:block;background:radial-gradient(circle,#ffffffaa 0 30%,#0000 32%)}}
.Card{{position:absolute;width:400px;height:400px}}
#Stock div{{position:absolute;display:flex;align-items:center;justify-content:center;font:18px GSans,sans-serif;white-space:nowrap}}
{web}</style><body class={aspect}><div id=Stock>{stock}</div><div id=ItemDraft class="ROOTCLASSES" style="position:absolute;inset:0">{open(dom).read()}</div>
<script>
for (const e of document.querySelectorAll('#ItemDraft *')) {{
  if (e.classList.contains('Card')) continue;
  const cs = getComputedStyle(e), ps = getComputedStyle(e.parentElement);
  const flow = cs.getPropertyValue('--flow').trim(), pflow = ps.getPropertyValue('--flow').trim();
  const ha = cs.getPropertyValue('--ha').trim(), va = cs.getPropertyValue('--va').trim();
  if (flow && flow !== 'none') {{ e.style.display = cs.display === 'none' ? 'none' : 'flex'; e.style.flexDirection = flow.startsWith('down') ? 'column' : 'row'; if (flow.endsWith('wrap')) e.style.flexWrap = 'wrap'; }}
  if (pflow && pflow !== 'none' && !cs.getPropertyValue('--ipf')) {{
    const cross = pflow.startsWith('down') ? ha : va;
    e.style.alignSelf = cross === 'center' ? 'center' : cross === 'right' || cross === 'bottom' ? 'flex-end' : 'flex-start';
    e.style.flexShrink = 0; e.style.position = 'relative';
  }} else {{
    e.style.position = 'absolute'; let t = '';
    if (ha === 'center') {{ e.style.left = '50%'; t += 'translateX(-50%) '; }} else if (ha === 'right') e.style.right = ps.paddingRight; else e.style.left = ps.paddingLeft;
    if (va === 'center') {{ e.style.top = '50%'; t += 'translateY(-50%)'; }} else if (va === 'bottom') e.style.bottom = ps.paddingBottom; else e.style.top = ps.paddingTop;
    if (t) e.style.transform = t;
  }}
}}
</script>'''
open(out, 'w').write(html)
