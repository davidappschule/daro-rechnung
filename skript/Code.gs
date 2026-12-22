/**
 * DaRo VT Rechnungen (Version 4)
 * Eigenes Skript für rechnung.darovt.de. Greift auf die Tabelle "Daro_Events_Inventar" zu,
 * ändert dort aber nur die eigenen Blätter: Einstellungen, Preise, Pakete, Belege, Ausgaben.
 * Das Inventar-Skript bleibt unberührt.
 *
 * Das PDF wird in der App gebaut (feste Maße nach DIN 5008) und hier nur im Drive abgelegt.
 *
 * Neu in Version 4: Zahlungsziel pro Rechnung, Angebote ablehnen, einzelne Testbelege löschen, Blatt "Ausgaben"
 * für die Steuer, Einstellungen "paketStunden" und "abWoche", Sperre nach 10 falschen Passwörtern.
 *
 * Nach jeder Änderung: Bereitstellen > Bereitstellungen verwalten > Stift > Neue Version > Bereitstellen.
 */

var VERSION = 4;
var SHEET_ID = "1MT2fzGVu5EXpRuG7mFmHTWEOclYzt4FhEy6YKvg_b88";
var ORDNER_NAME = "DaRo VT Belege";
var TOKEN_TAGE = 180;
var STEUERNR_PLATZHALTER = "123/4567/8901";

var KOPF_BELEGE = ["Nummer", "Typ", "Datum", "Leistung von", "Leistung bis", "Kunde", "Anschrift", "Art",
  "Betrag €", "Zahlung", "Status", "Bezug", "PDF", "Positionen (nicht ändern)", "Daten (nicht ändern)", "Erstellt"];
var KOPF_PREISE = ["Typ", "Schlüssel", "Bezeichnung", "Tagespreis €", "Notiz"];
var KOPF_PAKETE = ["Name", "Beschreibung", "Preis €", "Notiz"];

var KOPF_AUSGABEN = ["ID", "Bezahlt am", "Was", "Art", "Betrag €", "Eingetragen"];

var STANDARD = [
  ["name", "David Rottschäfer", "Voller Name, muss auf jede Rechnung"],
  ["firma", "DaRo VT", "Auftrittsname"],
  ["zusatz", "Veranstaltungstechnik", "Unterzeile"],
  ["strasse", "Tulpenstraße 78", ""],
  ["ort", "53347 Alfter", ""],
  ["telefon", "0151 56023181", ""],
  ["email", "david.rottschaefer@gmail.com", ""],
  ["web", "darovt.de", ""],
  ["steuernr", STEUERNR_PLATZHALTER, "Steuernummer vom Finanzamt Sankt Augustin, Form 222/1234/5678. Nicht die Steuer-ID!"],
  ["iban", "", "Nur nötig, wenn Kunden überweisen"],
  ["bic", "", ""],
  ["bank", "", ""],
  ["zahlungsziel", 14, "Tage bei Überweisung"],
  ["angebotGueltig", 14, "Tage"],
  ["stundensatz", 25, "€ pro Stunde Arbeitszeit"],
  ["kmPreis", 0.30, "€ pro gefahrenem km (hin und zurück wird automatisch gerechnet)"],
  ["folgetag", 50, "Prozent vom Tagespreis ab dem 2. Miettag"],
  ["abWoche", 40, "Prozent vom Tagespreis ab dem 7. Miettag"],
  ["paketStunden", 8, "Arbeitsstunden pro Abend, die im Paket enthalten sind"],
  ["ordnerId", "", "Wird automatisch gesetzt"]
];

/* ---------- Web-App ---------- */

function doGet() { return out_({ ok: true, app: "DaRo VT Rechnungen", version: VERSION }); }

