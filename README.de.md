<p align="center">
  <img src="static/clankbook.svg" alt="Clankbook Logo" width="160">
</p>

<p align="center">
  <a href="https://github.com/logscale-it/clankbook/releases/latest"><img src="https://img.shields.io/github/v/release/logscale-it/clankbook" alt="Neueste Version"></a>
  <a href="https://github.com/logscale-it/clankbook/releases"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Flogscale-it.github.io%2Fclankbook%2Fdownloads.json&cacheSeconds=86400" alt="Downloads"></a>
  <a href="LICENSE.txt"><img src="https://img.shields.io/badge/license-MIT-blue" alt="Lizenz"></a>
  <a href="https://tauri.app"><img src="https://img.shields.io/badge/made%20with-Tauri-24C8DB" alt="Made with Tauri"></a>
</p>

# Clankbook

**Clanker-first Rechnungsprogramm und lokale Buchhaltung für Freiberufler, Kleinunternehmer und kleine Unternehmen.**
Gebaut rund um deinen Clanker (KI-Agenten) — per MCP anbinden, Belege automatisch per KI erfassen und die Bücher lokal, kostenlos und Open Source führen. Ohne Abo, ohne Cloud-Zwang. ca. 6 MB.

[⬇ Download für Windows / macOS / Linux](https://github.com/logscale-it/clankbook/releases/latest) · [🌐 Website](https://clankbook.app/) · [🇬🇧 English](README.md)

<p align="center"><img src="docs/screenshots/dashboard-profit-loss.jpg" alt="Clankbook Übersicht mit Gewinn und Verlust" width="800"></p>

Eine kostenlose, offline nutzbare und KI-Agenten-fähige Alternative zu Abo-Rechnungsprogrammen wie lexoffice oder sevDesk — damit dein Clanker die Routinearbeit erledigt und du die Kontrolle behältst.

### Warum Clankbook?

- 🤖 **Für deinen Clanker gebaut (MCP):** verbinde **Antigravity, Gemini CLI, OpenAI Codex, Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, OpenCode** oder jeden MCP-Client über [`mcp.ts`](mcp.ts) — mit interaktiver Clanker-Auswahl unter **Einstellungen → Cloud** und klar begrenzten, widerrufbaren API-Tokens für Eingangsrechnungen, Belege, Unternehmen, Stundenbuchungen und DATEV-Exporte
- 📥 **KI-Eingangsordner:** Belege (PDF, Bild, E-Rechnung als XML) in einen Ordner deiner Wahl legen; Clankbook liest sie automatisch ein und legt sie als offene Eingangsrechnungen zum Prüfen an
- 💬 **Eingebauter Assistent:** Fragen direkt zu den Zahlen auf der geöffneten Seite stellen (lokal mit eigenem API-Key oder über Clankbook Cloud)
- 🧾 Rechnungen schreiben mit länderspezifischen Pflichtangaben (Profile für DE, AT, CH, FR, NL, US), inklusive Kleinunternehmer-Hinweis
- 🎨 Personalisierte Rechnungs-PDFs: eigenes Logo hochladen, PDF-Vorschau vor dem Versand
- 🔒 100 % lokal: deine Buchhaltung bleibt auf deinem Rechner (SQLite)
- 📊 Übersicht mit Umsatz sowie Gewinn und Verlust
- ⏱ Zeiterfassung eingebaut
- 💾 Backups, optional mit S3-Synchronisierung
- ☁️ Optionaler Cloud-Modus für Teams: gemeinsame Daten, Rollen, monatliche Zeitfreigabe
- 🪶 Winziger Installer (ca. 6 MB), gebaut mit Tauri + Svelte

<p align="center"><img src="docs/screenshots/new-invoice-pdf-preview.jpg" alt="Neue Rechnung mit PDF-Vorschau" width="800"></p>

## Download & Installation

Installer gibt es auf der [Website](https://clankbook.app/#download) (erkennt Ihr System automatisch) oder direkt unter [Releases](https://github.com/logscale-it/clankbook/releases/latest):

- **Windows:** `.msi` oder `.exe`
- **macOS:** `.dmg` (nur Apple Silicon)
- **Linux:** `.AppImage`, `.deb` oder `.rpm`

Clankbook aktualisiert sich selbst über GitHub Releases.

### Warnung „Unbekannter Herausgeber“ / „kann nicht geöffnet werden“

Seit v0.1.15 ist die macOS-App mit einer Developer ID signiert und von Apple notarisiert, die Warnung „nicht verifizierter Entwickler“ entfällt. Die Windows-Version ist noch nicht code-signiert, daher warnt SmartScreen eventuell. Der Quellcode ist offen und kann geprüft oder selbst gebaut werden.

- **Windows (SmartScreen):** **Weitere Informationen** → **Trotzdem ausführen**.
- **macOS vor v0.1.15 (Gatekeeper):** Rechtsklick auf die App → **Öffnen** → **Öffnen**. Oder: Systemeinstellungen → Datenschutz & Sicherheit → nach unten scrollen → **Trotzdem öffnen**.
- **Linux:** `chmod +x Clankbook*.AppImage`, dann starten.

## Cloud-Modus (optional)

Clankbook bleibt vollständig offline nutzbar. Wer im Team arbeitet oder seinen Clanker per gehostetem MCP verbinden möchte, meldet sich unter **Einstellungen → Cloud** an einem Clankbook-Server an:

- 👥 Team mit Rollen (Admin, Mitglied, Subunternehmer), Rechten je Bereich (Ansehen / Bearbeiten) und Einladungen per E-Mail
- ⏱ Monatliche Zeitfreigabe: Mitglieder reichen einen Monat ein, eine Leitung gibt frei oder gibt zurück; freigegebene Einträge sind gesperrt und abrechenbar
- 🟢 Live-Anwesenheit, Aktivitäts-Feed und Hinweis, wenn jemand denselben Datensatz geöffnet hat
- 🧾 Rechnungen, Zahlungen, Storno, Eingangsrechnungen mit Belegen, wiederkehrende Einträge und Auswertungen laufen über den Server
- 🔐 Zwei-Faktor-Anmeldung; das Sitzungs-Token liegt im Schlüsselbund des Betriebssystems
- 📦 Einmalige Übertragung der lokalen Daten (inkl. Belegdateien) in eine leere Cloud-Firma; die lokale Datei bleibt unverändert und ist nach dem Abmelden wieder da
- 💾 Cloud-Export aller Firmendaten und Belege, auch ohne aktives Abo
- 🤖 Eigener KI-Agent per MCP ([`mcp.ts`](mcp.ts)): Eingangsrechnungen (`find_invoices`, `add_invoice`, `attach_document`), Unternehmen (`list_companies`, `save_company`), Projekte und Stundenbuchungen (`list_projects`, `list_time_entries`, `add_time_entry`, `update_time_entry`, `delete_time_entry`) erfassen und verwalten sowie den DATEV-Buchungsstapel exportieren (`export_datev`), mit einem widerrufbaren API-Token, das genau das darf (Einstellungen → Cloud)

Die lokale Desktop-App ist dauerhaft kostenlos (MIT). Optionale Cloud-Tarife: **Solo Comfort** 9 €/Monat (79 €/Jahr) oder **Clankbook Cloud Team** 29 €/Monat bis 3 Plätze (+7 €/Platz; Founding-Angebot 19 €/Monat) — 14 Tage kostenlos testen auf [clankbook.app](https://clankbook.app/#pricing). Ohne Anmeldung verlässt nichts Ihren Rechner.

<p align="center"><img src="docs/screenshots/cloud-team.jpg" alt="Team-Seite im Cloud-Modus mit Stunden je Person und Monatsfreigaben" width="800"></p>

## Screenshots

| | |
|---|---|
| ![Eingehende Rechnungen](docs/screenshots/incoming-invoices.jpg) | ![Zeiterfassung](docs/screenshots/time-tracking-timesheet.jpg) |
| ![Einstellungen: Organisation](docs/screenshots/settings-organisation.jpg) | ![Team im Cloud-Modus](docs/screenshots/cloud-team.jpg) |

_Die Screenshots zeigen Beispieldaten (Muster GmbH, example.com)._

## Roadmap

- E-Rechnung (XRechnung / ZUGFeRD): Empfangen und Erstellen, in Arbeit, siehe [docs/e-rechnung-status.md](docs/e-rechnung-status.md)
- Englische Oberfläche und weitere Länder, siehe offene Issues mit Label `help wanted`

## Entwicklung

Voraussetzungen: [Rust](https://rustup.rs) (stable), [Bun](https://bun.sh) und die [Tauri-Systemabhängigkeiten](https://v2.tauri.app/start/prerequisites/) Ihres Betriebssystems. Genaue Pakete stehen in [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
bun install          # Abhängigkeiten installieren
bun run tauri dev    # Entwicklungsmodus
bun run tauri build  # Produktions-Build
```

## Mitmachen

Siehe [CONTRIBUTING.md](CONTRIBUTING.md) und die Issues mit [`good first issue`](https://github.com/logscale-it/clankbook/labels/good%20first%20issue). Hilfe bei weiteren Sprachen und Ländern sowie bei Performance und Größe ist willkommen.

## Lizenz

MIT, siehe [LICENSE.txt](LICENSE.txt).
