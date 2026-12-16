#!/usr/bin/env python3
"""Render web and Android launcher assets from design/okta-desk.svg using Inkscape and Pillow."""
import argparse
import os
import subprocess
import tempfile
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'design/okta-desk.svg'
ANDROID = 'android/res/'
NS = 'http://schemas.android.com/apk/res/android'


def assets(directory):
    artwork = ET.parse(SOURCE).getroot()
    mark = artwork.find("*[@id='monogram']")
    path = ' '.join(mark.attrib['d'].split())
    ink = mark.attrib['fill']
    background = artwork.find("*[@id='tile']").attrib['fill']
    result = {}

    def render(name, names_and_sizes, *, radius=0, scale=1, badge=False):
        tile = '' if badge else f'<rect width="100" height="100" rx="{radius}" fill="{background}"/>'
        transform = f'translate(50,50) scale({scale}) translate(-50,-50)'
        svg = directory / (name + '.svg')
        svg.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">{tile}'
                       f'<path d="{path}" fill="{"white" if badge else ink}" fill-rule="evenodd" transform="{transform}"/></svg>')
        source_png = directory / (name + '.png')
        subprocess.run(['inkscape', str(svg), '--export-width=1024', '--export-height=1024',
                        '--export-filename=' + str(source_png)], check=True, capture_output=True,
                       env={**os.environ, 'INKSCAPE_PROFILE_DIR': str(directory / 'profile')})
        with Image.open(source_png) as original:
            rgba = original.convert('RGBA')
            for filename, size in names_and_sizes:
                image = rgba.resize((size, size), Image.Resampling.LANCZOS)
                if badge:
                    # Alpha alone defines notification badges, irrespective of the tray's theme.
                    alpha = image.getchannel('A')
                    image = Image.new('RGBA', image.size, 'white')
                    image.putalpha(alpha)
                elif radius == 0:
                    image = image.convert('RGB')
                png = BytesIO()
                image.save(png, 'PNG', optimize=True)
                result[filename] = png.getvalue()

    densities = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
    legacy = [(f'{ANDROID}mipmap-{dpi}/app_icon.png', size) for dpi, size in densities.items()]
    render('launcher', [('public/app-192.png', 192), ('public/app-512.png', 512), ('public/brand.png', 96),
                        ('public/desk-favicon-16.png', 16), ('public/desk-favicon-32.png', 32)] + legacy, radius=19)
    render('apple', [('public/app-180.png', 180)])
    render('maskable', [('public/desk-maskable-192.png', 192), ('public/desk-maskable-512.png', 512)], scale=0.90)
    render('badge', [('public/desk-badge-96.png', 96)], scale=1.16, badge=True)

    def xml(filename, content):
        result[ANDROID + filename] = (content + '\n').encode()

    xml('values/desk_icon_colors.xml', f'<resources>\n    <color name="desk_icon_background">{background}</color>\n</resources>')
    # Android draws a 108dp layer behind the launcher's mask. The full monogram
    # fits inside its central 66dp safe circle, including each curved terminal.
    xml('drawable/desk_mark.xml', f'''<vector xmlns:android="{NS}"
    android:width="108dp" android:height="108dp" android:viewportWidth="100" android:viewportHeight="100">
    <group android:pivotX="50" android:pivotY="50" android:scaleX="0.72" android:scaleY="0.72">
        <path android:fillColor="{ink}" android:fillType="evenOdd" android:pathData="{path}"/>
    </group>
</vector>''')
    for version in (26, 33):
        layers = ['    <background android:drawable="@color/desk_icon_background"/>',
                  '    <foreground android:drawable="@drawable/desk_mark"/>']
        if version >= 33:
            layers.append('    <monochrome android:drawable="@drawable/desk_mark"/>')
        xml(f'mipmap-anydpi-v{version}/app_icon.xml', f'<adaptive-icon xmlns:android="{NS}">\n' + '\n'.join(layers) + '\n</adaptive-icon>')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--android-only', action='store_true', help='render frozen Android inputs without historical web assets')
    parser.add_argument('--check', action='store_true', help='compare rendered files to the checked-in assets')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        rendered = assets(Path(tmp))
    stale = []
    for filename, data in rendered.items():
        if args.android_only and not filename.startswith(ANDROID):
            continue
        destination = ROOT / filename
        if args.check:
            if not destination.is_file() or destination.read_bytes() != data:
                stale.append(filename)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
    if stale:
        raise SystemExit('Re-render these app icons: ' + ', '.join(stale))
    print(f'{"Verified" if args.check else "Rendered"} {len(rendered)} web and Android icon resources.')


if __name__ == '__main__':
    main()