function doPost(e) {
  var b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return out_({ error: "Ungültige Anfrage" }); }
  try { return out_(handle_(b)); } catch (x) { return out_({ error: String(x && x.message || x) }); }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(b) {
  var P = PropertiesService.getScriptProperties();
  if (b.status === true) return { ok: true, hasPw: !!P.getProperty("pw"), version: VERSION };
  if (b.login) return login_(P, String(b.password || ""));
  if (!tokenOk_(P, b.token)) return { error: "login" };
  if (b.logout) { P.deleteProperty("t_" + b.token); return { ok: true }; }
  if (P.getProperty("setup") !== String(VERSION)) { mitSperre_(einrichten_); P.setProperty("setup", String(VERSION)); }
  if (b.read) return lesen_();
  if (b.save) return mitSperre_(function () { return beleg_(b.save); });
  if (b.pdf) return mitSperre_(function () { return pdfSpeichern_(b.pdf); });
  if (b.paid) return mitSperre_(function () { return bezahlt_(b.paid); });
  if (b.storno) return mitSperre_(function () { return storno_(b.storno); });
  if (b.settings) return mitSperre_(function () { return einstellungenSpeichern_(b.settings); });
  if (b.prices) return mitSperre_(function () { return preiseSpeichern_(b.prices); });
  if (b.pakete) return mitSperre_(function () { return paketeSpeichern_(b.pakete); });
  if (b.status) return mitSperre_(function () { return angebotStatus_(b.status); });
  if (b.del) return mitSperre_(function () { return testLoeschen_(b.del); });
  if (b.ausgabe) return mitSperre_(function () { return ausgabe_(b.ausgabe); });
  if (b.reset) return mitSperre_(function () { return testReset_(P, b.reset); });
  if (b.live) return mitSperre_(function () { return echtStarten_(P); });
  return { error: "Unbekannte Aktion. Ist die neue Version bereitgestellt?" };
}

function mitSperre_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- Login ---------- */

function hash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (x) { return ("0" + (x & 255).toString(16)).slice(-2); }).join("");
}

function login_(P, pw) {
  if (pw.length < 6) return { error: "Mindestens 6 Zeichen" };
  // Raten bremsen: nach 10 falschen Versuchen 10 Minuten Pause. Gezählt wird vor der Prüfung.
  var cache = CacheService.getScriptCache(), n = mitSperre_(function () {
    var v = Number(cache.get("fehl")) || 0; if (v < 10) cache.put("fehl", String(v + 1), 600); return v;
  });
  if (n >= 10) return { error: "Zu viele Versuche. In 10 Minuten nochmal." };
  var stored = P.getProperty("pw");
  if (!stored) {
    var salt = Utilities.getUuid();
    P.setProperty("pw", salt + ":" + hash_(salt + pw));
  } else {
    var p = stored.split(":");
    if (hash_(p[0] + pw) !== p[1]) { Utilities.sleep(800); return { error: "Passwort falsch" }; }
  }
  cache.remove("fehl");
  aufraeumen_(P);
  var t = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").slice(0, 40);
  P.setProperty("t_" + t, String(Date.now() + TOKEN_TAGE * 864e5));
  if (P.getProperty("setup") !== String(VERSION)) { mitSperre_(einrichten_); P.setProperty("setup", String(VERSION)); }
  return { ok: true, token: t, data: lesen_() };
}

function tokenOk_(P, t) {
  if (!t || !/^[a-f0-9]{40}$/.test(t)) return false;
  var v = P.getProperty("t_" + t);
  return !!v && Number(v) > Date.now();
}

function aufraeumen_(P) {
  var all = P.getProperties(), now = Date.now();
  Object.keys(all).forEach(function (k) { if (k.indexOf("t_") === 0 && Number(all[k]) < now) P.deleteProperty(k); });
}

/** Im Editor ausführen, um das Passwort zurückzusetzen. Danach gilt das nächste Login-Passwort. */
function passwortZuruecksetzen() {
  var P = PropertiesService.getScriptProperties(), all = P.getProperties();
  Object.keys(all).forEach(function (k) { if (k === "pw" || k.indexOf("t_") === 0) P.deleteProperty(k); });
  Logger.log("Passwort gelöscht. Das nächste Passwort beim Anmelden wird das neue.");
}

/* ---------- Tabelle ---------- */

function ss_() { return SpreadsheetApp.openById(SHEET_ID); }

function blatt_(ss, name, kopf) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, kopf.length).setValues([kopf]).setFontWeight("bold");
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Im Editor einmal ausführen (oder passiert automatisch beim ersten Login). */
function einrichten() { mitSperre_(einrichten_); Logger.log("Fertig."); }

