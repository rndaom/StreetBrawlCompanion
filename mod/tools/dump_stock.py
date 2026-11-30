"""Write every interface layout, style sheet and script of the installed game as readable text into a folder, with
a list of all file names (names.txt). For studying the game's own panels and styles. The output is game content:
keep it out of the repo.
  python3 -I mod/tools/dump_stock.py <out folder>"""
import sys,os,struct
sys.dont_write_bytecode=True; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); import build,kv3
out=sys.argv[1]; pak=os.path.join(build.find_game(None),'game','citadel','pak01_dir.vpk')
d=open(pak,'rb').read(); ts=struct.unpack_from('<I',d,8)[0]; tree=d[28:28+ts]; names=[]; p=0
def cs():
    global p
    e=tree.index(b'\0',p); s=tree[p:e].decode('latin1'); p=e+1; return s
while True:
    ext=cs()
    if not ext: break
    while True:
        path=cs()
        if not path: break
        while True:
            fn=cs()
            if not fn: break
            pl=struct.unpack_from('<H',tree,p+4)[0]; p+=18+pl; names.append(f'{path}/{fn}.{ext}')
open(out+'/names.txt','w').write('\n'.join(sorted(names)))
def xml(n,ind=0):
    t=n.get('eType'); pad='  '*ind; kids=n.get('vecChildren') or ([n['child']] if n.get('child') else [])
    if t=='PANEL':
        attrs=[k for k in kids if k.get('eType')=='PANEL_ATTRIBUTE']; rest=[k for k in kids if k.get('eType')!='PANEL_ATTRIBUTE']
        a=' '.join('%s="%s"'%(k['name'],(k.get('child') or {}).get('name','')) for k in attrs)
        return pad+'<%s %s>\n'%(n['name'],a)+''.join(xml(k,ind+1) for k in rest)
    if t in('REFERENCE_COMPILED','REFERENCE','SCRIPT_BODY'): return pad+'%s %s\n'%(t,str(n.get('name'))[:300])
    return pad+'[%s %s]\n'%(t,n.get('name',''))+''.join(xml(k,ind+1) for k in kids)
ok=bad=0
for n in names:
    if not n.startswith('panorama/'): continue
    try:
        if n.endswith('.vxml_c'):
            parts=dict(build.split(build.vpk_read(pak,n))); txt=xml(kv3.decode(parts['LaCo'])['m_AST']['m_pRoot'])
        elif n.endswith(('.vcss_c','.vjs_c','.vts_c')):
            dd=dict(build.split(build.vpk_read(pak,n)))['DATA']
            if n.endswith('.vcss_c'):
                c=struct.unpack_from('<H',dd,4)[0]; q=6
                for _ in range(c): q=dd.index(b'\0',q)+9
                dd=dd[q:]
            txt=dd.decode('utf8','replace')
            if n.endswith('.vcss_c'): txt=txt.replace('}','}\n')
        else: continue
        f=out+'/'+n; os.makedirs(os.path.dirname(f),exist_ok=True); open(f+'.txt','w').write(txt); ok+=1
    except Exception as e: bad+=1; print('ERR',n,str(e)[:80])
print(ok,bad)
