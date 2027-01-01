# Colorful-Bionic Multilingual for Zotero

[English](./README.md) | [简体中文](./README.zh-CN.md) | **Deutsch**

Eine unabhängige, vollständig lokal arbeitende Zotero-10/11-Erweiterung zur PDF-Lesehilfe. Sie kombiniert **farbige Wortart-Hervorhebung (POS)** mit **einstellbarer Betonung im Stil von Bionic Reading**, einem **Hell-/Dunkel-Themesystem mit Sammlungsvererbung** sowie **sofort einsatzbereiter englischer und deutscher NLP-Unterstützung**.

> **Hinweis zur Unabhängigkeit:** Colorful-Bionic Multilingual for Zotero ist ein unabhängiges Derivat von [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic), das wiederum auf [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero) basiert. Dieses Projekt steht in **keiner Verbindung zu `DrUsagi` oder `windingwind`** und ist keine offizielle Veröffentlichung der ursprünglichen Autoren.

<p align="center">
  <img src="./docs/screenshots/spring-garden-dark.webp" alt="Colorful-Bionic Multilingual in Zotero 10 im Dunkelmodus mit dem Theme Spring Garden und geöffnetem BIO-Schnellpanel" width="900">
</p>

---

## Funktionsumfang

- **Native Zotero-10/11-Integration:** Entwickelt für Zotero 10 & 11 (`10.0`–`11.*`, Gecko `>= 140` / PDF.js 5.7+) mit Gecko-153-kompatiblem `Services.scriptloader.loadSubScriptWithOptions` (inkl. Fallback auf `loadSubScript`), nativer `MenuManager`-API mit Mehrfenster-Tab-Auflösung sowie ausfallsicheren `showText`- und `executeOperatorList`-Hooks inklusive automatischem Rückfall auf das native PDF-Rendering.
- **100 % lokale Verarbeitung:** Sämtliche Textanalysen und Hervorhebungen laufen offline in Zotero. Dokumentinhalte verlassen niemals das Gerät; es werden weder Python noch externe APIs oder zusätzliche Modell-Downloads benötigt.
- **Englisch & Deutsch sofort einsatzbereit:** Nach der Installation sind sowohl Englisch (`compromise@14.22.1`) als auch Deutsch (`de-compromise@0.2.0`) direkt nutzbar — ergänzt durch einen anhangbezogenen Language Router (`Auto` / `English` / `Deutsch` / `Off`).
- **POS-Farben & Bionic-Betonung:** Sechs visuelle Kategorien (**Nomen, Verben, Konjunktionen, Adjektive, Adverbien, Satzzeichen**) lassen sich einzeln schalten und mit einer **Bionic-Betonung von 0 % bis 100 %** kombinieren (`0 %` = reine Farbhervorhebung; Satzzeichen werden nicht nach Wortanfangsregeln gefettet).
- **Dreistufige Vererbung:** Konfiguration über **Global → Sammlung (rekursive Elternsammlungen) → Diese PDF (Anhang)** mit gezieltem Überschreiben und Zurücksetzen einzelner Felder.
- **Geteilte Ansicht & Live-Anpassung:** Unterstützt vertikale Split-View (`_primaryView` / `_secondaryView`) und synchronisiert das geöffnete **BIO**-Schnellpanel live mit Hell-/Dunkel-Wechseln.

---

## Farbthemes

Colorful-Bionic Multilingual bringt **fünf eingebaute Themes** mit — jeweils mit abgestimmter **Hell-** und **Dunkelpalette** für Zoteros weiße Standardseite und die dunkle PDF-Fläche (`#2E3440`). Sie können:

- zwischen **Golden Meadow** *(Standard)*, **Spring Garden**, **Nord**, **Catppuccin** und **Solarized** wählen;
- **Hell-** und **Dunkelpaletten** unabhängig voneinander bearbeiten;
- jede der sechs visuellen Kategorien einzeln aktivieren oder deaktivieren;
- den Anteil der **Bionic-Betonung** (`0 %`–`100 %`) frei anpassen;
- Einstellungen auf **Global-**, **Sammlungs-** oder **Einzel-PDF-Ebene** festlegen;
- Farben über den nativen Farbwähler anpassen sowie eigene JSON-Themes erstellen, umbenennen und importieren/exportieren.