function einrichten_() {
  var ss = ss_();
  var se = blatt_(ss, "Einstellungen", ["Schlüssel", "Wert", "Hinweis"]);
  var vorhanden = {};
  if (se.getLastRow() > 1) se.getRange(2, 1, se.getLastRow() - 1, 1).getValues().forEach(function (r) { vorhanden[r[0]] = 1; });
  STANDARD.forEach(function (r) { if (!vorhanden[r[0]]) se.appendRow(r); });

  var pk = blatt_(ss, "Pakete", KOPF_PAKETE);
  if (pk.getLastRow() < 2) {
    pk.appendRow(["Komplett", "Ganze Ton- und Lichttechnik für einen Abend, inkl. Aufbau, Betreuung und Abbau", 0, "Preis eintragen"]);
    pk.appendRow(["Halb", "Kleine Ton- und Lichttechnik für einen Abend, inkl. Aufbau, Betreuung und Abbau", 0, "Preis eintragen"]);
  }

  var be = blatt_(ss, "Belege", KOPF_BELEGE);
  if (be.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) {
    be.protect().setDescription("Belege nur über die Rechnungs-App ändern (GoBD)").setWarningOnly(true);
  }

  blatt_(ss, "Preise", KOPF_PREISE);
  blatt_(ss, "Ausgaben", KOPF_AUSGABEN);
  preiseAbgleichen_(ss);
  ordner_();
}

function einstellungen_(ss) {
  var se = ss.getSheetByName("Einstellungen"), o = {};
  if (se && se.getLastRow() > 1) se.getRange(2, 1, se.getLastRow() - 1, 2).getValues().forEach(function (r) { if (r[0]) o[r[0]] = r[1]; });
  return o;
}

/** Steuernummer im Länderformat (z. B. 222/1234/5678) oder 13-stellig (ELSTER). */
function steuernrOk_(s) {
  s = String(s || "").trim();
  if (!s || s === STEUERNR_PLATZHALTER) return false;
  return /^\d{2,3}\/\d{3,4}\/\d{4,5}$/.test(s) || /^\d{13}$/.test(s);
}

function zeilen_(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
}

function teile_(ss) {
  return zeilen_(ss.getSheetByName("Einzelliste"))
    .filter(function (r) { return r[0] !== "" && !isNaN(Number(r[0])); })
    .map(function (r) {
      return { id: Number(r[0]), kat: String(r[1] || ""), bez: String(r[2] || ""), her: String(r[3] || ""), mod: String(r[4] || ""), zust: String(r[8] || "") };
    });
}

/** Kits aus dem Blatt "Kits" lesen. Spalten werden über die Überschriften gefunden (ID, Name, Inhalt). */
function kits_(ss) {
  var sh = ss.getSheetByName("Kits");
  if (!sh || sh.getLastRow() < 2) return [];
  var kopf = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).toLowerCase().trim(); });
  var iId = kopf.indexOf("id");
  var iName = -1, iInhalt = -1;
  kopf.forEach(function (h, i) {
    if (iName < 0 && i !== iId && /name|bezeichnung/.test(h)) iName = i;
    if (iInhalt < 0 && /inhalt/.test(h)) iInhalt = i;
  });
  if (iName < 0) iName = iId === 0 ? 1 : 0;
  return zeilen_(sh).filter(function (r) { return r[iName]; }).map(function (r) {
    var name = String(r[iName]);
    return { key: iId >= 0 && r[iId] !== "" ? String(r[iId]) : name, name: name, inhalt: iInhalt >= 0 ? String(r[iInhalt] || "") : "" };
  });
}

/** Nur große Geräte bekommen einen Tagespreis. Kabel, Netzteile, Stative und Kleinkram gehen mit dem Gerät mit. */
function mietbar_(t) {
  var b = t.bez || "";
  if (/^Traversen Starter/.test(b)) return true;
  if (["Ton", "Licht und Effekte", "Nebel", "DJ"].indexOf(t.kat) < 0) return false;
  return !/Netzteil|Funkempfänger|Auslöser|fluid|Funk-DMX|Stativ|Distanzstange|Interface|Booster|Splitter/i.test(b);
}

