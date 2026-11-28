/*
 * RoMa · Gastos — lector de Excel en el navegador, sin librerías.
 * Lee .xlsx (zip + XML), .xls (formato binario BIFF8) y .xls que en realidad son tablas HTML.
 * Devuelve { hojas: [{ nombre, valores }] } con valores = tabla de celdas (texto, número o fecha 'yyyy-mm-dd').
 * Si algo no se puede leer, intenta con SheetJS desde internet como respaldo.
 */
(function (G) {
  'use strict';

  const dec8 = new TextDecoder('utf-8'), dec16 = new TextDecoder('utf-16le'), decLat = new TextDecoder('windows-1252');

  /* ---------- fechas de Excel ---------- */
  function serialAFecha(n) {                      // número de serie de Excel (sistema 1900) → 'yyyy-mm-dd'
    const ms = Math.round((n - 25569) * 864e5);   // 25569 = 1970-01-01
    const d = new Date(ms);
    return d.toISOString().slice(0, 10);
  }
  const FMT_FECHA = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
  function esFormatoFecha(id, codigo) {
    if (FMT_FECHA.has(id)) return true;
    if (!codigo) return false;
    const c = codigo.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
    return /[dy]/i.test(c) || (/m/i.test(c) && !/[hs]/i.test(c) && /[\/\-.]/.test(c));
  }

  /* ---------- XLSX ---------- */
  async function inflar(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }
  async function leerZip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('zip dañado');
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const archivos = {};
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const metodo = dv.getUint16(p + 10, true), tam = dv.getUint32(p + 20, true);
      const ln = dv.getUint16(p + 28, true), le = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const nombre = dec8.decode(u8.subarray(p + 46, p + 46 + ln));
      archivos[nombre] = { metodo, tam, off };
      p += 46 + ln + le + lc;
    }
    return {
      nombres: Object.keys(archivos),
      async texto(nombre) {
        const a = archivos[nombre] || archivos[Object.keys(archivos).find(k => k.toLowerCase() === nombre.toLowerCase())];
        if (!a) return null;
        const ini = a.off + 30 + dv.getUint16(a.off + 26, true) + dv.getUint16(a.off + 28, true);
        const datos = u8.subarray(ini, ini + a.tam);
        return dec8.decode(a.metodo === 0 ? datos : await inflar(datos));
      },
    };
  }
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const xmlTexto = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ?
    String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] !== undefined ? ENT[e] : m));
  const attr = (tag, nombre) => { const m = tag.match(new RegExp('\\s' + nombre + '="([^"]*)"')); return m ? xmlTexto(m[1]) : null; };
  const textos = s => { let t = ''; s.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (_, x) => { t += x; }); return xmlTexto(t); };
  function colIdx(ref) { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; }

  async function leerXlsx(buf) {
    const z = await leerZip(buf);
    const wb = await z.texto('xl/workbook.xml');
    if (!wb) throw new Error('no es un libro de Excel');
    const rels = (await z.texto('xl/_rels/workbook.xml.rels')) || '';
    const destino = {};
    rels.replace(/<Relationship\b[^>]*>/g, t => { destino[attr(t, 'Id')] = attr(t, 'Target'); });
    const sst = [];
    const ss = await z.texto('xl/sharedStrings.xml');
    if (ss) ss.replace(/<si>([\s\S]*?)<\/si>/g, (_, x) => { sst.push(textos(x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''))); });
    // estilos: qué celdas son fechas
    const fechaXf = [];
    const st = await z.texto('xl/styles.xml');
    if (st) {
      const fmts = {};
      st.replace(/<numFmt\b[^>]*>/g, t => { fmts[attr(t, 'numFmtId')] = attr(t, 'formatCode'); });
      const xfs = (st.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/) || [''])[0];
      xfs.replace(/<xf\b[^>]*>/g, t => { const id = Number(attr(t, 'numFmtId') || 0); fechaXf.push(esFormatoFecha(id, fmts[id])); });
    }
    const hojas = [];
    const lista = [];
    wb.replace(/<sheet\b[^>]*>/g, t => lista.push({ nombre: attr(t, 'name'), rid: attr(t, 'r:id') }));
    for (const h of lista) {
      let ruta = destino[h.rid] || '';
      ruta = ruta.replace(/^\/?xl\//, '').replace(/^\//, '');
      const xml = await z.texto('xl/' + ruta);
      if (!xml) continue;
      const filas = [];
      const datos = (xml.match(/<sheetData\b[^>]*>([\s\S]*)<\/sheetData>/) || ['', ''])[1];
      let r = -1;
      datos.replace(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g, (m, at, cuerpo) => {
        const rr = at && attr(' ' + at, 'r'); r = rr ? Number(rr) - 1 : r + 1;
        const fila = [];
        let c = -1;
        (cuerpo || '').replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (mm, a, interior) => {
          const ref = attr(' ' + a, 'r'); c = ref ? colIdx(ref) : c + 1;
          const t = attr(' ' + a, 't'), s = Number(attr(' ' + a, 's') || 0);
          const v = interior ? (interior.match(/<v>([\s\S]*?)<\/v>/) || [])[1] : undefined;
          let val = '';
          if (t === 's') val = v !== undefined ? (sst[Number(v)] || '') : '';
          else if (t === 'inlineStr') val = textos(interior || '');
          else if (t === 'str' || t === 'e') val = v !== undefined ? xmlTexto(v) : '';
          else if (t === 'b') val = v === '1';
          else if (v !== undefined && v !== '') { const n = Number(v); val = fechaXf[s] ? serialAFecha(n) : n; }
          fila[c] = val;
        });
        for (let i = 0; i < fila.length; i++) if (fila[i] === undefined) fila[i] = '';
        filas[r] = fila;
      });
      hojas.push({ nombre: h.nombre, valores: rellenar(filas) });
    }
    return hojas;
  }

  /* ---------- XLS (BIFF8 dentro de un archivo compuesto) ---------- */
  function leerCompuesto(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    const tamSector = 1 << dv.getUint16(0x1E, true), tamMini = 1 << dv.getUint16(0x20, true);
    const sec = s => 512 + s * tamSector;
    const difat = [];
    for (let i = 0; i < 109; i++) { const s = dv.getInt32(0x4C + i * 4, true); if (s >= 0) difat.push(s); }
    let ds = dv.getInt32(0x44, true), nd = dv.getUint32(0x48, true);
    while (ds >= 0 && nd-- > 0) {
      const por = tamSector / 4 - 1;
      for (let i = 0; i < por; i++) { const s = dv.getInt32(sec(ds) + i * 4, true); if (s >= 0) difat.push(s); }
      ds = dv.getInt32(sec(ds) + por * 4, true);
    }
    const fat = [];
    difat.forEach(s => { for (let i = 0; i < tamSector / 4; i++) fat.push(dv.getInt32(sec(s) + i * 4, true)); });
    const cadena = (ini, tabla) => { const out = []; let s = ini, guard = 0; while (s >= 0 && guard++ < 1e6) { out.push(s); s = tabla[s]; } return out; };
    const leerCadena = (ini) => { const ss = cadena(ini, fat); const out = new Uint8Array(ss.length * tamSector); ss.forEach((s, i) => out.set(u8.subarray(sec(s), sec(s) + tamSector), i * tamSector)); return out; };
    const dir = leerCadena(dv.getInt32(0x30, true));
    const ddv = new DataView(dir.buffer);
    const entradas = [];
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const ln = ddv.getUint16(o + 64, true);
      if (!ln) continue;
      entradas.push({ nombre: dec16.decode(dir.subarray(o, o + ln - 2)), tipo: dir[o + 66], ini: ddv.getInt32(o + 116, true), tam: ddv.getUint32(o + 120, true) });
    }
    const raiz = entradas.find(e => e.tipo === 5);
    const corte = dv.getUint32(0x38, true);
    let mini = null, minifat = null;
    const flujo = (e) => {
      if (e.tam >= corte) return leerCadena(e.ini).subarray(0, e.tam);
      if (!mini) {
        mini = leerCadena(raiz.ini);
        const mf = dv.getInt32(0x3C, true); const b = mf >= 0 ? leerCadena(mf) : new Uint8Array(0); const bdv = new DataView(b.buffer);
        minifat = []; for (let i = 0; i + 4 <= b.length; i += 4) minifat.push(bdv.getInt32(i, true));
      }
      const ss = cadena(e.ini, minifat); const out = new Uint8Array(ss.length * tamMini);
      ss.forEach((s, i) => out.set(mini.subarray(s * tamMini, (s + 1) * tamMini), i * tamMini));
      return out.subarray(0, e.tam);
    };
    return { flujo: nombre => { const e = entradas.find(x => x.nombre.toLowerCase() === nombre.toLowerCase()); return e ? flujo(e) : null; } };
  }

  function leerXls(buf) {
    const cf = leerCompuesto(buf);
    const wb = cf.flujo('Workbook') || cf.flujo('Book');
    if (!wb) throw new Error('no encontré el libro dentro del .xls');
    const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
    // registros
    const regs = [];
    for (let p = 0; p + 4 <= wb.length;) {
      const tipo = dv.getUint16(p, true), len = dv.getUint16(p + 2, true);
      regs.push({ tipo, p: p + 4, len }); p += 4 + len;
    }
    const sst = [], formatos = {}, xfFecha = [], hojas = [];
    let biff8 = true;
    const u16 = (o) => dv.getUint16(o, true);
    const leerCad8 = (o, largoBytes) => {            // XLUnicodeString con largo de 1 o 2 bytes (sin CONTINUE)
      const cch = largoBytes === 1 ? wb[o] : u16(o); let q = o + largoBytes;
      if (!biff8) return { s: decLat.decode(wb.subarray(q, q + cch)), fin: q + cch };
      const fl = wb[q++]; let runs = 0, ext = 0;
      if (fl & 8) { runs = u16(q); q += 2; }
      if (fl & 4) { ext = dv.getUint32(q, true); q += 4; }
      const n = fl & 1 ? cch * 2 : cch;
      const s = fl & 1 ? dec16.decode(wb.subarray(q, q + n)) : decLat.decode(wb.subarray(q, q + n));
      return { s, fin: q + n + runs * 4 + ext };
    };
    let hojaAct = null;
    const fijar = (r, c, v) => { if (!hojaAct) return; (hojaAct.f[r] = hojaAct.f[r] || [])[c] = v; };
    const valNum = (xf, n) => xfFecha[xf] ? serialAFecha(n) : n;
    const rk = (o) => {
      const v = dv.getInt32(o, true); let n;
      if (v & 2) n = v >> 2; else { const b = new DataView(new ArrayBuffer(8)); b.setInt32(4, v & 0xFFFFFFFC, true); n = b.getFloat64(0, true); }
      return v & 1 ? n / 100 : n;
    };
    const hojasPorOffset = {};
    let pendienteFormula = null;
    for (let i = 0; i < regs.length; i++) {
      const { tipo, p, len } = regs[i];
      switch (tipo) {
        case 0x0809: {                                // BOF
          const ver = u16(p); biff8 = ver === 0x0600;
          const dt = u16(p + 2);
          if (dt === 0x10) { hojaAct = hojasPorOffset[p - 4] || { nombre: 'Hoja' + (hojas.length + 1), f: [] }; hojas.push(hojaAct); }
          break;
        }
        case 0x0085: {                                // BOUNDSHEET
          const off = dv.getUint32(p, true);
          const nombre = biff8 ? leerCad8(p + 6, 1).s : decLat.decode(wb.subarray(p + 7, p + 7 + wb[p + 6]));
          hojasPorOffset[off] = { nombre, f: [] };
          break;
        }
        case 0x041E: {                                // FORMAT
          const id = u16(p);
          formatos[id] = biff8 ? leerCad8(p + 2, 2).s : decLat.decode(wb.subarray(p + 3, p + 3 + wb[p + 2]));
          break;
        }
        case 0x00E0: { const f = u16(p + 2); xfFecha.push(esFormatoFecha(f, formatos[f])); break; }   // XF
        case 0x00FC: {                                // SST (+ CONTINUE)
          const trozos = [wb.subarray(p, p + len)];
          while (regs[i + 1] && regs[i + 1].tipo === 0x003C) { i++; trozos.push(wb.subarray(regs[i].p, regs[i].p + regs[i].len)); }
          leerSST(trozos, sst);
          break;
        }
        case 0x00FD: fijar(u16(p), u16(p + 2), sst[dv.getUint32(p + 6, true)] || ''); break;           // LABELSST
        case 0x0204: case 0x00D6: fijar(u16(p), u16(p + 2), biff8 ? leerCad8(p + 6, 2).s : decLat.decode(wb.subarray(p + 8, p + 8 + u16(p + 6)))); break; // LABEL
        case 0x0203: fijar(u16(p), u16(p + 2), valNum(u16(p + 4), dv.getFloat64(p + 6, true))); break; // NUMBER
        case 0x027E: fijar(u16(p), u16(p + 2), valNum(u16(p + 4), rk(p + 6))); break;                  // RK
        case 0x00BD: {                                // MULRK
          const r = u16(p), c1 = u16(p + 2), n = (len - 6) / 6;
          for (let k = 0; k < n; k++) fijar(r, c1 + k, valNum(u16(p + 4 + k * 6), rk(p + 6 + k * 6)));
          break;
        }
        case 0x0205: fijar(u16(p), u16(p + 2), wb[p + 7] ? '' : !!wb[p + 6]); break;                   // BOOLERR
        case 0x0006: {                                // FORMULA (valor ya calculado)
          const r = u16(p), c = u16(p + 2), xf = u16(p + 4);
          if (u16(p + 12) === 0xFFFF) { const t = wb[p + 6]; if (t === 0) pendienteFormula = { r, c }; else if (t === 1) fijar(r, c, !!wb[p + 8]); else fijar(r, c, ''); }
          else fijar(r, c, valNum(xf, dv.getFloat64(p + 6, true)));
          break;
        }
        case 0x0207: if (pendienteFormula) { fijar(pendienteFormula.r, pendienteFormula.c, biff8 ? leerCad8(p, 2).s : decLat.decode(wb.subarray(p + 2, p + 2 + u16(p)))); pendienteFormula = null; } break;
        case 0x000A: hojaAct = null; break;            // EOF
      }
    }
    return hojas.map(h => ({ nombre: h.nombre, valores: rellenar(h.f) }));
  }

  // Tabla de textos compartidos; un texto puede seguir en el registro CONTINUE siguiente
  function leerSST(trozos, sst) {
    let t = 0, p = 8;                                  // salta cstTotal y cstUnique
    const byte = () => { if (p >= trozos[t].length) { t++; p = 0; } return trozos[t][p++]; };
    const u16 = () => byte() | (byte() << 8);
    const u32 = () => (u16() | (u16() << 16)) >>> 0;
    const saltar = (n) => { while (n > 0) { if (p >= trozos[t].length) { t++; p = 0; if (t >= trozos.length) return; } const k = Math.min(n, trozos[t].length - p); p += k; n -= k; } };
    while (t < trozos.length) {
      if (p >= trozos[t].length) { t++; p = 0; if (t >= trozos.length) break; }
      const cch = u16(); let fl = byte(), runs = 0, ext = 0;
      if (fl & 8) runs = u16();
      if (fl & 4) ext = u32();
      let s = '', quedan = cch;
      while (quedan > 0) {
        if (p >= trozos[t].length) { t++; p = 0; if (t >= trozos.length) break; fl = trozos[t][p++]; }   // al cambiar de trozo se repite el indicador
        const ancho = fl & 1 ? 2 : 1;
        const n = Math.min(quedan, Math.floor((trozos[t].length - p) / ancho));
        const b = trozos[t].subarray(p, p + n * ancho);
        s += ancho === 2 ? dec16.decode(b) : decLat.decode(b);
        p += n * ancho; quedan -= n;
        if (n === 0 && quedan > 0) { t++; p = 0; if (t >= trozos.length) break; fl = trozos[t][p++]; }
      }
      sst.push(s);
      saltar(runs * 4 + ext);
    }
  }

  /* ---------- HTML (algunos bancos descargan un .xls que es una página) ---------- */
  function leerHtml(txt) {
    const hojas = [];
    (txt.match(/<table\b[\s\S]*?<\/table>/gi) || []).forEach((tabla, i) => {
      const filas = [];
      (tabla.match(/<tr\b[\s\S]*?<\/tr>/gi) || []).forEach(tr => {
        const fila = [];
        tr.replace(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi, (_, x) => { fila.push(xmlTexto(x.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')).trim()); });
        filas.push(fila);
      });
      hojas.push({ nombre: 'Tabla' + (i + 1), valores: rellenar(filas) });
    });
    return hojas;
  }

  function rellenar(filas) {
    let ancho = 0; for (let i = 0; i < filas.length; i++) ancho = Math.max(ancho, (filas[i] || []).length);   // filas puede tener huecos
    const out = [];
    for (let i = 0; i < filas.length; i++) { const f = filas[i] || []; const r = []; for (let j = 0; j < ancho; j++) r.push(f[j] === undefined || f[j] === null ? '' : f[j]); out.push(r); }
    return out;
  }

  /* ---------- respaldo: SheetJS desde internet ---------- */
  async function conSheetJS(buf) {
    const X = G.XLSX || await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const wb = X.read(new Uint8Array(buf), { type: 'array', cellDates: true });
    const f2 = n => String(n).padStart(2, '0');
    return wb.SheetNames.map(n => ({ nombre: n, valores: X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' })
      .map(r => r.map(v => v instanceof Date ? v.getFullYear() + '-' + f2(v.getMonth() + 1) + '-' + f2(v.getDate()) : v)) }));
  }

  async function leerExcel(buf) {
    const u8 = new Uint8Array(buf);
    let tipo = 'html';
    if (u8[0] === 0x50 && u8[1] === 0x4B) tipo = 'xlsx';
    else if (u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0) tipo = 'xls';
    try {
      const hojas = tipo === 'xlsx' ? await leerXlsx(buf) : tipo === 'xls' ? leerXls(buf) : leerHtml(dec8.decode(u8));
      if (hojas.length && hojas.some(h => h.valores.length)) return { tipo, hojas };
      throw new Error('archivo vacío');
    } catch (e) {
      try { return { tipo: 'sheetjs', hojas: await conSheetJS(buf) }; }
      catch (e2) { throw new Error('No pude leer el archivo (' + e.message + ').'); }
    }
  }

  G.RoMaExcel = { leerExcel, _leerXlsx: leerXlsx, _leerXls: leerXls, _leerHtml: leerHtml };
})(typeof window !== 'undefined' ? window : globalThis);