<p align="center">
  <img src="./docs/assets/theme-palettes-light.svg" alt="Helle Farbpaletten für Golden Meadow, Spring Garden, Nord, Catppuccin und Solarized über Nomen, Verben, Konjunktionen, Adjektive, Adverbien und Satzzeichen" width="900">
</p>

<p align="center">
  <img src="./docs/assets/theme-palettes-dark.svg" alt="Dunkle Farbpaletten für Golden Meadow, Spring Garden, Nord, Catppuccin und Solarized über Nomen, Verben, Konjunktionen, Adjektive, Adverbien und Satzzeichen" width="900">
</p>

> Beide SVG-Farbkarten werden über [`scripts/generate-theme-palettes.mjs`](./scripts/generate-theme-palettes.mjs) direkt aus `src/theme/schema.ts` erzeugt.

---

## Sprachunterstützung

### Englisch (`compromise@14.22.1`, MIT)
Sofort einsatzbereite lokale Wortarterkennung für alle sechs visuellen Kategorien, einschließlich mehrwortiger Diskursmarker und begrenztem Satz-Cache.

<p align="center">
  <img src="./docs/screenshots/nord-light-english-paper.webp" alt="Englischer Open-Access-Fachartikel in Zotero 10 mit dem hellen Nord-Theme und BIO-Schnellpanel" width="900">
</p>
<p align="center"><sub>Gezeigter Artikel: Boutwell et al. (2017), <em>PLOS ONE</em> 12(8): e0183356, DOI: <code>10.1371/journal.pone.0183356</code>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Details siehe <a href="./docs/screenshots/ATTRIBUTION.md">docs/screenshots/ATTRIBUTION.md</a>.</sub></p>

### Deutsch (`de-compromise@0.2.0`, MIT)
Die deutsche Erkennung nutzt standardmäßig die leichtgewichtige, regelbasierte Engine `de-compromise@0.2.0` über `DeCompromiseGermanAdapter`. **Es werden keine privat trainierten Modellgewichte oder eingeschränkten Trainingskorpora mitgeliefert.** Beim Lesen rein englischer PDFs wird der deutsche Adapter nicht initialisiert.

<p align="center">
  <img src="./docs/screenshots/spring-garden-light.webp" alt="Deutsches Beispiel-PDF mit dem hellen Theme Spring Garden in Zotero 10" width="900">
</p>

### Eigene Farbanpassung
Einzelne Kategoriefarben lassen sich live über den nativen System-Farbwähler ändern, ohne die NLP-Analyse erneut auszuführen.

<p align="center">
  <img src="./docs/screenshots/custom-color-picker.webp" alt="Live-Anpassung einer Kategoriefarbe mit dem nativen Farbwähler im Theme Catppuccin Hell" width="900">
</p>

<details>
  <summary><strong>Screenshot-Galerie (Weitere Themes &amp; gemischtsprachige Texte)</strong></summary>
  <br>
  <p align="center">
    <img src="./docs/screenshots/golden-meadow-dark.webp" alt="Standard-Theme Golden Meadow im Zotero-10-Dunkelmodus auf einem deutschen Beispiel-PDF" width="860"><br>
    <sub>Golden Meadow (Standard-Theme, Dunkelmodus)</sub>
  </p>
  <p align="center">
    <img src="./docs/screenshots/catppuccin-light.webp" alt="Theme Catppuccin Hell auf einem deutsch-englischen Beispiel-PDF" width="860"><br>
    <sub>Catppuccin (Hellmodus, deutsch-englischer Mischtext)</sub>
  </p>
  <p align="center">
    <img src="./docs/screenshots/solarized-dark-mixed-language.webp" alt="Theme Solarized Dunkel auf einem deutsch-englischen Beispiel-PDF" width="860"><br>
    <sub>Solarized (Dunkelmodus, deutsch-englischer Mischtext)</sub>
  </p>
</details>

---

## Konfigurationsebenen

| Ebene | Wirkung |
| --- | --- |
| **Global** | Basis-Theme und Standardregeln für die gesamte Bibliothek (dünn besetzte Konfiguration; Standard-Themes aktivieren Nomen, Verben und Konjunktionen bei `50 %` Bionic-Betonung). |
| **Sammlung (Collection)** | Vererbung entlang der Eltern-Kind-Sammlungskette über den sitzungsbezogenen Lesekontext. |
| **Diese PDF (Attachment)** | Dokumentbezogene Überschreibungen unabhängig von bibliografischen Zotero-Metadaten (Eintragsfelder bleiben unangetastet). |

---