/** Preise-Blatt aufräumen und ergänzen: Kits und große Geräte rein, Kleinkram ohne Preis und gelöschte Teile raus. Eingetragene Preise bleiben. */
function preiseAbgleichen_(ss, teile, kits) {
  var sh = ss.getSheetByName("Preise"), da = {}, ok = {};
  teile = teile || teile_(ss); kits = kits || kits_(ss);
  teile.forEach(function (t) { if (mietbar_(t)) ok[t.id] = 1; });
  var rows = zeilen_(sh);
  var keep = rows.filter(function (r) { return !(r[0] === "Teil" && !ok[Number(r[1])] && (r[3] === "" || r[3] === null)); });
  if (keep.length !== rows.length) {
    sh.getRange(2, 1, rows.length, sh.getLastColumn()).clearContent();
    if (keep.length) sh.getRange(2, 1, keep.length, keep[0].length).setValues(keep);
  }
  keep.forEach(function (r) { da[r[0] + "|" + r[1]] = 1; });
  var neu = [];
  kits.forEach(function (k) { if (!da["Kit|" + k.key]) neu.push(["Kit", k.key, k.name, "", ""]); });
  teile.forEach(function (t) { if (ok[t.id] && !da["Teil|" + t.id]) neu.push(["Teil", t.id, t.bez, "", ""]); });
  if (neu.length) sh.getRange(keep.length + 2, 1, neu.length, 5).setValues(neu);
}

function preise_(ss) {
  var o = {};
  zeilen_(ss.getSheetByName("Preise")).forEach(function (r) {
    if (r[3] !== "" && r[3] !== null && !isNaN(Number(r[3]))) o[r[0] + "|" + r[1]] = Number(r[3]);
  });
  return o;
}

function pakete_(ss) {
  return zeilen_(ss.getSheetByName("Pakete")).filter(function (r) { return r[0]; })
    .map(function (r) { return { name: String(r[0]), text: String(r[1] || ""), preis: Number(r[2]) || 0 }; });
}

/** Alle Belege. "row" ist die echte Zeilennummer im Blatt, auch wenn Leerzeilen dazwischen sind. */
function belege_(ss) {
  return zeilen_(ss.getSheetByName("Belege")).map(function (r, i) {
    if (!r[0]) return null;
    var pos = [], d = {};
    try { pos = JSON.parse(r[13] || "[]"); } catch (x) {}
    try { d = JSON.parse(r[14] || "{}"); } catch (x) {}
    return {
      row: i + 2, nr: String(r[0]), typ: String(r[1]), datum: iso_(r[2]), von: iso_(r[3]), bis: iso_(r[4]),
      kunde: String(r[5]), anschrift: String(r[6]), art: String(r[7]), betrag: Number(r[8]) || 0,
      zahlung: String(r[9]), status: String(r[10]), bezug: String(r[11]), pdf: String(r[12]), pos: pos, d: d
    };
  }).filter(function (b) { return b; });
}

function iso_(v) {
  if (Object.prototype.toString.call(v) === "[object Date]") return Utilities.formatDate(v, "Europe/Berlin", "yyyy-MM-dd");
  return String(v || "");
}

function lesen_() {
  var ss = ss_(), teile = teile_(ss), kits = kits_(ss), set = einstellungen_(ss);
  preiseAbgleichen_(ss, teile, kits);
  return {
    ok: true, version: VERSION, settings: set, steuernrOk: steuernrOk_(set.steuernr), teile: teile, kits: kits,
    preise: preise_(ss), pakete: pakete_(ss), belege: belege_(ss), ausgaben: ausgaben_(ss), platzhalter: STEUERNR_PLATZHALTER,
    echt: PropertiesService.getScriptProperties().getProperty("echt") || ""
  };
}

/* ---------- Speichern: Einstellungen, Preise, Pakete ---------- */

var ERLAUBT = ["name", "firma", "zusatz", "strasse", "ort", "telefon", "email", "web", "steuernr", "iban", "bic", "bank",
  "zahlungsziel", "angebotGueltig", "stundensatz", "kmPreis", "folgetag", "abWoche", "paketStunden"];

