#!/usr/bin/env python3
"""Erzeugt App-Symbole und Startbilder für Android und iOS (Aufruf im Ordner mobile/)."""
import glob, json, os
from PIL import Image, ImageDraw

GREEN_TOP, GREEN_BOT, GREEN = (67, 151, 104), (47, 111, 79), (47, 111, 79)
PAPER, FOLD, LINES = (250, 249, 244, 255), (205, 220, 208, 255), (190, 205, 195, 255)

def art(size, scale=1.0):
    """Blatt Papier mit Laubblatt, mittig auf transparentem Quadrat; Zeichnung in 1024er-Koordinaten."""
    S = 1024; im = Image.new('RGBA', (S, S), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    px0, py0, px1, py1, fold = 300, 230, 724, 794, 120
    d.polygon([(px0, py0), (px1 - fold, py0), (px1, py0 + fold), (px1, py1), (px0, py1)], fill=PAPER)
    d.polygon([(px1 - fold, py0), (px1, py0 + fold), (px1 - fold, py0 + fold)], fill=FOLD)
    leaf = Image.new('RGBA', (S, S), (0, 0, 0, 0)); ImageDraw.Draw(leaf).ellipse([400, 430, 630, 740], fill=GREEN + (255,))
    im.alpha_composite(leaf.rotate(-35, center=(512, 585), resample=Image.BICUBIC)); d = ImageDraw.Draw(im)
    d.line([(430, 700), (600, 470)], fill=PAPER, width=12)
    for y, w in ((330, 200), (380, 140)): d.rounded_rectangle([350, y, 350 + w, y + 22], radius=11, fill=LINES)
    box = im.crop((300, 230, 724, 794)); side = int(564 * scale)          # Motiv ausschneiden und skalieren
    box = box.resize((int(424 * side / 564), side), Image.LANCZOS)
    out = Image.new('RGBA', (S, S), (0, 0, 0, 0)); out.alpha_composite(box, ((S - box.width) // 2, (S - box.height) // 2))
    return out.resize((size, size), Image.LANCZOS)

def gradient(size):
    g = Image.new('RGBA', (size, size)); d = ImageDraw.Draw(g)
    for y in range(size):
        t = y / max(1, size - 1); d.line([(0, y), (size, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(GREEN_TOP, GREEN_BOT)) + (255,))
    return g

def icon(size, shape):
    """shape: 'full' (randlos, iOS), 'round' (Kreis), 'squircle' (abgerundet, Android alt)."""
    big = 1024; bg = gradient(big); mask = Image.new('L', (big, big), 0); m = ImageDraw.Draw(mask)
    if shape == 'full': m.rectangle([0, 0, big, big], fill=255); s = 1.12
    elif shape == 'round': m.ellipse([40, 40, big - 40, big - 40], fill=255); s = 0.92
    else: m.rounded_rectangle([60, 60, big - 60, big - 60], radius=200, fill=255); s = 1.0
    out = Image.new('RGBA', (big, big), (0, 0, 0, 0)); out.paste(bg, (0, 0), mask); out.alpha_composite(art(big, s))
    return out.resize((size, size), Image.LANCZOS)

def splash(w, h, bg=(247, 246, 243)):
    im = Image.new('RGB', (w, h), bg); s = int(min(w, h) * 0.26); ic = icon(s, 'squircle'); im.paste(ic, ((w - s) // 2, (h - s) // 2), ic); return im

res = 'android/app/src/main/res'
if os.path.isdir(res):
    for dens, px in (('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)):
        icon(px, 'squircle').save(f'{res}/mipmap-{dens}/ic_launcher.png'); icon(px, 'round').save(f'{res}/mipmap-{dens}/ic_launcher_round.png')
        art(int(px * 2.25), 0.80).save(f'{res}/mipmap-{dens}/ic_launcher_foreground.png')      # adaptives Symbol: Motiv in der sicheren Zone
    open(f'{res}/values/ic_launcher_background.xml', 'w').write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#377A57</color>\n</resources>\n')
    for f in glob.glob(f'{res}/drawable*/splash.png'):
        w, h = Image.open(f).size; splash(w, h).save(f)
    print('android ok')
ios = 'ios/App/App/Assets.xcassets'
if os.path.isdir(ios):
    icon(1024, 'full').convert('RGB').save(f'{ios}/AppIcon.appiconset/AppIcon-512@2x.png')   # ohne Transparenz, wie von Apple verlangt
    for f in glob.glob(f'{ios}/Splash.imageset/*.png'): splash(2732, 2732).save(f)
    print('ios ok')