## Kompatibilität

| Anforderung | Unterstützter Bereich |
| --- | --- |
| **Zotero** | `10.0` – `11.*` (Gecko `>= 140`; `1.2.1` manuelle GUI-Abnahme unter **Zotero 10** und **Zotero 11** bestanden; ältere Zotero-7/8-Versionen werden nicht zugesichert) |
| **PDF-Reader** | Standard-PDF-Reader von Zotero (Einzel- und vertikale geteilte Ansicht, Hell- & Dunkelmodus) |
| **Zotero Reading Mode** | **Nicht unterstützt** (ausdrücklich ausgeschlossen und automatisch übersprungen) |
| **Externe Laufzeitumgebungen** | Nicht erforderlich (kein Python, Node.js oder externer NLP-Dienst zur Laufzeit) |

---

## Installation, manuelle Aktualisierung & Deinstallation

> **Hinweis zu Konflikten mit anderen Colorful-Bionic-Versionen:** Aktivieren Sie **niemals** zwei Colorful-Bionic- bzw. Bionic-for-Zotero-Plugins gleichzeitig. Beide patchen `CanvasGraphics.showText` in PDF.js. Colorful-Bionic Multilingual verwendet die eigene Owner-ID `colorful-bionic-multilingual:showText:v1` und überschreibt oder deinstalliert keinen aktiven Patch einer anderen Variante. Deaktivieren Sie ältere Versionen vor der Aktivierung.

### Installation
1. Laden Sie `colorful-bionic-multilingual-1.2.1.xpi` herunter und prüfen Sie die SHA-256-Prüfsumme (`SHA256SUMS.txt`, sobald ein GitHub Release veröffentlicht ist).
      **[Die letzte Release herunterladen](https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero/releases)**
   ⚠️Bitte herunterladen Sie das `.xpi.` File unter **Assets**
3. Öffnen Sie in Zotero 10 oder 11 **Werkzeuge → Plugins** (**Tools → Plugins**).
4. Wählen Sie über das Zahnradsymbol **Add-on aus Datei installieren…**.
5. Wählen Sie die `.xpi`-Datei, starten Sie Zotero bei Bedarf neu, öffnen Sie ein PDF und klicken Sie auf **BIO** in der Werkzeugleiste.

### Manuelle Aktualisierung
Diese Version verfolgt eine **manuelle Update-Strategie** (keine automatischen GitHub-Updates, kein automatischer Download, keine Telemetrie). Da Zotero 10/11 in `manifest.json` eine gültige `https://`-`applications.zotero.update_url` erzwingt, nutzt das Paket den nach RFC 6761 reservierten, nicht auflösbaren Platzhalter `https://colorful-bionic-multilingual.invalid/update.json`. Für Aktualisierungen installieren Sie einfach manuell eine geprüfte neue `.xpi`-Datei.

### Deinstallation
Deaktivieren oder entfernen Sie **Colorful-Bionic Multilingual** unter **Werkzeuge → Plugins** und öffnen Sie offene PDF-Tabs neu. Das native PDF.js-Rendering wird sauber wiederhergestellt; PDFs, Annotationen, Notizen und die Zotero-Datenbank bleiben unverändert.

---

## Bekannte Einschränkungen

- **Leichtgewichtige deutsche NLP-Engine (`de-compromise@0.2.0`):** Die integrierte deutsche Engine ist ein kompakter, regelbasierter POS-Tagger — kein vollständiger Syntaxparser. Trennbare Verben, Komposita, Tokenisierungsgrenzen und kontextabhängige Mehrdeutigkeiten können fehlklassifiziert werden. Beobachtete Beispiele aus Tests:
  - `Sowohl` in `Sowohl ... als auch` wird als `Noun` getaggt.
  - Seltene/idiomatische Verbpartikeln wie `fehl` (`schlägt fehl`) werden als `Adverb` statt `PTKVZ`/`verb` getaggt.
  - Das Partizip `anschließend` wird als `Verb`/`Participle` getaggt.
  - Zeitadverbien wie `heute` und `morgen` werden als `Date` (`other`) getaggt.
  - Das Paragrafenzeichen `§` wird roh als `Adverb` getaggt (im Adapter als `PUNCT`/`other` abgesichert).
