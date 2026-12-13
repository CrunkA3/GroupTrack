# GroupTrack

Eine Webanwendung zum gemeinsamen Planen und Verfolgen von Events mit mehreren Personen.

## Starten

Voraussetzung ist Node.js 22 oder neuer.

```sh
npm ci
npm start
```

Danach [http://localhost:3000](http://localhost:3000) öffnen. Für die Karte und 3D-Gebäude wird eine Internetverbindung benötigt. Browser-GPS ist auf `localhost` oder über HTTPS verfügbar.

## Funktionen

- Interaktive, geneigte 3D-Karte mit geplanter Strecke, gelaufenen Tracks, Personen und POIs.
- Demo-Event, eigene Events, Teilnehmende, manuell gesetzte Positionen und ausdrücklich aktivierte Live-GPS-Freigabe.
- Ungefähre Ankunftszeiten und Distanzen zu POIs und Teilnehmenden.
- GPX- und GeoJSON-Trackimport; Eventdateien enthalten Strecken, POIs und Tracks, aber keine Freigabeschlüssel.
- Eventfreigabe mit einem schreibgeschützten Ansichtslink und einem Bearbeitungslink. Geänderte Events werden geräteübergreifend synchronisiert; Konfliktversionen bleiben als lokale Kopie erhalten.
- Abgeschlossene Events bleiben lokal gespeichert; abgeschlossene Strecken lassen sich als Flyover abspielen.
- Für schmale Smartphone-Bildschirme geeignete Oberfläche.

## Freigabe und Datenschutz

Freigabelinks sind geheime Zugriffsschlüssel: Wer den Ansichtslink besitzt, kann das Event lesen; wer den Bearbeitungslink besitzt, kann Eventdaten und Positionen ändern. Nur der Besitzer kann über **Links → Freigabe beenden** alle Freigabelinks widerrufen. Der dafür benötigte Schlüssel wird separat und nicht im Bearbeitungslink gespeichert. Links sollten nur an vertraute Personen gesendet werden.

Lokale Events liegen im Local Storage des Browsers. Geteilte Events werden in `data/shared-events.json` auf dem Server gespeichert; der Server speichert nur Hashes der Zugriffsschlüssel. Standardmäßig bindet GroupTrack nur an `127.0.0.1`. Für andere Geräte muss der Server erreichbar sein. Für den Betrieb im Internet `HOST=0.0.0.0` setzen und HTTPS über einen Reverse Proxy bereitstellen. Die GPS-Freigabe läuft nur nach ausdrücklicher Aktivierung und endet beim Stoppen oder Verlassen der Seite.

Die Ankunftszeiten sind Schätzungen anhand der Luftlinie und des angegebenen Tempos. Für genauere Prognosen wären routenbasierte Entfernungen erforderlich.

## Quellenadapter

Die Anbindung von Garmin, COROS oder Amazfit ist bewusst noch nicht implementiert. Die Adapter-Schnittstelle befindet sich in `/home/runner/work/GroupTrack/GroupTrack/public/providers.js`: Ein Adapter benötigt eine eindeutige `id`, einen Namen und eine `parse(input, context)`-Funktion, die Trackkoordinaten als `[Längengrad, Breitengrad]` zurückgibt. `registerTrackAdapter` und `importTrack` validieren und begrenzen die Ausgabe. GPX und GeoJSON sind als Dateiadapter registriert; neue Anbieter können unabhängig von Event- und Kartenlogik ergänzt werden.

## Tests

```sh
npm test
```