function einstellungenSpeichern_(neu) {
  var se = ss_().getSheetByName("Einstellungen");
  var werte = se.getRange(2, 1, se.getLastRow() - 1, 2).getValues();
  werte.forEach(function (r, i) {
    if (ERLAUBT.indexOf(r[0]) >= 0 && Object.prototype.hasOwnProperty.call(neu, r[0])) {
      var v = neu[r[0]];
      // Als Text speichern, damit Google aus 222/1234/5678 kein Datum oder keine Rechnung macht
      se.getRange(i + 2, 2).setValue(typeof v === "number" ? v : String(v).trim() === "" ? "" : "'" + String(v).trim());
    }
  });
  return lesen_();
}

function preiseSpeichern_(liste) {
  var sh = ss_().getSheetByName("Preise"), rows = zeilen_(sh), idx = {};
  rows.forEach(function (r, i) { idx[r[0] + "|" + r[1]] = i + 2; });
  liste.forEach(function (p) {
    var k = p.typ + "|" + p.key, wert = p.preis === "" || p.preis == null ? "" : Number(p.preis);
    if (wert !== "" && (isNaN(wert) || wert < 0)) return;
    if (idx[k]) sh.getRange(idx[k], 4).setValue(wert);
    else sh.appendRow([p.typ, p.key, p.bez || "", wert, ""]);
  });
  return lesen_();
}

function paketeSpeichern_(liste) {
  var sh = ss_().getSheetByName("Pakete");
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 4).clearContent();
  var rows = liste.filter(function (p) { return p.name; }).map(function (p) { return [String(p.name), String(p.text || ""), Math.max(0, Number(p.preis) || 0), ""]; });
  if (rows.length) sh.getRange(2, 1, rows.length, 4).setValues(rows);
  return lesen_();
}

/* ---------- Belege ---------- */

var PREFIX = { Angebot: "AN", Rechnung: "RE", Storno: "ST" };

function naechsteNr_(sh, typ, jahr) {
  var pre = PREFIX[typ] + "-" + jahr + "-", max = 0;
  zeilen_(sh).forEach(function (r) {
    var n = String(r[0]);
    if (n.indexOf(pre) === 0) max = Math.max(max, Number(n.slice(pre.length)) || 0);
  });
  return pre + ("00" + (max + 1)).slice(-3);
}

function runden_(x) { return Math.round(x * 100) / 100; }

function summe_(pos) {
  return runden_(pos.reduce(function (s, p) { return s + runden_(Number(p.menge) * Number(p.preis)); }, 0));
}

function heute_() { return Utilities.formatDate(new Date(), "Europe/Berlin", "yyyy-MM-dd"); }

