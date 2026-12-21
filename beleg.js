/* DaRo VT · Beleg-Layout nach DIN 5008 Form B
   Rechnet das Layout einmal in Millimetern aus und zeichnet es als PDF (jsPDF) oder als SVG (Vorschau).
   Braucht jspdf.min.js. */
(function (global) {
  "use strict";

  var GOLD = "#c48a1e", INK = "#1f1d1a", GREY = "#6f685d", LIGHT = "#e4dccf", FILL = "#f6f2ea", RED = "#b3261e";
  var L = 25, R = 190, PT = 0.3528; // Ränder in mm, 1 pt in mm

  // Nur Zeichen, die die PDF-Standardschrift kennt (WinAnsi). Alles andere wird ersetzt.
  var EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
  function clean(s) {
    s = String(s == null ? "" : s).replace(/[   ]/g, " ").replace(/\r/g, "");
    var o = "";
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i), ch = s[i];
      if (ch === "\n" || (c >= 32 && c <= 126) || (c >= 160 && c <= 255) || EXTRA.indexOf(ch) >= 0) o += ch;
      else if (c >= 0xd800 && c <= 0xdbff) i++; // Emoji und andere Sonderzeichen weglassen
      else if (c === 0x2009 || c === 0x2002 || c === 0x2003) o += " ";
    }
    return o;
  }
  function eur(x) {
    var n = Math.round((Number(x) || 0) * 100) / 100, neg = n < 0, p = Math.abs(n).toFixed(2).split(".");
    p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return (neg ? "-" : "") + p[0] + "," + p[1] + " €";
  }
  function zahl(x) { var n = Math.round(Number(x) * 100) / 100; return String(n).replace(".", ","); }
  function de(iso) { if (!iso) return ""; var p = String(iso).split("-"); return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : String(iso); }
  function plusTage(iso, n) {
    var d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n);
    var p = function (v) { return ("0" + v).slice(-2); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  var measurer = null;
  function doc() {
    if (!measurer) measurer = new global.jspdf.jsPDF({ unit: "mm", format: "a4" });
    return measurer;
  }
  function width(text, size, bold) {
    var d = doc(); d.setFont("helvetica", bold ? "bold" : "normal"); d.setFontSize(size);
    return d.getTextWidth(text);
  }
  function wrap(text, size, bold, maxW) {
    var out = [];
    clean(text).split("\n").forEach(function (para) {
      var words = para.split(/ +/), line = "";
      words.forEach(function (w) {
        var t = line ? line + " " + w : w;
        if (width(t, size, bold) <= maxW || !line) {
          // Ein einzelnes zu langes Wort hart umbrechen
          while (width(t, size, bold) > maxW && t.length > 1) {
            var cut = t.length - 1;
            while (cut > 1 && width(t.slice(0, cut), size, bold) > maxW) cut--;
            out.push(t.slice(0, cut)); t = t.slice(cut);
          }
          line = t;
        } else { out.push(line); line = w; }
      });
      out.push(line);
    });
    return out;
  }

  // Zahlungsbedingung auf dem Angebot: Standard, nach der Veranstaltung oder eigener Text
  function zahlText(b, ew, set) {
    if (ew.zahlweise === "eigen" && String(ew.zahltext || "").trim()) return String(ew.zahltext).trim();
    if (!ew.zahlweise) return b.art === "Vermietung" ? "Die Zahlung erfolgt bei Rückgabe der Technik, bar oder per Überweisung." : "Die Zahlung erfolgt nach der Veranstaltung, bar oder per Überweisung."; // Belege von vor dem 21.12.2026
    if (b.art === "Vermietung") return "Die Zahlung erfolgt bei Abholung der Technik, bar oder per Überweisung.";
    if (ew.zahlweise === "nachher") return "Die Zahlung erfolgt nach der Veranstaltung, bar oder per Überweisung.";
    return "Die Zahlung erfolgt innerhalb von " + (Number(set.zahlungsziel) || 14) + " Tagen nach Erhalt der Rechnung, spätestens 7 Tage vor der Veranstaltung.";
  }

  /** b = Beleg aus der App (nr, typ, datum, von, bis, kunde, anschrift, pos, betrag, bezug, d:{set, zahlung, notiz, gueltig, faellig, grund, origDatum, test})
      opts = { vorschau: true } für die Vorschau vor dem Erstellen */
  function layout(b, opts) {
    opts = opts || {};
    var set = (b.d && b.d.set) || {}, d = b.d || {};
    var ew = d.entwurf || {}, du = ew.anrede === "du" || d.anrede === "du";
    var faellig = ew.faellig || d.faellig || "";
    var pages = [], ops;
    var titel = b.typ === "Storno" ? "Stornorechnung" : b.typ;
    var nrText = b.nr || "wird beim Erstellen vergeben";

    function T(x, y, s, size, o) { o = o || {}; ops.push({ t: "text", x: x, y: y, s: clean(s), size: size, bold: !!o.bold, color: o.color || INK, align: o.align || "left" }); }
    function Ln(x1, y1, x2, y2, w, color) { ops.push({ t: "line", x1: x1, y1: y1, x2: x2, y2: y2, w: w || 0.2, color: color || LIGHT }); }
    function Rect(x, y, w, h, fill, stroke) { ops.push({ t: "rect", x: x, y: y, w: w, h: h, fill: fill || null, stroke: stroke || null }); }

    function logo(x, y, size, lang) { // rechtsbündig bis x. lang = "Veranstaltungstechnik" steht darunter, dann ohne "VT" (wäre doppelt)
      var w1 = width("Da", size, true), w2 = width("Ro", size, true), w3 = lang ? 0 : width(" VT", size, true);
      var x0 = x - (w1 + w2 + w3);
      T(x0, y, "Da", size, { bold: true });
      T(x0 + w1, y, "Ro", size, { bold: true, color: GOLD });
      if (!lang) T(x0 + w1 + w2, y, " VT", size, { bold: true });
    }

    function neueSeite() {
      ops = []; pages.push(ops);
      // Falz- und Lochmarken
      Ln(4, 105, 8, 105, 0.2, "#9a9488"); Ln(4, 210, 8, 210, 0.2, "#9a9488"); Ln(4, 148.5, 10, 148.5, 0.2, "#9a9488");
      rand();
      fuss();
    }

    // Schriftzug hochkant am rechten Rand, hellgrau, von unten nach oben über die ganze Seite
    function rand() {
      var t = "DaRo VERANSTALTUNGSTECHNIK", von = 283, bis = 14, hoehe = von - bis;
      var g = 54; g = g * hoehe / width(t, g, true);
      ops.push({ t: "text", x: 207, y: von, s: t, size: g, bold: true, color: "#e9e6e1", align: "left", winkel: 90 });
    }

    function fuss() {
      var y = 275;
      Ln(L, y, R, y, 0.2, LIGHT);
      var s = 7.2, lh = 3.3, y0 = y + 4.2;
      var c1 = [set.name, [/^Veranstaltungstechnik/.test(set.zusatz || "") ? String(set.firma || "").replace(/ VT$/, "") : set.firma, set.zusatz].filter(Boolean).join(" "), set.strasse, set.ort];
      var c2 = ["Telefon " + (set.telefon || ""), set.email, set.web];
      var c3 = ["Steuernummer", set.steuernr || "", "Kleinunternehmer § 19 UStG"];
      var c4 = set.iban ? ["IBAN " + set.iban, set.bic ? "BIC " + set.bic : "", set.bank || "", "Inhaber " + (set.name || "")] : [];
      [[L, c1], [69, c2], [109, c3], [145, c4]].forEach(function (col) {
        col[1].filter(function (v) { return v; }).forEach(function (v, i) { T(col[0], y0 + i * lh, v, s, { color: GREY }); });
      });
    }

    neueSeite();

    // ---------- Kopf ----------
    logo(R, 27, 24, true);
    T(R, 32.5, set.zusatz || "Veranstaltungstechnik", 9, { color: GREY, align: "right" });

    // Rücksendeangabe und Anschrift (Anschriftfeld 20 mm von links, 45 mm von oben)
    var abs = [set.name, set.strasse, set.ort].filter(Boolean).join(" · ");
    T(L, 58.5, abs, 7, { color: GREY });
    Ln(L, 59.8, 105, 59.8, 0.15, "#b9b2a6");
    var adr = [b.kunde].concat(String(b.anschrift || "").split("\n")).filter(function (x) { return String(x).trim(); });
    var adrZeilen = [];
    adr.forEach(function (z) { adrZeilen = adrZeilen.concat(wrap(z, 10, false, 80)); });
    adrZeilen.slice(0, 6).forEach(function (z, i) { T(L, 65 + i * 4.6, z, 10); });

    // Informationsblock (125 mm von links, ab 50 mm)
    var info = [];
    info.push([titel === "Angebot" ? "Angebots-Nr." : (b.typ === "Storno" ? "Storno-Nr." : "Rechnungs-Nr."), nrText]);
    info.push([b.typ === "Angebot" ? "Datum" : "Rechnungsdatum", de(b.datum)]);
    if (b.typ !== "Storno") info.push([b.bis && b.bis !== b.von ? "Leistungszeitraum" : "Leistungsdatum", de(b.von) + (b.bis && b.bis !== b.von ? " bis " + de(b.bis) : "")]);
    if (b.typ === "Angebot" && d.gueltig) info.push(["Gültig bis", de(d.gueltig)]);
    if (b.typ === "Rechnung" && faellig && !/^(bar|erhalten)$/.test((d.zahlung || {}).art)) info.push(["Fällig am", de(faellig)]);
    if (b.typ === "Storno") info.push(["Zu Rechnung", (b.bezug || "") + (d.origDatum ? " vom " + de(d.origDatum) : "")]);
    info.push(["", ""]);
    info.push(["Ansprechpartner", set.name]);
    info.push(["Telefon", set.telefon]);
    info.push(["E-Mail", set.email]);
    info.forEach(function (r, i) {
      if (!r[0]) return;
      var y = 54 + i * 4.5;
      T(125, y, r[0], 8.5, { color: GREY });
      T(R, y, r[1] || "", 8.5, { align: "right", bold: i < 2 });
    });

    // ---------- Titel ----------
    var y = 101;
    if (d.test || opts.vorschau) {
      var hinweis = opts.vorschau ? "VORSCHAU · noch nicht erstellt, Nummer wird vergeben" : "TESTBELEG · nicht gültig";
      var hw = width(hinweis, 8, true) + 6;
      Rect(L, y - 15, hw, 5.6, null, opts.vorschau ? GOLD : RED);
      T(L + 3, y - 11, hinweis, 8, { bold: true, color: opts.vorschau ? GOLD : RED });
    }
    T(L, y, titel + (b.nr ? " " + b.nr : ""), 15, { bold: true });
    y += 9;

    // Einleitung
    var vor;
    if (b.typ === "Angebot") vor = du ? "danke für deine Anfrage. Ich biete dir gerne folgende Leistungen an:" : "vielen Dank für Ihre Anfrage. Gerne biete ich Ihnen folgende Leistungen an:";
    else if (b.typ === "Rechnung") vor = du ? "danke für deinen Auftrag. Für meine Leistungen berechne ich dir:" : "vielen Dank für Ihren Auftrag. Für meine Leistungen berechne ich Ihnen:";
    else vor = "hiermit storniere ich die Rechnung " + (b.bezug || "") + (d.origDatum ? " vom " + de(d.origDatum) : "") + " vollständig." + (d.grund ? " Grund: " + d.grund : "");
    T(L, y, du && b.kunde ? "Hallo " + String(b.kunde).trim().slice(0, 60) + "," : "Guten Tag,", 10); y += 5;
    wrap(vor, 10, false, R - L).forEach(function (z) { T(L, y, z, 10); y += 5; });
    y += 4;

    // ---------- Positionen ----------
    var X = { pos: L + 1.5, text: L + 11, menge: 133, einheit: 135, preis: 166, ges: R - 1.5 };
    var textW = 84;
    function kopfzeile() {
      Rect(L, y - 4.6, R - L, 7, FILL, null);
      var s = 8, o = { bold: true, color: GREY };
      T(X.pos, y, "Pos.", s, o); T(X.text, y, "Beschreibung", s, o);
      T(X.menge, y, "Menge", s, { bold: true, color: GREY, align: "right" }); T(X.einheit, y, "Einheit", s, o);
      T(X.preis, y, "Einzelpreis", s, { bold: true, color: GREY, align: "right" }); T(X.ges, y, "Gesamt", s, { bold: true, color: GREY, align: "right" });
      y += 7.5;
    }
    function fortsetzung() {
      neueSeite();
      logo(R, 20, 13);
      T(L, 20, titel + (b.nr ? " " + b.nr : "") + " · Fortsetzung", 9, { color: GREY });
      y = 34;
      kopfzeile();
    }
    var UNTEN = 262;
    kopfzeile();
    (b.pos || []).forEach(function (p, i) {
      var tz = wrap(p.text, 9.5, true, textW), dz = p.detail ? wrap(p.detail, 8.3, false, textW) : [];
      var h = tz.length * 4.3 + dz.length * 3.8 + 2.6;
      if (y + h > UNTEN) fortsetzung();
      T(X.pos, y, String(i + 1), 9, { color: GREY });
      tz.forEach(function (z, k) { T(X.text, y + k * 4.3, z, 9.5, { bold: true }); });
      dz.forEach(function (z, k) { T(X.text, y + tz.length * 4.3 + k * 3.8 - 0.4, z, 8.3, { color: GREY }); });
      T(X.menge, y, zahl(p.menge), 9.5, { align: "right" });
      T(X.einheit, y, p.einheit || "", 9.5);
      T(X.preis, y, eur(p.preis), 9.5, { align: "right" });
      T(X.ges, y, eur(Math.round(p.menge * p.preis * 100) / 100), 9.5, { align: "right" });
      y += h;
      Ln(L, y - 3.2, R, y - 3.2, 0.15, LIGHT);
    });

    // ---------- Summe und Schluss ----------
    var schluss = [];
    schluss.push({ s: "Umsatzsteuerfreie Leistung gemäß § 19 Abs. 1 UStG (Kleinunternehmer). Es wird keine Umsatzsteuer berechnet.", size: 9 });
    var z = d.zahlung || {};
    if (b.typ === "Angebot") {
      schluss.push({ s: zahlText(b, ew, set) });
      schluss.push({ s: du ? "Ich freue mich auf deine Rückmeldung." : "Ich freue mich auf Ihre Rückmeldung." });
    } else if (b.typ === "Rechnung") {
      if (z.art === "bar") schluss.push({ s: "Betrag dankend in bar erhalten am " + de(z.datum || b.datum) + "." });
      else if (z.art === "erhalten") schluss.push({ s: "Betrag dankend per Überweisung erhalten am " + de(z.datum || b.datum) + "." });
      else {
        var bis = faellig || plusTage(b.datum, Number(set.zahlungsziel) || 14);
        schluss.push({ s: (du ? "Bitte überweise den Betrag bis zum " : "Bitte überweisen Sie den Betrag bis zum ") + de(bis) + (set.iban ? " auf das unten genannte Konto." : ".") });
        schluss.push({ s: "Verwendungszweck: " + (b.nr || "Rechnungsnummer") });
      }
    }
    if (d.notiz) schluss.push({ s: d.notiz });
    var schlussZeilen = [];
    schluss.forEach(function (e, i) {
      wrap(e.s, e.size || 10, false, R - L).forEach(function (zz) { schlussZeilen.push({ s: zz, size: e.size || 10 }); });
      if (i === 0) schlussZeilen.push({ s: "", size: 4 });
    });
    var hSumme = 12, hSchluss = schlussZeilen.length * 5 + 22;
    if (y + hSumme > UNTEN) fortsetzung();
    y += 1;
    Ln(118, y - 3.2, R, y - 3.2, 0.35, INK);
    T(120, y + 2, "Gesamtbetrag", 11, { bold: true });
    T(R - 1.5, y + 2, eur(b.betrag), 11, { bold: true, align: "right" });
    y += hSumme;
    if (y + hSchluss > UNTEN + 8) {
      neueSeite(); logo(R, 20, 13);
      T(L, 20, titel + (b.nr ? " " + b.nr : "") + " · Fortsetzung", 9, { color: GREY });
      y = 34;
    }
    schlussZeilen.forEach(function (e) { if (e.s) T(L, y, e.s, e.size, { color: e.size < 10 ? GREY : INK }); y += e.size < 5 ? 2 : 5; });
    y += 5;
    T(L, y, du ? "Viele Grüße" : "Mit freundlichen Grüßen", 10); y += 6;
    T(L, y, set.name || "", 10);

    // Seitenzahlen
    if (pages.length > 1) pages.forEach(function (p, i) {
      p.push({ t: "text", x: R, y: 292, s: "Seite " + (i + 1) + " von " + pages.length, size: 7.2, bold: false, color: GREY, align: "right" });
    });
    return { pages: pages, name: ((b.nr || "Vorschau") + " " + clean(b.kunde || "").replace(/[^\wäöüÄÖÜß .-]/g, "").slice(0, 40)).replace(/[. ]+$/, "") + ".pdf" };
  }

  function hex(c) { c = c.replace("#", ""); return [parseInt(c.substr(0, 2), 16), parseInt(c.substr(2, 2), 16), parseInt(c.substr(4, 2), 16)]; }

  function toPdf(lay, b) {
    var pdf = new global.jspdf.jsPDF({ unit: "mm", format: "a4", compress: true });
    var set = (b && b.d && b.d.set) || {};
    pdf.setProperties({ title: lay.name.replace(/\.pdf$/, ""), author: clean(set.name || ""), creator: "DaRo VT Rechnungen" });
    lay.pages.forEach(function (ops, pi) {
      if (pi > 0) pdf.addPage("a4");
      ops.forEach(function (o) {
        if (o.t === "text") {
          pdf.setFont("helvetica", o.bold ? "bold" : "normal"); pdf.setFontSize(o.size);
          var c = hex(o.color); pdf.setTextColor(c[0], c[1], c[2]);
          pdf.text(o.s, o.x, o.y, o.winkel ? { angle: o.winkel } : { align: o.align });
        } else if (o.t === "line") {
          var lc = hex(o.color); pdf.setDrawColor(lc[0], lc[1], lc[2]); pdf.setLineWidth(o.w);
          pdf.line(o.x1, o.y1, o.x2, o.y2);
        } else if (o.t === "rect") {
          var mode = "";
          if (o.fill) { var f = hex(o.fill); pdf.setFillColor(f[0], f[1], f[2]); mode += "F"; }
          if (o.stroke) { var s = hex(o.stroke); pdf.setDrawColor(s[0], s[1], s[2]); pdf.setLineWidth(0.3); mode += "D"; }
          pdf.rect(o.x, o.y, o.w, o.h, mode || "S");
        }
      });
    });
    return pdf;
  }

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  function toSvg(lay) {
    return lay.pages.map(function (ops) {
      var h = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297" role="img" aria-label="Belegseite" style="display:block;width:100%;height:auto;background:#fff">';
      ops.forEach(function (o) {
        if (o.t === "text") {
          var anchor = o.align === "right" ? "end" : o.align === "center" ? "middle" : "start";
          h += '<text x="' + o.x.toFixed(2) + '" y="' + o.y.toFixed(2) + '"' + (o.winkel ? ' transform="rotate(-' + o.winkel + " " + o.x.toFixed(2) + " " + o.y.toFixed(2) + ')"' : "") + ' font-family="Helvetica, Arial, sans-serif" font-size="' + (o.size * PT).toFixed(3) +
            '" font-weight="' + (o.bold ? 700 : 400) + '" fill="' + o.color + '" text-anchor="' + anchor + '" xml:space="preserve">' + esc(o.s) + "</text>";
        } else if (o.t === "line") {
          h += '<line x1="' + o.x1 + '" y1="' + o.y1 + '" x2="' + o.x2 + '" y2="' + o.y2 + '" stroke="' + o.color + '" stroke-width="' + o.w + '"/>';
        } else if (o.t === "rect") {
          h += '<rect x="' + o.x + '" y="' + o.y + '" width="' + o.w + '" height="' + o.h + '" fill="' + (o.fill || "none") + '"' + (o.stroke ? ' stroke="' + o.stroke + '" stroke-width="0.3"' : "") + "/>";
        }
      });
      return h + "</svg>";
    });
  }

  global.BelegPDF = {
    layout: layout,
    pdf: function (b, opts) { var l = layout(b, opts); return { doc: toPdf(l, b), name: l.name }; },
    svg: function (b, opts) { return toSvg(layout(b, opts)); },
    clean: clean
  };
})(window);
