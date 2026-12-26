"""Browser preview of the mod's marks: translates the Panorama style sheets to web CSS and lays the panels out like the game.
usage: preview.py <repo> <work folder> <backdrop: - | draft screenshot.png | folder with rebuilt game pages> <width>"""
import glob, json, os, re, sys
repo, work, backdrop, width = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
read = lambda path: open(path, encoding='utf8').read()
marks = json.loads(read(work + '/marks.json'))
page = os.path.join(backdrop, marks['page'].split('?')[0]) if os.path.isdir(backdrop) and marks['page'] else ''
art = {}
for f in sorted(glob.glob(os.path.join(backdrop, '..', 'kit', 'img', '**', '*.*'), recursive=True)) if page else []:
    art.setdefault(os.path.basename(f).rsplit('.', 1)[0], 'file://' + os.path.realpath(f))
def picture(source):
    name = re.sub(r'(_(psd|png|svg|jpg))?\.\w+$', '', source.rsplit('/', 1)[-1])
    return f'url("{art[name]}")' if name in art else 'radial-gradient(circle closest-side,#fff 0 88%,#0000 90%)'
def gradient(m):
    stops = []
    for kind, value in re.findall(r'(from|to|color-stop)\(\s*([^)]*?)\s*\)', m.group(1)):
        at, colour = [x.strip() for x in value.split(',')] if kind == 'color-stop' else ('0' if kind == 'from' else '1', value)
        stops.append((float(at), colour))
    return 'radial-gradient(circle closest-side, ' + ', '.join(f'{c} {a * 100:g}%' for a, c in sorted(stops)) + ')'
def declaration(k, v, frame):
    if k in ('flow-children', 'horizontal-align', 'vertical-align', 'ignore-parent-flow'): return f'--{k}:{v}'
    if k == 'background-color' and 'gradient' in v: return 'background:' + re.sub(r'gradient\(\s*radial,(.*)\)\s*$', gradient, v)
    if k == 'background-image': return 'background-image:' + picture(re.search(r'"(.*)"', v).group(1))
    if k == 'wash-color': return f'background-color:{v};--washed:1'
    if k == 'text-shadow': a = v.split(); return f'text-shadow:{a[0]} {a[1]} {a[2]} {a[4]},{a[0]} {a[1]} {a[2]} {a[4]}'
    if k == 'visibility': return 'display:none' if v == 'collapse' else 'display:block'
    if k == 'pre-transform-scale2d': return f'scale:{v}'
    if k in ('brightness', 'saturation'):
        value = 'saturate' if k == 'saturation' else k
        return f'filter:{value}({v})' if frame else f'--{k}:{v};filter:brightness(var(--brightness,1)) saturate(var(--saturation,1))!important'
    if k == 'font-family': return 'font-family:Radiance,sans-serif'
    if k == 'font-weight' and v == 'semi-bold': return 'font-weight:600'
    if k == 'ui-scale': return f'zoom:{v}'
    if k == 'text-overflow': return '--shrink:1'
    if k.startswith('transition'): return ''
    return f'{k}:{v}'
def body(text, frame=False):
    return '{' + ';'.join(filter(None, (declaration(*[x.strip() for x in d.split(':', 1)], frame) for d in text.split(';') if ':' in d))) + '}\n'
css = ''
for sheet in ('sbc', 'sbc_abilities'):
    text = re.sub(r'/\*.*?\*/', '', read(f'{repo}/mod/src/{sheet}.css'), flags=re.S)
    for name, frames in re.findall(r"@keyframes\s+'?(\w+)'?\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}", text):
        css += f'@keyframes {name}{{' + re.sub(r'\{([^{}]*)\}', lambda m: body(m.group(1), True), frames) + '}\n'
    text = re.sub(r'@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}', '', text)
    css += re.sub(r'([^{}]+)\{([^{}]*)\}', lambda m: re.sub(r'\bLabel\b', '.Label', m.group(1)) + body(m.group(2)), text)

head = ''.join(f'@property --{p}{{syntax:"*";inherits:false}}' for p in
               ('flow-children', 'horizontal-align', 'vertical-align', 'ignore-parent-flow', 'washed', 'brightness', 'saturation', 'shrink'))
