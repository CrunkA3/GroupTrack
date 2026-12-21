# GroupTrack

Eine Webanwendung zum gemeinsamen Planen und Verfolgen von Events mit mehreren Personen.

## Starten

Voraussetzung ist Node.js 22 oder neuer.

```sh
npm ci
npm start
```

Danach [http://localhost:3000](http://localhost:3000) öffnen. Für die Karte und 3D-Gebäude wird eine Internetverbindung benötigt. Browser-GPS ist auf `localhost` oder über HTTPS verfügbar.

## Docker

```sh
docker build -t grouptrack .
docker run --name grouptrack -p 3000:3000 -v grouptrack-data:/app/data grouptrack
```

Die Eventdaten bleiben im Docker-Volume `grouptrack-data` erhalten. Für den Betrieb im Internet HTTPS über einen Reverse Proxy bereitstellen.

## Funktionen

- Interaktive, geneigte 3D-Karte mit geplanter Strecke, gelaufenen Tracks, Personen und POIs.
- Demo-Event, eigene Events, Teilnehmende, manuell gesetzte Positionen und ausdrücklich aktivierte Live-GPS-Freigabe.
- Personen einmal im Browser speichern und in weiteren Events auswählen; ein persönlicher Garmin-Token gilt eventübergreifend.
- Ungefähre Ankunftszeiten und Distanzen zu POIs und Teilnehmenden.
- GPX- und GeoJSON-Trackimport; Eventdateien enthalten Strecken, POIs und Tracks, aber keine Freigabeschlüssel.
- Eventfreigabe mit einem schreibgeschützten Ansichtslink und einem Bearbeitungslink. Geänderte Events werden geräteübergreifend synchronisiert; Konfliktversionen bleiben als lokale Kopie erhalten.
- Garmin-Connect-IQ Data Field für die normale Trail-Run-Aktivität: zeitlich begrenzte Standortupdates über Garmin Connect Mobile an GroupTrack.
- Abgeschlossene Events bleiben lokal gespeichert; abgeschlossene Strecken lassen sich als Flyover abspielen.
- Für schmale Smartphone-Bildschirme geeignete Oberfläche.

## Freigabe und Datenschutz

Freigabelinks sind geheime Zugriffsschlüssel: Wer den Ansichtslink besitzt, kann das Event lesen; wer den Bearbeitungslink besitzt, kann Eventdaten und Positionen ändern. Nur der Besitzer kann über **Links → Freigabe beenden** alle Freigabelinks widerrufen. Der dafür benötigte Schlüssel wird separat und nicht im Bearbeitungslink gespeichert. Links sollten nur an vertraute Personen gesendet werden.

Unter **Person hinzufügen** kann eine Person dauerhaft gespeichert und später für weitere Events ausgewählt werden. Über das Stiftsymbol lassen sich gespeicherte Personen im Event bearbeiten. Im Personendialog lassen sich ein persönlicher Garmin-Token erstellen oder widerrufen und die Serveradresse sowie der Token kopieren. Das Erstellen speichert die Person und fügt sie dem aktuellen Event hinzu. Der Token wird nur einmal angezeigt; ein neuer Token ersetzt den bisherigen. Bei einem Positionsupdate werden alle freigegebenen Live-Events aktualisiert, denen die Person mit ihrem persönlichen Zugang zugeordnet ist. Lokale Events empfangen keine Garmin-Updates. Bereits vorhandene eventbezogene Garmin-Tokens funktionieren weiterhin und können im Freigabedialog verwaltet werden.

Der Garmin-Token erlaubt ausschließlich Positionsupdates für diese Person; der Server speichert nur seinen Hash. Der separate Verwaltungszugang und die Personenliste liegen im Local Storage des Browsers und sind nicht Bestandteil von Eventexporten oder Freigabelinks. Beim Löschen der Browserdaten gehen diese Verwaltungszugänge verloren. Das Data Field benötigt die öffentlich erreichbare HTTPS-Serveradresse und den Token aus dem Personendialog. Die Uhr muss während des Laufs mit Garmin Connect Mobile und dem Internet verbunden sein.

Lokale Events und Personen liegen im Local Storage des Browsers. Geteilte Events werden in `data/shared-events.json` und persönliche Garmin-Zugänge in `data/people.json` auf dem Server gespeichert; der Server speichert nur Hashes der Zugriffsschlüssel. Standardmäßig bindet GroupTrack nur an `127.0.0.1`. Für andere Geräte muss der Server erreichbar sein. Für den Betrieb im Internet `HOST=0.0.0.0` setzen und HTTPS über einen Reverse Proxy bereitstellen. Die GPS-Freigabe läuft nur nach ausdrücklicher Aktivierung und endet beim Stoppen oder Verlassen der Seite.

Die Ankunftszeiten sind Schätzungen anhand der Luftlinie und des angegebenen Tempos. Für genauere Prognosen wären routenbasierte Entfernungen erforderlich.

## Garmin Connect IQ Data Field

Das Connect-IQ-Projekt für die Garmin fēnix 8 47mm liegt in `connectiq/GroupTrackDataField` und benötigt API 5.0 für Netzwerkzugriff im Vordergrund. Es nutzt die Positionsdaten der laufenden Aktivität und sendet sie über Garmin Connect Mobile an den Garmin-Positionsendpunkt. Im Personendialog den Token erstellen und Serveradresse sowie Token in den Connect-IQ-Einstellungen des Data Fields eintragen. Im Uhrenprofil **Trail Run** das Data Field als Datenfeld hinzufügen. Updates werden nur während einer aktiven Aufzeichnung und für zugeordnete Live-Events angenommen; beendete Events erhalten keine neuen Positionen.

Zum Bauen und Installieren sind Garmin Connect IQ SDK und ein Garmin-Entwicklerschlüssel nötig. Das SDK ist nicht Teil dieses Repositories.

## Track-Import

Die Track-Import-Schnittstelle in `public/providers.js` benötigt eine eindeutige `id`, einen Namen und eine `parse(input, context)`-Funktion, die Trackkoordinaten als `[Längengrad, Breitengrad]` zurückgibt. `registerTrackAdapter` und `importTrack` validieren und begrenzen die Ausgabe. GPX und GeoJSON sind als Dateiadapter registriert; weitere Dateiformate können unabhängig von Event- und Kartenlogik ergänzt werden.

## Tests

```sh
npm test
```
