# GroupTrack

Eine lokale Webanwendung zum gemeinsamen Planen und Verfolgen von Events mit mehreren Personen.

## Starten

Voraussetzung ist Node.js 20 oder neuer.

```sh
npm ci
npm start
```

Danach [http://localhost:3000](http://localhost:3000) öffnen. Für den Kartenhintergrund und die 3D-Gebäude wird eine Internetverbindung benötigt. Die Browser-Standortfreigabe funktioniert auf `localhost` oder über HTTPS.

## Funktionen

- Interaktive, geneigte 3D-Karte mit geplanten Strecken, gelaufenen Tracks, Personen und POIs.
- Demo-Event, eigene Events, Teilnehmende, manuell gesetzte Positionen und optionale Browser-GPS-Standorte.
- Ungefähre Ankunftszeiten an POIs und Entfernungen zu Teilnehmenden.
- GPX- und GeoJSON-Trackimport; Events einschließlich Strecken, POIs und Tracks können als Datei exportiert und auf einem anderen Gerät importiert werden.
- Abgeschlossene Events bleiben lokal gespeichert; der Flyover spielt die Strecke auf der Karte ab.
- Die Oberfläche ist für schmale Smartphone-Bildschirme geeignet.

## Quellenadapter

Die Anbieteranbindung ist bewusst noch nicht implementiert. Die Adapter-Schnittstelle befindet sich in `/home/runner/work/GroupTrack/GroupTrack/public/providers.js`: Ein Adapter erhält eine eindeutige `id`, einen Namen und eine asynchrone oder synchrone `parse(input, context)`-Funktion, die Trackkoordinaten als `[Längengrad, Breitengrad]` zurückgibt. `registerTrackAdapter` und `importTrack` validieren die Ausgabe; GPX und GeoJSON sind bereits als Dateiadapter registriert. Neue Anbieter können dort als separate Adapter ergänzt werden, ohne die Event- und Kartenlogik zu ändern.

Es gibt derzeit weder eine offizielle Live-Anbieterschnittstelle noch einen Server. Live-Positionen werden daher im Browser manuell oder über die ausdrückliche GPS-Freigabe aktualisiert; importierte Dateien sind Momentaufnahmen. Die Events und Positionen werden im Local Storage des Browsers gespeichert. Ein Export ist eine Dateiübertragung, **keine Live-Freigabe oder Gerätesynchronisierung**. Für geteilte Live-Events, dauerhafte Links und Synchronisierung braucht es später einen Backend-Dienst mit Zugriffssteuerung und Einwilligung der Teilnehmenden.

## Tests

```sh
npm test
```