head += '''
.rec,.alt,#rr,#imb,.tag{display:none!important}
.advised .card>.body,.card>.body{filter:none!important}
.under,.over{position:absolute;inset:0}
.Panel,.Label,.Image{position:absolute;box-sizing:border-box;margin:0;font-family:Radiance,sans-serif}
.Label{line-height:1.2;white-space:nowrap}
.abil>.pulse{display:none!important}.pip .fill.next{opacity:0!important}.pip.SbcTierNext .fill.next{opacity:1!important}
#button_container>*{position:absolute;inset:0;background-size:100% 100%}
'''
if page:
    html = read(page).replace('<head>', f'<head><base href="file://{os.path.realpath(backdrop)}/">', 1)
else:
    picture_css = f'url("file://{os.path.realpath(backdrop)}") no-repeat' if os.path.isfile(backdrop) else '#332b3a'
    head += '''html,body{margin:0;width:%dpx;height:1080px;overflow:hidden;background:%s;color:#fff}
.stock,.card,.abil,.pip{position:absolute;box-sizing:border-box}.card{width:400px;height:400px}.abil{width:97.2px;height:97.2px}.abil>*,.fill{position:absolute;inset:0}
.pip{width:83px;height:19.4px;border-radius:50px;background:#23231E;overflow:hidden}.fill{opacity:0;border-radius:inherit}
.stock{display:flex;align-items:center;justify-content:center;font:700 18px sans-serif;white-space:nowrap}''' % (width, picture_css)
    if os.path.isfile(backdrop): head += '.stock{visibility:hidden}'
    html = f'<!doctype html><meta charset=utf8><head></head><body><div id=screen>{read(work + "/stock.html")}</div></body>'
