#!/usr/bin/env python3
"""Reproduce approved A Ribbon white assets; legacy renderer and Android inputs stay frozen."""
import argparse
import re
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
MASTER = ROOT / 'design/octopus-a-white'
ANDROID = 'android/mobile/icon18/res/'
NS = 'http://schemas.android.com/apk/res/android'
ET.register_namespace('android', NS)
A = '{' + NS + '}'


def vector(file):
    svg = ET.parse(MASTER / file).getroot()
    width, height = svg.get('viewBox').split()[2:]
    out = ET.Element('vector', {A+'width':width+'dp', A+'height':height+'dp',
                              A+'viewportWidth':width, A+'viewportHeight':height})
    def visit(node, parent):
        tag = node.tag.split('}')[-1]
        if tag == 'title': return
        if tag == 'g':
            for op, args in re.findall(r'(translate|scale)\(([^)]+)\)', node.get('transform','')):
                nums = args.replace(',', ' ').split()
                x, y = nums[0], nums[1] if len(nums)>1 else ('0' if op=='translate' else nums[0])
                prefix = 'translate' if op=='translate' else 'scale'
                parent = ET.SubElement(parent,'group',{A+prefix+'X':x,A+prefix+'Y':y})
            for child in node: visit(child,parent)
        elif tag in ('path','circle'):
            data = node.get('d')
            if tag == 'circle':
                x,y,r = (float(node.get(k)) for k in ('cx','cy','r'))
                data = f'M{x-r} {y} a{r} {r} 0 1 0 {2*r} 0 a{r} {r} 0 1 0 {-2*r} 0 Z'
            ET.SubElement(parent,'path',{A+'pathData':data,A+'fillColor':node.get('fill'),
                                        A+'fillType':'evenOdd' if node.get('fill-rule')=='evenodd' else 'nonZero'})
        else: raise ValueError('Unsupported SVG node '+tag)
    for node in svg: visit(node,out)
    return ET.tostring(out,encoding='utf-8')+b'\n'


def assets(tmp):
    result = {}
    # Optional designer/dev check: keep explicit pixel contracts outside release CI.
    for name,size in [('A-Ribbon/Icon-180.png',180),('A-Ribbon/Icon-192.png',192),
                      ('A-Ribbon/Icon-512.png',512),('A-Ribbon/Maskable-192.png',192),
                      ('A-Ribbon/Maskable-512.png',512)]:
        with Image.open(MASTER/name) as source:
            image=source.convert('RGBA')
            assert image.size==(size,size) and image.getchannel('A').getextrema()==(255,255),name
            assert image.getpixel((0,0))==(255,255,255,255),name
    for size in (24,36,48,72,96):
        with Image.open(MASTER/f'Common/Notification-{size}.png') as source:
            image=source.convert('RGBA')
            assert image.size==(size,size) and image.getchannel('A').getextrema()==(0,255)
            assert all((r,g,b)==(255,255,255) for r,g,b,a in image.getdata() if a)
    for src,dest in [('A-Ribbon/Icon-180.png','app-180.png'),('A-Ribbon/Icon-192.png','app-192.png'),
                     ('A-Ribbon/Icon-512.png','app-512.png'),('A-Ribbon/Maskable-192.png','desk-maskable-192.png'),
                     ('A-Ribbon/Maskable-512.png','desk-maskable-512.png'),('Common/Favicon-16.png','desk-favicon-16.png'),
                     ('Common/Favicon-32.png','desk-favicon-32.png'),('Common/Notification-96.png','desk-badge-96.png')]:
        result['public/'+dest] = (MASTER/src).read_bytes()
    def resized(src,size):
        with Image.open(MASTER/src) as im:
            data=BytesIO(); im.convert('RGBA').resize((size,size),Image.Resampling.LANCZOS).save(data,'PNG',optimize=True)
            return data.getvalue()
    result['public/brand.png']=resized('A-Ribbon/Icon-1024.png',96)
    for density,size in [('mdpi',48),('hdpi',72),('xhdpi',96),('xxhdpi',144),('xxxhdpi',192)]:
        result[ANDROID+f'mipmap-{density}/app_icon.png']=resized('A-Ribbon/Icon-1024.png',size)
    result[ANDROID+'drawable/desk_mark.xml']=vector('A-Ribbon/Foreground.svg')
    result[ANDROID+'drawable/desk_monochrome.xml']=vector('Common/Monochrome.svg')
    # API23 ignores fillType=evenOdd: use the approved alpha mask PNG at each density.
    # API24+ prefers the density-independent vector with the original evenOdd geometry.
    result[ANDROID+'drawable-anydpi-v24/desk_notification.xml']=vector('Common/Notification.svg')
    for density,size in [('mdpi',24),('hdpi',36),('xhdpi',48),('xxhdpi',72),('xxxhdpi',96)]:
        result[ANDROID+f'drawable-{density}/desk_notification.png']=(MASTER/f'Common/Notification-{size}.png').read_bytes()
    result[ANDROID+'values/desk_icon_colors.xml']=b'<resources><color name="desk_icon_background">#FFFFFF</color></resources>\n'
    for version in (26,33):
        mono='    <monochrome android:drawable="@drawable/desk_monochrome"/>\n' if version==33 else ''
        result[ANDROID+f'mipmap-anydpi-v{version}/app_icon.xml']=(f'<adaptive-icon xmlns:android="{NS}">\n'
            '    <background android:drawable="@color/desk_icon_background"/>\n'
            '    <foreground android:drawable="@drawable/desk_mark"/>\n'+mono+'</adaptive-icon>\n').encode()
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--check',action='store_true');args=parser.parse_args()
    stale=[]
    for name,data in assets(None).items():
        target=ROOT/name
        if args.check:
            if not target.is_file() or target.read_bytes()!=data: stale.append(name)
        else:
            target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data)
    if stale: raise SystemExit('Stale assets: '+', '.join(stale))
    print('Verified approved A Ribbon white resources.' if args.check else 'Rendered approved A Ribbon white resources.')

if __name__=='__main__': main()
