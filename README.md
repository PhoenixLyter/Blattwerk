# Blattwerk

PDF-Editor für Mac und Windows, dazu eine Fassung für iPhone, iPad und Android. Gebaut mit Electron, PDF.js und pdf-lib. Die Dateien bleiben auf dem Gerät.

## Was Blattwerk kann

- PDF öffnen, durchsuchen, zoomen und drucken
- Markieren, Text, Notizen, Freihand, Rechteck, Ellipse, Linie und Pfeil
- Bilder und Unterschrift einfügen, Formularfelder ausfüllen
- Vorhandenen Text ändern (der alte Text wird überdeckt, bleibt aber im PDF)
- Seiten drehen, verschieben, löschen, exportieren und andere PDFs einfügen
- **Sicher abdecken:** Beim Sichern wird die betroffene Seite auf Wunsch zum Bild. Der Text darunter ist danach nicht mehr in der Datei.

## Bauen (Mac und Windows)

Voraussetzung: Node.js ab Version 20.

```
npm install
npm start          # zum Ausprobieren
npm run dist       # Mac, Apple Silicon (.dmg im Ordner release)
npm run dist:win   # Windows (.exe im Ordner release)
```

Die gebaute App ist nicht signiert. Der Mac fragt deshalb beim ersten Start nach.

## Bauen (iPhone, iPad, Android)

```
npm install
cd mobile
npm install
cd ..
node build-mobile.mjs
cd mobile
npx cap sync
```

Danach `mobile/ios` in Xcode oder `mobile/android` in Android Studio öffnen. Für eine signierte Android-Fassung wird ein eigener Schlüssel gebraucht
(`mobile/android/keystore.properties` mit `storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Er gehört nicht ins Repository.
In der mobilen Fassung fehlt beim Sichern noch die Frage nach dem sicheren Abdecken.

## Aufbau

| Datei | Aufgabe |
|---|---|
| `main.js`, `preload.js` | Fenster, Menü, Dialoge, Dateien |
| `src/` | Oberfläche und PDF-Bearbeitung |
| `mobile/` | Fassung für iOS und Android (Capacitor) |
| `build.mjs`, `build-mobile.mjs` | Bündeln mit esbuild |
| `build/` | Symbol, Windows-Installation, Beispiel-PDF |
