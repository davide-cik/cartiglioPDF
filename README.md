# CartiglioPDF

Editor PDF desktop per Windows, macOS e Linux: un singolo eseguibile con interfaccia grafica per **leggere, firmare, scrivere e modificare** i PDF.

## Download

Dalla pagina [Releases](https://github.com/davide-cik/cartiglioPDF/releases):

| Sistema | File |
|---|---|
| Windows 10/11 | `CartiglioPDF_x.y.z_x64-setup.exe` (installer), `.msi`, oppure l'eseguibile portatile |
| macOS (Apple Silicon) | `CartiglioPDF_x.y.z_aarch64.dmg` |
| macOS (Intel) | `CartiglioPDF_x.y.z_x64.dmg` |
| Linux | `.deb` (Debian/Ubuntu), `.rpm` (Fedora/openSUSE), `.AppImage` (qualsiasi distribuzione) |

Su macOS l'app non è firmata da Apple: se al primo avvio viene bloccata, apri **Impostazioni di Sistema → Privacy e sicurezza** e scegli **Apri comunque**. Su Linux serve WebKitGTK 4.1, già presente nelle distribuzioni recenti.

## Funzioni

**Leggere**
- Visualizzazione ad alta qualità (motore pdf.js), zoom (anche Ctrl+rotellina), miniature delle pagine
- Ricerca nel testo (Ctrl+F, Invio / Maiusc+Invio per scorrere i risultati), selezione e copia del testo
- Link interni cliccabili, PDF protetti da password (in sola lettura)
- Stampa (Ctrl+P)

**Firmare**
- Firma disegnata a mano, digitata (stili calligrafici installati nel sistema) o da immagine (sfondo bianco reso trasparente)
- Firme salvate per riutilizzarle, posizionabili e ridimensionabili sulla pagina
- Segni di spunta / croce e data di oggi per compilare i moduli

**Scrivere**
- Caselle di testo (sans, serif, monospazio; grassetto, corsivo, colore, dimensione), scritte con font incorporati: accenti, €, greco e cirillico compresi
- Compilazione dei moduli PDF (campi di testo, caselle di controllo, menu)
- Penna a mano libera, evidenziatore, rettangoli, inserimento di immagini
- Su testo selezionato: evidenzia, sottolinea, barra, copia

**Modificare**
- Modifica del testo esistente: clic su una riga, il vecchio testo viene coperto e riscritto
- Bianchetto per coprire parti della pagina
- Pagine: ruota, sposta, elimina, inserisci pagina vuota, inserisci/unisci un altro PDF, estrai pagine in un nuovo file
- Annulla/ripeti illimitati nella sessione (Ctrl+Z / Ctrl+Y), anche per le operazioni sulle pagine

**Archiviare (PDF/A)**
- Il pulsante **PDF/A** salva una copia conforme a **PDF/A-2b** (ISO 19005-2), il formato richiesto per la conservazione a lungo termine, ad esempio per la conservazione sostitutiva e per molti portali della pubblica amministrazione.
- La copia include tutte le modifiche fatte. In più incorpora tutti i font: i font standard non incorporati (Helvetica/Arial, Times, Courier) vengono sostituiti dagli equivalenti Liberation, con le stesse metriche.
- Aggiunge il profilo colore sRGB e i metadati XMP. Rende i moduli parte della pagina. Toglie JavaScript, allegati e azioni non ammesse.
- Alla fine mostra l'elenco di cosa è stato cambiato. Se un documento non si può convertire (ad esempio un font simbolico o asiatico non incorporato), lo dice e non crea un file non conforme.
- La conformità è verificata a ogni modifica del codice con [veraPDF](https://verapdf.org), il validatore di riferimento ([.github/workflows/pdfa.yml](.github/workflows/pdfa.yml)).

Al salvataggio testi, disegni, firme e valori dei moduli vengono scritti stabilmente nel contenuto del PDF.

## Scorciatoie

| Tasto | Azione |
|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Maiusc+S | Apri / Salva / Salva con nome |
| Ctrl+Z / Ctrl+Y | Annulla / Ripeti |
| T, E, H, P, R, W | Testo, Modifica testo, Evidenzia, Penna, Rettangolo, Bianchetto |
| Esc | Torna a Seleziona |
| Canc | Elimina l'oggetto selezionato |
| Doppio clic su un testo | Modificalo |

Si può anche trascinare un PDF sulla finestra o aprirlo con "Apri con → CartiglioPDF".

## Limiti noti

- La "modifica testo" copre il testo originale con un riquadro bianco e scrive il nuovo testo con un font standard: su sfondi colorati o font particolari la differenza può vedersi.
- I font Liberation non coprono le scritture asiatiche, l'arabo e l'ebraico.
- La copia PDF/A incorpora interi i font sostitutivi, quindi pesa qualche centinaio di KB in più.
- La firma è grafica (immagine). Non è una firma digitale qualificata con certificato (PAdES/CAdES).
- Nei PDF protetti da password si può solo leggere e stampare.

## Sviluppo

Prerequisiti: Node 22+, Rust e i [prerequisiti di Tauri](https://v2.tauri.app/start/prerequisites/) per il proprio sistema (su Windows basta WebView2, già incluso in Windows 10/11).

```powershell
npm install
npm run tauri dev      # app in sviluppo
npm run tauri build    # release
```

### Versioni e release

Ogni modifica pubblicata ha la sua versione:

- **nuove funzioni**: `npm run release -- minor` (0.1.x → 0.2.0)
- **correzioni e piccole modifiche**: `npm run release -- patch` (0.1.4 → 0.1.5)

Lo script ([scripts/release.mjs](scripts/release.mjs)) aggiorna la versione in `package.json`, `tauri.conf.json` e `Cargo.toml`, fa il commit, crea il tag `vX.Y.Z` e lo invia. Il tag avvia GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)), che compila gli installer per Windows, macOS e Linux in una release in bozza, da pubblicare a mano.

Test PDF/A in locale: `npm run test:pdfa` scrive in `test-out/pdfa/` i file convertiti, da controllare con veraPDF.

Output della build locale su Windows:
- `src-tauri/target/release/cartigliopdf.exe`: eseguibile unico e portatile, non richiede installazione
- `src-tauri/target/release/bundle/nsis/CartiglioPDF_x.y.z_x64-setup.exe`: installer

Per provare l'interfaccia nel browser: `npm run dev`, poi `http://localhost:1430/?file=/testdata/sample.pdf` (genera il file di prova con `node scripts/make-sample.mjs`).

## Architettura

- `src-tauri/`: Rust/Tauri 2, gestisce la finestra e la lettura/scrittura dei file. Il salvataggio passa da un file temporaneo e un rename atomico.
- `src/viewer.ts`: pdf.js (visualizzazione, testo, moduli, ricerca)
- `src/layer.ts`: livello degli oggetti aggiunti (creazione, selezione, spostamento, modifica)
- `src/flatten.ts`: scrittura degli oggetti nel PDF con pdf-lib
- `src/pdfa.ts`: conversione PDF/A-2b; `src/icc.ts` genera il profilo sRGB; `src/fonts.ts` gestisce i font Liberation (`public/fonts`)
- `src/signature.ts`: finestra della firma
- `src/main.ts`: file, pagine, miniature, stampa, scorciatoie

Licenza: MIT (vedi [LICENSE](LICENSE)). Licenze di terze parti: pdf.js (Apache-2.0), pdf-lib e fontkit (MIT), Tauri (MIT/Apache-2.0), font Liberation (SIL OFL 1.1, vedi [public/fonts](public/fonts/LICENSE-Liberation-OFL.txt)), profilo CMYK CGATS001 di pdf.js (CC0).