function istDatum_(s) {
  s = String(s || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var d = new Date(s + "T12:00:00");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

function schnappschuss_(set) {
  var o = {};
  ["name", "firma", "zusatz", "strasse", "ort", "telefon", "email", "web", "steuernr", "iban", "bic", "bank", "zahlungsziel"].forEach(function (k) {
    o[k] = set[k] == null ? "" : set[k];
  });
  return o;
}

/**
 * Neuen Beleg anlegen (Angebot oder Rechnung). Belege werden nie überschrieben.
 * s = { typ, art, kunde, anschrift, von, bis, pos:[{text,detail,menge,einheit,preis}], notiz,
 *       zahlung:{art:"bar"|"ueberweisung"|"erhalten", datum}, bezug, uid, entwurf }
 * Antwort enthält den fertigen Beleg; das PDF baut die App und schickt es mit "pdf" zurück.
 */
function beleg_(s) {
  if (s.typ !== "Angebot" && s.typ !== "Rechnung") throw new Error("Typ fehlt");
  var ss = ss_(), set = einstellungen_(ss), sh = ss.getSheetByName("Belege");
  if (s.typ === "Rechnung" && !steuernrOk_(set.steuernr)) {
    throw new Error("Bitte zuerst die echte Steuernummer in den Einstellungen eintragen (Form 222/1234/5678).");
  }
  var kunde = String(s.kunde || "").trim(), anschrift = String(s.anschrift || "").trim();
  var pos = (s.pos || []).map(function (p) {
    return { text: String(p.text || "").trim(), detail: String(p.detail || ""), menge: Number(p.menge) || 0,
      einheit: String(p.einheit || ""), preis: runden_(Number(p.preis) || 0) };
  }).filter(function (p) { return p.text && p.menge; });
  if (!kunde) throw new Error("Kundenname fehlt");
  if (!pos.length) throw new Error("Keine Positionen");
  if (!istDatum_(s.von)) throw new Error("Datum der Leistung fehlt");
  var bis = istDatum_(s.bis) && s.bis > s.von ? s.bis : "";
  var betrag = summe_(pos);
  if (betrag < 0) throw new Error("Der Gesamtbetrag darf nicht negativ sein");
  if (s.typ === "Rechnung" && betrag > 250 && !anschrift) throw new Error("Ab 250 € muss die Anschrift des Kunden auf die Rechnung");

  // Doppelte Erstellung durch doppelten Klick verhindern
  if (s.uid) {
    var alt = belege_(ss).filter(function (b) { return b.d && b.d.uid === s.uid; })[0];
    if (alt) return { ok: true, nr: alt.nr, beleg: alt, data: lesen_() };
  }

  var datum = heute_(), jahr = datum.slice(0, 4), nr = naechsteNr_(sh, s.typ, jahr);
  // Zahlbar bis: Vorschlag oder Absprache aus der App, sonst das normale Zahlungsziel
  var faellig = istDatum_(s.faellig) && s.faellig >= datum ? s.faellig : plusTage_(datum, Number(set.zahlungsziel) || 14);
  var z = s.zahlung || {}, zText = "", status = "offen";
  if (z.datum && !istDatum_(z.datum)) z.datum = "";
  if (s.typ === "Angebot") {
    var e = s.entwurf || {};
    zText = e.zahlweise === "eigen" ? String(e.zahltext || "") : s.art === "Vermietung" ? "bei Abholung" : e.zahlweise === "nachher" ? "nach der Feier" :
      (Number(set.zahlungsziel) || 14) + " Tage nach der Rechnung, spätestens 7 Tage vor der Feier";
  } else if (z.art === "bar") {
    zText = "bar erhalten am " + de_(z.datum || datum); status = "bezahlt";
  } else if (z.art === "erhalten") {
    zText = "überwiesen, erhalten am " + de_(z.datum || datum); status = "bezahlt";
  } else {
    z.art = "ueberweisung";
    zText = "Überweisung bis " + de_(faellig);
  }
  var d = {
    uid: String(s.uid || ""), notiz: String(s.notiz || ""), zahlung: { art: z.art || "", datum: z.datum || "" },
    gueltig: s.typ === "Angebot" ? plusTage_(datum, Number(set.angebotGueltig) || 14) : "",
    faellig: s.typ === "Rechnung" && z.art === "ueberweisung" ? faellig : "",
    kontakt: String(s.kontakt || ""), entwurf: s.entwurf || null, set: schnappschuss_(set), test: !istEcht_()
  };
  sh.appendRow([nr, s.typ, datum, s.von, bis, kunde, anschrift, s.art || "", betrag, zText, status, s.bezug || "", "",
    JSON.stringify(pos), JSON.stringify(d), new Date()]);
  if (s.typ === "Rechnung" && s.bezug) statusSetzen_(ss, s.bezug, "angenommen", "AN-");
  var beleg = belege_(ss).filter(function (b) { return b.nr === nr; })[0];
  return { ok: true, nr: nr, beleg: beleg, data: lesen_() };
}

function statusSetzen_(ss, nr, status, nurPrefix) {
  if (nurPrefix && nr.indexOf(nurPrefix) !== 0) return;
  var sh = ss.getSheetByName("Belege");
  belege_(ss).forEach(function (b) { if (b.nr === nr) sh.getRange(b.row, 11).setValue(status); });
}

/** Angebot als abgelehnt markieren oder wieder öffnen. */
function angebotStatus_(p) {
  var ss = ss_(), b = belege_(ss).filter(function (x) { return x.nr === p.nr; })[0];
  if (!b || b.typ !== "Angebot") throw new Error("Angebot nicht gefunden");
  if (["offen", "abgelehnt"].indexOf(p.status) < 0) throw new Error("Unbekannter Status");
  if (b.status === "angenommen") throw new Error("Zu diesem Angebot gibt es schon eine Rechnung");
  statusSetzen_(ss, b.nr, p.status);
  return lesen_();
}

/** Einen einzelnen Testbeleg samt PDF löschen. Echte Belege lassen sich hier nie löschen. */
function testLoeschen_(nr) {
  var ss = ss_(), sh = ss.getSheetByName("Belege"), b = belege_(ss).filter(function (x) { return x.nr === nr; })[0];
  if (!b) throw new Error("Beleg nicht gefunden");
  if (!b.d || b.d.test !== true) throw new Error("Das ist kein Testbeleg");
  var m = /\/d\/([\w-]+)/.exec(b.pdf || "");
  if (m) { try { DriveApp.getFileById(m[1]).setTrashed(true); } catch (x) {} }
  sh.getRange(b.row, 1, 1, sh.getLastColumn()).clearContent();
  return lesen_();
}

/* ---------- Ausgaben (für die Steuer) ---------- */

function ausgaben_(ss) {
  return zeilen_(ss.getSheetByName("Ausgaben")).filter(function (r) { return r[0]; }).map(function (r) {
    return { id: String(r[0]), datum: iso_(r[1]), was: String(r[2]), kat: String(r[3]), betrag: Number(r[4]) || 0 };
  });
}

/** p = { neu: [{id, datum, was, kat, betrag}] } legt an oder ändert, { weg: id } löscht. */
function ausgabe_(p) {
  var ss = ss_(), sh = blatt_(ss, "Ausgaben", KOPF_AUSGABEN);
  var finde = function (id) { var z = 0; zeilen_(sh).forEach(function (r, i) { if (String(r[0]) === String(id)) z = i + 2; }); return z; };
  if (p.weg) { var w = finde(p.weg); if (w) sh.getRange(w, 1, 1, KOPF_AUSGABEN.length).clearContent(); return lesen_(); }
  (p.neu || []).forEach(function (x) {
    var betrag = runden_(Number(x.betrag) || 0);
    if (!x.id || !istDatum_(x.datum) || !(betrag > 0)) throw new Error("Ausgabe unvollständig");
    var text = function (v) { v = String(v || "").slice(0, 200); return /^[=+@-]/.test(v) ? "'" + v : v; };
    var zeile = [String(x.id), x.datum, text(x.was), text(x.kat), betrag, new Date()], da = finde(x.id);
    if (da) sh.getRange(da, 1, 1, zeile.length).setValues([zeile]); else sh.appendRow(zeile);
  });
  return lesen_();
}

/** Das in der App gebaute PDF im Drive ablegen. Ein vorhandenes PDF wird nie ersetzt. */
function pdfSpeichern_(p) {
  var ss = ss_(), sh = ss.getSheetByName("Belege");
  var b = belege_(ss).filter(function (x) { return x.nr === p.nr; })[0];
  if (!b) throw new Error("Beleg nicht gefunden");
  if (b.pdf) return { ok: true, pdf: b.pdf, data: lesen_() };
  var bytes = Utilities.base64Decode(String(p.b64 || ""));
  if (bytes.length < 500 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "%PDF") throw new Error("PDF ungültig");
  var name = (b.nr + " " + b.kunde.replace(/[^\wäöüÄÖÜß .-]/g, "").slice(0, 40)).replace(/[. ]+$/, "") + ".pdf";
  var file = jahresOrdner_(b.datum.slice(0, 4)).createFile(Utilities.newBlob(bytes, "application/pdf", name));
  sh.getRange(b.row, 13).setValue(file.getUrl());
  return { ok: true, pdf: file.getUrl(), data: lesen_() };
}

/** Zahlungseingang zu einer offenen Rechnung vermerken. Der Beleg selbst bleibt unverändert. */
function bezahlt_(p) {
  var ss = ss_(), sh = ss.getSheetByName("Belege");
  var b = belege_(ss).filter(function (x) { return x.nr === p.nr; })[0];
  if (!b) throw new Error("Rechnung nicht gefunden");
  if (b.typ !== "Rechnung" || b.status !== "offen") throw new Error("Rechnung ist nicht offen");
  var datum = istDatum_(p.datum) ? p.datum : heute_();
  sh.getRange(b.row, 10).setValue(b.zahlung + " | " + (p.art === "bar" ? "bar" : "überwiesen") + " erhalten am " + de_(datum));
  sh.getRange(b.row, 11).setValue("bezahlt");
  return { ok: true, data: lesen_() };
}

/** Stornorechnung zu einer Rechnung. Original bleibt erhalten und wird als storniert markiert. */
function storno_(p) {
  var ss = ss_(), sh = ss.getSheetByName("Belege"), set = einstellungen_(ss);
  var orig = belege_(ss).filter(function (b) { return b.nr === p.nr; })[0];
  if (!orig || orig.typ !== "Rechnung") throw new Error("Rechnung nicht gefunden");
  if (orig.status === "storniert") throw new Error("Schon storniert");
  var datum = heute_(), nr = naechsteNr_(sh, "Storno", datum.slice(0, 4));
  var pos = orig.pos.map(function (x) { return { text: x.text, detail: x.detail, menge: x.menge, einheit: x.einheit, preis: -x.preis }; });
  var d = { grund: String(p.grund || ""), origDatum: orig.datum, set: schnappschuss_(set), test: !istEcht_() };
  sh.appendRow([nr, "Storno", datum, orig.von, orig.bis, orig.kunde, orig.anschrift, orig.art, summe_(pos), "", "Storno", orig.nr, "",
    JSON.stringify(pos), JSON.stringify(d), new Date()]);
  sh.getRange(orig.row, 11).setValue("storniert");
  var beleg = belege_(ss).filter(function (b) { return b.nr === nr; })[0];
  return { ok: true, nr: nr, beleg: beleg, data: lesen_() };
}

/* ---------- Testphase ---------- */

function istEcht_() { return !!PropertiesService.getScriptProperties().getProperty("echt"); }

/** Löscht alle Belege und ihre PDFs. Nur in der Testphase möglich. */
function testReset_(P, bestaetigung) {
  if (P.getProperty("echt")) throw new Error("Echtbetrieb läuft. Belege können nicht mehr gelöscht werden.");
  if (bestaetigung !== "LÖSCHEN") throw new Error("Bestätigung fehlt");
  var ss = ss_(), sh = ss.getSheetByName("Belege");
  belege_(ss).forEach(function (b) {
    var m = /\/d\/([\w-]+)/.exec(b.pdf || "");
    if (m) { try { DriveApp.getFileById(m[1]).setTrashed(true); } catch (x) {} }
  });
  // Inhalte leeren statt Zeilen löschen: Google erlaubt nicht, alle Zeilen unter der Kopfzeile zu löschen
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getMaxColumns()).clearContent();
  return lesen_();
}

/** Ab jetzt zählen alle Belege. Löschen ist danach nicht mehr möglich. */
function echtStarten_(P) {
  if (!steuernrOk_(einstellungen_(ss_()).steuernr)) throw new Error("Erst die echte Steuernummer eintragen");
  P.setProperty("echt", Utilities.formatDate(new Date(), "Europe/Berlin", "yyyy-MM-dd"));
  return lesen_();
}

/* ---------- Drive ---------- */

function ordner_() {
  var P = PropertiesService.getScriptProperties(), id = P.getProperty("ordnerId"), f = null;
  if (id) { try { f = DriveApp.getFolderById(id); if (f.isTrashed()) f = null; } catch (x) { f = null; } }
  if (!f) {
    var it = DriveApp.getFoldersByName(ORDNER_NAME);
    f = it.hasNext() ? it.next() : DriveApp.createFolder(ORDNER_NAME);
    P.setProperty("ordnerId", f.getId());
    var se = ss_().getSheetByName("Einstellungen");
    if (se) zeilen_(se).forEach(function (r, i) { if (r[0] === "ordnerId") se.getRange(i + 2, 2).setValue(f.getId()); });
  }
  return f;
}

function jahresOrdner_(jahr) {
  var f = ordner_(), it = f.getFoldersByName(String(jahr));
  return it.hasNext() ? it.next() : f.createFolder(String(jahr));
}

/* ---------- Hilfen ---------- */

function de_(iso) {
  if (!iso) return "";
  var p = String(iso).split("-");
  return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : String(iso);
}

function plusTage_(iso, n) {
  var d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + n);
  return Utilities.formatDate(d, "Europe/Berlin", "yyyy-MM-dd");
}