for src in set(re.findall(r'data-src=\\?"([^"\\]+)', json.dumps(marks))): head += f'[data-src="{src}"]{{background:{picture(src)} center/contain no-repeat}}\n'
script = r'''
const M = MARKS, css = (e, n) => getComputedStyle(e).getPropertyValue(n).trim(), num = v => parseFloat(v) || 0;
const put = (parent, cls, html, first) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; parent[first ? 'prepend' : 'append'](d); return d; };
const washed = e => {
  const image = css(e, 'background-image');
  if (css(e, '--washed') && image !== 'none') Object.assign(e.style, { mask: image + ' center/100% 100% no-repeat', backgroundBlendMode: 'multiply' });
};
// Panorama's layout: children stack in the corner of their parent unless it has a flow, and are placed by alignment.
function lay(e) {
  const kids = [...e.children].filter(k => css(k, 'display') !== 'none');
  kids.forEach(lay);
  const flow = css(e, '--flow-children') === 'right', inFlow = k => flow && !css(k, '--ignore-parent-flow');
  const pad = s => num(css(e, 'padding-' + s)) + num(css(e, 'border-' + s + '-width')), margin = (k, s) => num(css(k, 'margin-' + s));
  let x = 0, w = 0, h = 0;
  for (const k of kids) {
    const limit = num(css(k, 'max-width'));
    if (css(k, '--shrink') && limit) {
      const text = document.createRange(), room = limit - num(css(k, 'padding-left')) - num(css(k, 'padding-right'));
      text.selectNodeContents(k);
      k.style.height = k.offsetHeight + 'px';
      while (text.getBoundingClientRect().width / k.currentCSSZoom > room && num(css(k, 'font-size')) > 6) k.style.fontSize = num(css(k, 'font-size')) - 0.25 + 'px';
      k.style.lineHeight = num(k.style.height) + 'px';
    }
    k.w = k.offsetWidth; k.h = k.offsetHeight;
    k.x = inFlow(k) ? (x += margin(k, 'left')) : 0;
    if (inFlow(k)) x += k.w + margin(k, 'right');
    w = Math.max(w, x, inFlow(k) ? 0 : k.w); h = Math.max(h, k.h);
  }
  if (kids.length && css(e, 'position') === 'absolute' && e.classList.contains('Panel')) {
    if (!e.offsetWidth || e.offsetWidth <= pad('Left') + pad('Right') + 1 || flow) e.style.width = w + pad('left') + pad('right') + 'px';
    if (e.offsetHeight <= pad('top') + pad('bottom') + 1) e.style.height = h + pad('top') + pad('bottom') + 'px';
  }
}
function place(e) {
  const W = e.clientWidth, H = e.clientHeight, s = getComputedStyle(e);
  const inner = [num(s.paddingLeft), num(s.paddingTop), W - num(s.paddingLeft) - num(s.paddingRight), H - num(s.paddingTop) - num(s.paddingBottom)];
  for (const k of e.children) {
    if (css(k, 'display') === 'none') continue;
    const c = getComputedStyle(k), m = side => num(c['margin' + side]), ha = css(k, '--horizontal-align'), va = css(k, '--vertical-align');
    const flow = css(e, '--flow-children') === 'right' && !css(k, '--ignore-parent-flow'), w = k.offsetWidth, h = k.offsetHeight, z = num(c.zoom) || 1;
    const left = flow ? k.x : ha === 'center' ? (inner[2] - w * z + m('Left') - m('Right')) / 2 : ha === 'right' ? inner[2] - w * z - m('Right') : m('Left');
    const top = va === 'center' ? (inner[3] - h * z + m('Top') - m('Bottom')) / 2 : va === 'bottom' ? inner[3] - h * z - m('Bottom') : m('Top');
    Object.assign(k.style, { margin: 0, left: (inner[0] + left) / z + 'px', top: (inner[1] + top) / z + 'px', width: w + 'px', height: h + 'px' });
    place(k);
  }
}
function draw() {
  const screenEl = document.querySelector('#screen,#stage'), made = [];
  M.root.split(' ').filter(Boolean).forEach(c => screenEl.classList.add(c));
  document.querySelectorAll('.card').forEach((c, i) => {
    const mark = M.cards[i];
    if (!mark) return;
    c.className += ' ' + mark.cls;
    c.style.overflow = 'hidden';
    made.push(put(c, 'under', mark.under, true), put(c, 'over', mark.over));
  });
  if (M.reroll) {
    const holder = put(document.querySelector('#reroll-button'), 'over', M.reroll), b = holder.getBoundingClientRect();
    Object.assign(holder.style, { inset: 'auto', left: 0, top: 0, zoom: 1.4, width: b.width / 1.4 + 'px', height: b.height / 1.4 + 'px' });
    made.push(holder);
  }
  const pips = [...document.querySelectorAll('.pip')];
  pips.forEach(p => { const d = document.createElement('div'); d.id = 'AbilityUpgradePips'; p.replaceWith(d); d.append(p); });
  document.querySelectorAll('div.abil').forEach((a, i) => {
    const icon = M.icons[i], b = a.getBoundingClientRect();
    const face = document.createElement('div');
    face.id = 'button_container'; face.style.cssText = 'position:absolute;inset:0';
    a.querySelector('.disc').classList.add('ability_bg'); a.querySelector('.ring').classList.add('ability_ring');
    face.append(a.querySelector('.disc'), a.querySelector('.ring')); a.prepend(face);
    a.className += ' ' + icon.cls;
    // The label hangs from the icon's container, whose bottom is the same for all four.
    const slot = put(document.querySelector('.open') || TAB ? put(screenEl, 'wants_scoreboard', '') : screenEl, icon.cls, icon.marks);
    slot.id = 'slot_signature_' + (i + 1);
    Object.assign(slot.style, { position: 'absolute', zoom: 0.81, left: (b.left + b.width / 2) / 0.81 - 100 + 'px', top: 1051 / 0.81 - 200 + 'px', width: '200px', height: '200px' });
    made.push(slot);
    if (pips.length) icon.pips.forEach((cls, t) => {
      const pip = pips[i * 3 + t], flash = pip.querySelector('.fill.next');
      pip.className += ' ' + cls; flash.classList.add('upgradeReadyFlash');
      for (const e of [pip, flash]) if (/Tier/.test(cls)) e.style.borderWidth = num(css(e, 'border-width')) * 0.486 + 'px';
    });
  });
  made.forEach(e => { lay(e); place(e); e.querySelectorAll('*').forEach(washed); });
  document.querySelectorAll('.ability_ring').forEach(washed);
  document.getAnimations().forEach(a => {
    if (!/^Sbc/.test(a.animationName || '')) return;
    a.pause();
    a.currentTime = a.effect.getTiming().iterations === Infinity ? a.effect.getTiming().duration / 2 : a.effect.getTiming().duration;
  });
}
setTimeout(() => Promise.all([400, 600, 700].map(w => document.fonts.load(w + ' 19px Radiance')).concat(document.fonts.load('italic 700 15px Radiance'))).then(draw), 1500);
'''.replace('MARKS', json.dumps(marks).replace('</', '<\\/'), 1).replace('TAB', 'true' if 'state=tab' in marks['page'] else 'false', 1)
# Function form: the script holds backslashes and dollars.
html = html.replace('</head>', '<style>' + head + css + '</style></head>', 1)
html = html.replace('</body>', '<script>' + script + '</script></body>', 1)
open(work + '/preview.html', 'w', encoding='utf8').write(html)