- **Englische POS-Genauigkeit (`compromise@14.22.1`):** Komplexe Satzmehrdeutigkeiten, Formeln und OCR-Fehler können gelegentlich falsch klassifiziert werden.
- **Zotero Reading Mode:** Bewusst nicht unterstützt.
- **Globale Farbwähler in den Einstellungen:** Bearbeiten die helle Palette; für getrennte Hell-/Dunkel-Bearbeitung nutzen Sie das **BIO**-Schnellpanel im Reader.
- **Nicht-lateinische Schriften:** CJK-Schriften (`zh-CN,zh-TW,ja-JP,ko-KR`) sind standardmäßig über `disableForLanguages` deaktiviert.
- **Exklusive Patch-Eigentümerschaft:** Der gleichzeitige Betrieb zweier Colorful-Bionic-Plugins im selben PDF-Fenster wird bewusst nicht unterstützt.

---

## Eigene lokale NLP-Engine (Entwickler-Erweiterung)

Endnutzerinnen und Endnutzer können in dieser Version **keine beliebigen Modelldateien über eine Oberfläche importieren**; dynamisches Laden von Code oder Trainingswerkzeuge sind nicht enthalten.

**Entwicklerinnen und Entwickler** können eigene Modelle oder alternative NLP-Engines auf **Quellcode-Ebene** integrieren, indem sie das Interface `LanguageAdapter` (`src/nlp/types.ts`) implementieren, über `createGermanAdapter` in `LanguageRuntimeManager` einbinden und die `.xpi`-Datei neu bauen. Alle Details zu Vertrag, UTF-16-Offsets, Minimalbeispiel und Lizenzverantwortung finden sich in **[docs/CUSTOM_NLP_ADAPTER.md](./docs/CUSTOM_NLP_ADAPTER.md)** und **[GERMAN_MODEL_GUIDE.md](./GERMAN_MODEL_GUIDE.md)**.

---

## Aus dem Quellcode bauen & Mitwirken

Vollständige Anweisungen für reproduzierbare Builds (`npm ci`, `npx tsc --noEmit`, `npm test` und deterministisches Paketieren über `SOURCE_DATE_EPOCH` mit `npm run build:public`) finden Sie in **[BUILD.md](./BUILD.md)**.

Beiträge sind nach der Veröffentlichung des Repositories willkommen (bitte keine urheberrechtlich geschützten PDFs, lokalen Pfade, Zugangsdaten oder ungeklärten Modellgewichte anhängen).

---

## Urheberschaft, Lizenz & Offenlegung KI-gestützter Entwicklung

- **Repository:** [MysanLanchi/colorful-bionic-multilingual-for-zotero](https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero)
- **Lizenz:** [GNU Affero General Public License v3.0 oder neuer (`AGPL-3.0-or-later`)](./LICENSE). Eingebettete Laufzeitabhängigkeiten (`compromise`, `de-compromise`, `efrt`, `suffix-thumb`, `zotero-plugin-toolkit`) stehen unter der `MIT`-Lizenz; vollständige Copyright-Hinweise und Lizenztexte liegen dem `.xpi`-Paket in [`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md) bei.
- **Upstream-Projekte:**
  - [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic) (`v1.1.0`, Commit `e82cd91c62811be9c2f69f026caa570bcf3f7b24`) von DrUsagi (Shaohui Wang)
  - [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero) von windingwind
- **Urheberrecht & Hinweise:** Siehe [COPYRIGHT.md](./COPYRIGHT.md), [NOTICE.md](./NOTICE.md) und [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).
- **Screenshot-Nachweise:** Siehe [docs/screenshots/ATTRIBUTION.md](./docs/screenshots/ATTRIBUTION.md).
- **Maintainer & Offenlegung KI-gestützter Entwicklung:** Gepflegt von [`MysanLanchi`](https://github.com/MysanLanchi) (*Kohlenstoffbasiertes Kleinmodell*). Wesentliche Teile der Zotero-10-Portierung, der PDF-Textplanungsarchitektur, des Themesystems, der deutschen Adapter-Integration, automatisierter Tests, Prüfungen und Dokumentation entstanden unter direkter Vorgabe, Aufsicht, Code-Prüfung und manueller Abnahme durch die menschliche Maintainer-Person mithilfe von KI-Werkzeugen. Das Urheberrecht an den eigenen Beiträgen verbleibt ausschließlich bei der natürlichen Person `MysanLanchi`; KI-Werkzeuge sind keine natürlichen Personen und keine Urheberrechtsinhaber (siehe [COPYRIGHT.md](./COPYRIGHT.md)).
