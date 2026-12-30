/* Generado desde script/Lectores.gs y script/Codigo.gs — no editar a mano */
/**
 * RoMa – Lectores de cartolas (funciones puras, sin servicios de Google salvo Utilities.formatDate)
 * Formatos: Santander CC, BancoEstado CuentaRUT, BancoEstado TC, Falabella TC, Falabella CC,
 * texto copiado de la web de la tarjeta Santander y "Cuentas Pagadas" de Santander.
 */
const PERSONAS = ['MARIO', 'ROMINA'];


function norm(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/\s+/g, ' ').trim();
}

/** "$ 5.000" | "-9890" | 7420 | "$2.262" -> número (con signo) o null */
function parseMonto(v) {
  if (typeof v === 'number') return v;
  let s = String(v == null ? '' : v).trim();
  if (!s || s === '-') return null;
  const negativo = /^-|^\(|-\s*\$/.test(s);
  s = s.replace(/[^\d,]/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (isNaN(n)) return null;
  return negativo ? -n : n;
}

/** Date | "12-11-2026" | "12/11/2026 16:03" | "2026-11-12" -> "2026-11-12" o null */
function fechaISO(v, tz) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, tz || 'America/Santiago', 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/);
  if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  return null;
}

function buscarEncabezado(valores, requeridos) {
  const req = requeridos.map(norm);
  for (let r = 0; r < Math.min(valores.length, 40); r++) {
    const fila = valores[r].map(norm);
    const cols = {};
    let ok = true;
    for (const q of req) {
      const c = fila.indexOf(q);
      if (c < 0) { ok = false; break; }
      cols[q] = c;
    }
    if (ok) { fila.forEach((h, i) => { if (h && cols[h] === undefined) cols[h] = i; }); return { fila: r, cols: cols }; }   // también las demás columnas
  }
  return null;
}

/** Busca "MARIO" o "ROMINA" en el encabezado del archivo (antes de la tabla). */
function personaEnEncabezado(valores, hasta) {
  const txt = norm(valores.slice(0, hasta).map(f => f.join(' ')).join(' '));
  const enc = PERSONAS.filter(p => txt.indexOf(p) >= 0);
  return enc.length === 1 ? enc[0] : null;
}

const FORMATOS = [
  { fuente: 'BancoEstado CuentaRUT', tipo: 'DEBITO',
    req: ['Fecha', 'Descripción', 'Cheques / Cargos $'],
    cargo: (f, c) => { const m = parseMonto(f[c['CHEQUES / CARGOS $']]); return m ? Math.abs(m) : 0; },
    abono: (f, c, h) => Math.abs(parseMonto(f[h.indexOf('DEPOSITOS / ABONOS $')]) || 0),
    detalle: (f, c) => f[c['DESCRIPCION']] },
  { fuente: 'BancoEstado TC', tipo: 'CREDITO',
    req: ['Fecha', 'Descripción', 'Monto ($)'],
    cargo: (f, c) => { const m = parseMonto(f[c['MONTO ($)']]); return m && m < 0 ? -m : 0; },
    abono: (f, c) => { const m = parseMonto(f[c['MONTO ($)']]); return m && m > 0 ? m : 0; },
    detalle: (f, c) => f[c['DESCRIPCION']] },
  { fuente: 'Falabella TC', tipo: 'CREDITO',
    req: ['FECHA', 'DESCRIPCION', 'TITULAR/ADICIONAL', 'MONTO'],
    // Falabella muestra las devoluciones con MONTO positivo; el signo real viene en VALOR CUOTA (negativo)
    cargo: (f, c) => { const m = parseMonto(f[c['MONTO']]), vc = parseMonto(f[c['VALOR CUOTA']]);
      return m && m > 0 && !(vc < 0) ? m : 0; },
    abono: (f, c) => { const m = parseMonto(f[c['MONTO']]), vc = parseMonto(f[c['VALOR CUOTA']]);
      return m && m < 0 ? -m : (m > 0 && vc < 0 ? m : 0); },
    detalle: (f, c) => f[c['DESCRIPCION']],
    nota: (f, c, fila0) => {
      const ci = fila0.map(norm);
      const cp = ci.indexOf('CUOTAS PENDIENTES'), vc = ci.indexOf('VALOR CUOTA');
      if (cp < 0) return '';
      const n = parseMonto(f[cp]);
      return n > 0 ? 'En cuotas: ' + n + ' pendientes de $' + fmtCLP(parseMonto(f[vc])) +
        '. Pueden editar el monto o el mes.' : '';
    } },
  { fuente: 'Santander CC', tipo: 'DEBITO',
    req: ['Fecha', 'Detalle', 'Monto cargo ($)'],
    cargo: (f, c) => { const m = parseMonto(f[c['MONTO CARGO ($)']]); return m ? Math.abs(m) : 0; },
    abono: (f, c, h) => Math.abs(parseMonto(f[h.indexOf('MONTO ABONO ($)')]) || 0),
    detalle: (f, c) => f[c['DETALLE']] },
  { fuente: 'Falabella CC', tipo: 'DEBITO',
    req: ['Fecha', 'Descripcion', 'Cargo', 'Abono', 'Saldo'],
    cargo: (f, c) => { const m = parseMonto(f[c['CARGO']]); return m ? Math.abs(m) : 0; },
    abono: (f, c) => Math.abs(parseMonto(f[c['ABONO']]) || 0),
    detalle: (f, c) => f[c['DESCRIPCION']] },
];

/** Textos con los que los bancos marcan devoluciones y reversas. */
function esDevolucion(detalle) {
  return /^(DEVOLUCION|DEVOL\b|NOTA (DE )?CREDITO|REVERSA|REVERSO|ANULACION|ABONO COMPRA)/.test(norm(detalle));
}

function fmtCLP(n) {
  return Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Lee una tabla (array 2D) de una cartola.
 * Devuelve {fuente, tipo, persona, movimientos:[{fecha, detalle, monto, nota}]} o null.
 * monto > 0 = cargo (gasto); monto < 0 = abono (devolución, nota de crédito, depósito).
 */
function parsearCartola(valores, tz) {
  for (const fmt of FORMATOS) {
    const enc = buscarEncabezado(valores, fmt.req);
    if (!enc) continue;
    const movs = [];
    for (let r = enc.fila + 1; r < valores.length; r++) {
      const f = valores[r];
      const fecha = fechaISO(f[enc.cols['FECHA']], tz);
      if (!fecha) continue;                       // filas de subtotales, notas, vacías
      const cab = valores[enc.fila].map(norm);
      const cargo = fmt.cargo(f, enc.cols);
      const abono = cargo ? 0 : (fmt.abono ? fmt.abono(f, enc.cols, cab) : 0);
      let monto = cargo || -abono;
      if (!monto) continue;                       // filas sin monto
      const detalle = String(fmt.detalle(f, enc.cols) || '').replace(/\s+/g, ' ').trim();
      if (monto > 0 && esDevolucion(detalle)) monto = -monto;   // algunos bancos muestran la devolución con monto positivo
      movs.push({ fecha: fecha, detalle: detalle, monto: monto,
        nota: fmt.nota ? fmt.nota(f, enc.cols, valores[enc.fila]) : '' });
    }
    return { fuente: fmt.fuente, tipo: fmt.tipo, persona: personaEnEncabezado(valores, enc.fila),
      movimientos: movs };
  }
  return null;
}

/**
 * Lee lo pegado desde la web de la tarjeta Santander
 * (Fecha | Tipo | Detalle | Monto cargo | Monto abono, o variantes).
 * - Las filas sin fecha heredan la fecha de la fila anterior.
 * - "-$25.000" = cargo; "+$2.731.975" o un monto en la columna "Monto abono" = abono.
 * - Se omiten filas "SALDO INICIAL/FINAL" y celdas con error (#ERROR!).
 * Devuelve movimientos con monto > 0 cargo, < 0 abono.
 */
function parsearPegadoSantander(valores, tz) {
  let colAbono = -1;
  for (const f of valores.slice(0, 5)) {
    const c = f.map(norm).indexOf('MONTO ABONO');
    if (c >= 0) { colAbono = c; break; }
  }
  const movs = [];
  let fechaActual = null;
  for (const f of valores) {
    let fecha = null, monto = null, detalle = '';
    f.forEach((v, c) => {
      const t = String(v == null ? '' : v).trim();
      if (!t || t.charAt(0) === '#') return;                       // vacío o #ERROR!
      const fi = (v instanceof Date || /^\d{1,2}[-\/.]\d{1,2}[-\/.]\d{4}/.test(t)) ? fechaISO(v, tz) : null;
      if (!fecha && fi) { fecha = fi; return; }
      if (typeof v === 'number' || /^[+-]?\s*\$?\s*[+-]?[\d.]+(,\d+)?$/.test(t)) {
        const n = parseMonto(t.replace(/^\+/, ''));
        if (n === null || n === 0) return;
        const esAbono = t.charAt(0) === '+' || (n > 0 && c === colAbono);
        monto = esAbono ? -Math.abs(n) : Math.abs(n);
        return;
      }
      if (['FECHA', 'TIPO', 'DETALLE', 'MONTO', 'MONTO CARGO', 'MONTO ABONO'].indexOf(norm(t)) >= 0) return;
      if (t.length > detalle.length) detalle = t;
    });
    if (fecha) fechaActual = fecha;
    if (!fechaActual || !detalle || !monto) continue;
    if (/^SALDO (INICIAL|FINAL|ANTERIOR|ACTUAL)/.test(norm(detalle))) continue;
    movs.push({ fecha: fechaActual, detalle: detalle.replace(/\s+/g, ' '), monto: monto, nota: '' });
  }
  return movs;
}

/**
 * Lee "Cuentas Pagadas" copiado de la web de Santander (pago de cuentas):
 *   AUTOPISTA CENTRAL / AUTOPASE · N° cliente: 177027960 · Vencimiento: 18/01/2027 · $34.081
 * La web no muestra la fecha de pago: se usa la fecha de hoy (se puede editar después).
 * El detalle queda como en la cartola ("PAGO EN LINEA ..."), para reconocerlo si después se sube la cartola.
 */
function esCuentasPagadas(texto) { return /N\s*[°ºo.]?\s*cliente/i.test(texto) && /Vencimiento/i.test(texto); }
function parsearCuentasPagadas(texto, hoy) {
  const L = String(texto || '').split(/\r?\n/).map(l => l.replace(/\t/g, ' ').trim()).filter(Boolean);
  const movs = [];
  let nombre = '', cliente = '', vence = '';
  L.forEach((l, i) => {
    let m;
    if ((m = l.match(/^N\s*[°ºo.]?\s*cliente\s*:?\s*(.*)$/i))) {
      nombre = i > 0 && !/^cuentas pagadas$/i.test(L[i - 1]) ? L[i - 1] : ''; cliente = m[1].trim(); vence = ''; return;
    }
    if ((m = l.match(/^Vencimiento\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4})/i))) { vence = m[1]; return; }
    if (nombre && /^\$\s*[\d.]+$/.test(l)) {
      const monto = parseMonto(l);
      if (monto) movs.push({ fecha: hoy, detalle: ('PAGO EN LINEA ' + nombre).replace(/\s+/g, ' ').toUpperCase(), monto: Math.abs(monto),
        nota: 'Cuenta pagada · N° cliente ' + cliente + (vence ? ' · vence ' + vence : '') });
      nombre = '';
    }
  });
  return movs;
}

/** Regla con el patrón más largo contenido en el detalle, o null. reglas: [{patron, decision, item, categoria}] */
function clasificar(detalle, reglas) {
  const d = norm(detalle);
  let mejor = null;
  for (const r of reglas) {
    const p = norm(r.patron);
    // "EXACTO: TEXTO" exige detalle idéntico (para palabras cortas como PAGO); si no, basta con que esté contenido
    const calza = p.indexOf('EXACTO:') === 0 ? d === p.slice(7).trim() : p && d.indexOf(p) >= 0;
    if (calza && (!mejor || p.length > norm(mejor.patron).length)) mejor = r;
  }
  return mejor;
}

/** Patrón corto para aprender una regla nueva a partir del detalle del banco. */
function claveComercio(detalle) {
  let d = norm(detalle)
    .replace(/^\d{6,}\s+/, '')                     // n° de cuenta/RUT al inicio de transferencias
    .replace(/^(COMPRA QR|COMPRA CUOTAS SIN INTERES|COMPRA|KS\s?\*?\s?COMPRA)\s+/, '')
    .replace(/\*+$/, '');
  const toks = d.split(' ').filter(t => t && !/\d/.test(t));
  const transf = /^(TRANSF\.?|TEF|PAGO)$/.test(toks[0] || '');
  const n = transf ? Math.min(toks.length, 4) : Math.min(toks.length, 2);
  return toks.slice(0, n).join(' ') || d;
}

/**
 * Nombre legible para el ÍTEM sugerido (idea 8).
 *  "0196897518 TRANSF. MACARENA PAZ ESCUDERO" -> "Macarena Escudero"
 *  "MERPAGO*STARBUCKSCOFE" -> "Starbuckscofe"   "TUU*FARMACIA MIRAMAR" -> "Farmacia Miramar"
 *  "COMPRA LAS JAAR FACTORY" -> "Las Jaar Factory"   "40556 SBX CLINICA SANTA M" -> "Sbx Clinica Santa"
 */
function tituloComercio(detalle) {
  let d = norm(detalle)
    .replace(/^\d{6,}[0-9K]?\s+/, '')
    .replace(/^(COMPRA QR|COMPRA CUOTAS SIN INTERES|COMPRA|KS\s?\*?\s?COMPRA)\s+/, '')
    .replace(/^(MERPAGO|MP|TUU|KS|DL|WEB|SQ|PAYU|FLOW)\s?\*\s?/, '')
    .replace(/^DL\s+/, '')
    .replace(/\*+/g, ' ')
    .replace(/\s+(COMPRAS|PAGO NORMAL|SPA|LTDA|S\.?A\.?|SP|CL|CHILE)$/g, '')
    .trim();
  const transf = d.match(/^(?:TRANSF\.?\s*(?:A|DE|PARA)?|TEF\s+DE|TRASPASO\s+(?:A|DE))\s+(.+)$/);
  let toks;
  const VACIAS = ['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y'];
  if (transf) {
    toks = transf[1].split(' ').filter(t => t && !/\d/.test(t) && VACIAS.indexOf(t) < 0);
    const ult = toks[toks.length - 1] || '';
    if (toks.length >= 3 && ult.length > 3) toks = [toks[0], toks[toks.length >= 4 ? 2 : toks.length - 1]];  // nombre + apellido
    else toks = toks.slice(0, 2);                       // apellido cortado por el banco: nombre + segundo nombre
  } else {
    d = d.replace(/^PAGO EN LINEA\s+/, '');
    toks = [];
    d.split(' ').forEach(t => { if (t && !/\d/.test(t) && t.length > 1 && t !== 'CHILE' && toks.indexOf(t) < 0) toks.push(t); });
    toks = toks.slice(0, 3);
    while (toks.length > 1 && VACIAS.indexOf(toks[toks.length - 1]) >= 0) toks.pop();
  }
  const txt = (toks.join(' ') || d).toLowerCase();
  return txt.replace(/(^|\s)\S/g, s => s.toUpperCase());
}

/**
 * Lee las líneas de texto de un ESTADO DE CUENTA de tarjeta Santander (PDF).
 * Devuelve { titular, fechaEstado, desde, hasta, totalFacturado, movimientos:[...] } o null.
 * Cada movimiento: { fecha, detalle, monto, cuota, montoTotal, tarjeta, tipo }
 *   tipo: 'COMPRA' | 'CUOTA' | 'ABONO' | 'CARGO BANCO' | 'PAGO'
 *   monto > 0 cargo, < 0 abono. En las cuotas, monto = valor de la cuota del mes.
 */

/**
 * Estado de cuenta de tarjeta de crédito en PDF (Santander o BancoEstado).
 * Devuelve { banco, fuente, titular, fechaEstado, desde, hasta, totalFacturado, movimientos[] } o null.
 */
function parsearEstadoCuenta(lineas) {
  const L = lineas.map(l => String(l || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const txt = L.join('\n');
  if (!/ESTADO DE CUENTA/i.test(txt) || !/TARJETA DE CR[EÉ]DITO/i.test(txt)) return null;
  // BancoEstado: filas "LUGAR dd/mm/aaaa CÓDIGO(10) DESCRIPCIÓN $monto $total n/m $cuota"
  const FILA_BE = /(?:^|\s)(\d{2}\/\d{2}\/\d{4}) (\d{10}) (.+?) (-?\$ ?[\d.]+) (-?\$ ?[\d.]+) (\d+)\/(\d+) (-?\$ ?[\d.]+)$/;
  if (!/SANTANDER/i.test(txt) && L.some(l => FILA_BE.test(l))) return parsearEstadoBancoEstado_(L, txt, FILA_BE);
  const iso = d => { const m = d.match(/(\d{2})\/(\d{2})\/(\d{2,4})/); if (!m) return null;
    const y = m[3].length === 2 ? '20' + m[3] : m[3]; return y + '-' + m[2] + '-' + m[1]; };
  const num = s => { const n = parseMonto(String(s).replace(/\s/g, '')); return n === null ? 0 : n; };
  const res = { titular: '', fechaEstado: '', desde: '', hasta: '', totalFacturado: 0, movimientos: [] };
  let m;
  if ((m = txt.match(/NOMBRE DEL TITULAR\s+([^\n]+)/i))) res.titular = m[1].trim();
  if ((m = txt.match(/FECHA ESTADO DE CUENTA\s+(\d{2}\/\d{2}\/\d{4})/i))) res.fechaEstado = iso(m[1]);
  if ((m = txt.match(/PER[IÍ]ODO FACTURADO\s*\n?\s*(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})/i))) { res.desde = iso(m[1]); res.hasta = iso(m[2]); }
  if ((m = txt.match(/MONTO TOTAL FACTURADO A PAGAR\s+\$\s?([\d.]+)/i))) res.totalFacturado = num(m[1]);
  let tarjeta = '', seccion = 'OPERACIONES';
  L.forEach(l => {
    let t;
    if ((t = l.match(/MOVIMIENTOS TARJETA\s+(X+-?\d{4})/i))) { tarjeta = t[1]; return; }
    if (/^\d\.\s*CARGOS, COMISIONES/i.test(l)) { seccion = 'CARGOS'; return; }
    if (/^\d\.\s*(PRODUCTOS O SERVICIOS|INFORMACION COMPRAS)/i.test(l)) { seccion = 'OTRO'; return; }
    const f = l.match(/(?:^|\s)(\d{2}\/\d{2}\/\d{2})(?!\d)\s*(.+?)\s+\$\s?(-?[\d.]+)\s*$/);
    if (!f) return;
    let detalle = f[2].trim(), monto = num(f[3]), cuota = '', montoTotal = 0, tipo = 'COMPRA';
    const c = detalle.match(/^(.*?)\s+(?:N\/CUOTAS|CUOTAS|CUOTA FIJA)\b.*?\$\s?([\d.]+).*?\s(\d{2}\/\d{2})$/);
    if (c) { detalle = c[1].trim(); montoTotal = num(c[2]); cuota = c[3]; tipo = 'CUOTA'; }
    detalle = detalle.replace(/\s+[A-Z]{2}\s+[\d.]+,\d{2}$/, '');          // monto en moneda extranjera
    if (/^MONTO CANCELADO/i.test(detalle)) tipo = 'PAGO';
    else if (seccion === 'CARGOS') tipo = monto < 0 ? 'ABONO' : 'CARGO BANCO';
    else if (monto < 0) tipo = 'ABONO';
    res.movimientos.push({ fecha: iso(f[1]), detalle: detalle, monto: monto, cuota: cuota,
      montoTotal: montoTotal, tarjeta: tarjeta, tipo: tipo });
  });
  res.banco = 'Santander'; res.fuente = 'Santander TC';
  return res.movimientos.length ? res : null;
}

function parsearEstadoBancoEstado_(L, txt, FILA) {
  const iso = d => d.split('/').reverse().join('-');
  const num = s => { const n = parseMonto(String(s).replace(/\s/g, '')); return n === null ? 0 : n; };
  const res = { banco: 'BancoEstado', fuente: 'BancoEstado TC', titular: '', fechaEstado: '', desde: '', hasta: '', totalFacturado: 0, movimientos: [] };
  let m;
  if ((m = txt.match(/NOMBRE DEL TITULAR\s+([^\n]+)/i))) res.titular = m[1].trim();
  if ((m = txt.match(/FECHA ESTADO DE CUENTA\s+(\d{2}\/\d{2}\/\d{4})/i))) res.fechaEstado = iso(m[1]);
  if ((m = txt.match(/PER[IÍ]ODO FACTURADO[\s\S]{0,300}?(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})/i))) { res.desde = iso(m[1]); res.hasta = iso(m[2]); }
  if ((m = txt.match(/MONTO TOTAL FACTURADO A PAGAR\s+\$\s?([\d.]+)/i))) res.totalFacturado = num(m[1]);
  let seccion = 'OPERACIONES';
  L.forEach(l => {
    if (/^\d\.\s*CARGOS, COMISIONES/i.test(l)) { seccion = 'CARGOS'; return; }
    if (/^\d\.\s*PRODUCTOS O SERVICIOS/i.test(l)) { seccion = 'OTRO'; return; }
    if (/^\d\.\s*TOTAL OPERACIONES|^2\.\s*PER[IÍ]ODO ACTUAL/i.test(l)) { seccion = 'OPERACIONES'; return; }
    const f = l.match(FILA); if (!f) return;
    let detalle = f[3].replace(/\s+(SANTIAGO|VINA DEL MAR|VALPARAISO|CONCON)$/i, '').trim();
    const monto = num(f[8]), total = num(f[4]), n = +f[6], de = +f[7];
    let tipo = 'COMPRA', cuota = '', montoTotal = 0;
    if (/^MONTO CANCELADO|^PAGO/i.test(detalle)) tipo = 'PAGO';
    else if (seccion === 'CARGOS') tipo = monto < 0 ? 'ABONO' : 'CARGO BANCO';
    else if (de > 1) { tipo = 'CUOTA'; cuota = String(n).padStart(2, '0') + '/' + String(de).padStart(2, '0'); montoTotal = total; }
    else if (monto < 0) tipo = 'ABONO';
    res.movimientos.push({ fecha: iso(f[1]), detalle: detalle, monto: monto, cuota: cuota, montoTotal: montoTotal, tarjeta: '', tipo: tipo });
  });
  return res.movimientos.length ? res : null;
}

/** IDs estables: persona|fuente|fecha|monto|detalle|n° de aparición dentro del mismo archivo */
function asignarIds(movs, persona, fuente) {
  const vistos = {};
  return movs.map(m => {
    const base = [persona, fuente, m.fecha, m.monto, norm(m.detalle)].join('|');
    vistos[base] = (vistos[base] || 0) + 1;
    return Object.assign({}, m, { id: base + '|' + vistos[base] });
  });
}


/**
 * RoMa – App de gastos compartidos (servidor)
 * --------------------------------------------
 * La app ahora vive en GitHub Pages + Firebase (ver Firestore.gs). Esta misma lógica corre en el navegador.
 * En la planilla, este script: copia cada hora los datos de Firebase a las hojas (Movimientos, Reglas, Fijos,
 * Saldos, Config, Cierres, Presupuestos), escribe el resumen al cerrar un mes y manda los correos.
 */

const HOJA = { MOV: 'Movimientos', REG: 'Reglas', FIJ: 'Fijos', SAL: 'Saldos', CFG: 'Config',
  CIE: 'Cierres', PRE: 'Presupuestos' };
const CAB = {
  MOV: ['ID', 'FECHA', 'MES', 'PERSONA', 'FUENTE', 'TIPO_PAGO', 'DETALLE', 'MONTO', 'ESTADO', 'ITEM',
    'CATEGORIA', 'NOTA', 'SUGERENCIA', 'ORIGEN', 'IMPORTADO', 'DECIDIDO_POR', 'LOTE', 'REPARTO', 'FIJO'],
  REG: ['PATRON', 'DECISION', 'ITEM', 'CATEGORIA', 'ORIGEN', 'COMENTARIO'],
  FIJ: ['NOMBRE', 'PERSONA', 'CATEGORIA', 'MONTO_REF', 'PATRON', 'ACTIVO'],
  SAL: ['ID', 'MES', 'DE', 'PARA', 'MONTO', 'FECHA', 'NOTA', 'REGISTRADO_POR'],
  CFG: ['CLAVE', 'VALOR', 'DESCRIPCION'],
  CIE: ['MES', 'CERRADO_POR', 'FECHA', 'HOJA_RESUMEN'],
  PRE: ['CATEGORIA', 'MONTO_MENSUAL'],
};
const ESTADOS = ['PENDIENTE', 'COMPARTIDO', 'PERSONAL', 'IGNORAR'];
const DECISIONES = ['COMPARTIDO', 'PERSONAL', 'IGNORAR'];
// DEL OTRO = lo pagó uno, pero era 100 % del otro (se guarda como COMPARTIDO con REPARTO 0)
const DECISIONES_REGLA = DECISIONES.concat(['DEL OTRO', 'PREGUNTAR']);
const CATEGORIAS = ['SUPERMERCADO', 'COMIDA', 'CUENTAS', 'BENCINA', 'AUTOPISTA', 'CALI', 'SALUD',
  'OTROS', 'UTILERIA', 'DIVIDENDO', 'ARRIENDO', 'VACACIONES'];
const TZ = 'America/Santiago';

// Gastos fijos de MASTER26 (montos de referencia; se confirman cada mes)
const FIJOS_INICIALES = [
  ['Anita', 'ROMINA', 'CUENTAS', 180000, '', true],
  ['Agua Balaguer', 'ROMINA', 'CUENTAS', 16330, '', true],
  ['Luz Chilquinta Balaguer', 'ROMINA', 'CUENTAS', 54215, 'CHILQUINTA', true],
  ['Seguro Subaru', 'ROMINA', 'CUENTAS', 57070, 'HDI SEGUROS', true],
  ['Arriendo Las Perdices (ingreso)', 'ROMINA', 'ARRIENDO', -813000, '', true],
  ['Dividendo Las Perdices', 'ROMINA', 'DIVIDENDO', 420279, '', true],
  ['Seguro Dental', 'ROMINA', 'OTROS', 38270, '', true],
  ['Movistar Balaguer', 'MARIO', 'CUENTAS', 41438, 'MOVISTAR', true],
  ['Gasto común Balaguer', 'MARIO', 'CUENTAS', 259865, 'COMUNIDAD ALTO BALAGUER', true],
  ['Dividendo Balaguer', 'MARIO', 'DIVIDENDO', 701066, 'PAGO HIPOTECARIO', true],
  ['Anita cotizaciones', 'MARIO', 'CUENTAS', 43468, 'PREVIRED', true],
];

// Reglas mínimas por si no existe la hoja Reglas (la planilla actual ya la tiene)
const REGLAS_INICIALES = [
  ['TRANSF A MARIO', 'IGNORAR'], ['TRANSF DE MARIO', 'IGNORAR'], ['TEF DE MARIO', 'IGNORAR'],
  ['TRANSF. PARA MARIO', 'IGNORAR'], ['TRANSF. DE MARIO', 'IGNORAR'], ['TRANSF. MARIO', 'IGNORAR'],
  ['TRANSF A ROMINA', 'IGNORAR'], ['TRANSF DE ROMINA', 'IGNORAR'], ['TRANSF. ROMINA', 'IGNORAR'],
  ['TRASPASO INTERNET A T. CREDITO', 'IGNORAR'], ['PAGO TCRED', 'IGNORAR'], ['MONTO CANCELADO', 'IGNORAR'],
  ['EXACTO: PAGO', 'IGNORAR'], ['REMUNERACION', 'IGNORAR'], ['P.VIATICO', 'IGNORAR'],
].map(r => [r[0], r[1], '', '', 'inicial', '']);

// ===================== WEB APP =====================

/** La app se cambió a GitHub Pages: este enlace antiguo lleva a la nueva. */
function doGet() {
  const url = urlApp_();
  return HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<div style="font-family:system-ui,sans-serif;max-width:420px;margin:60px auto;padding:20px;text-align:center">' +
    '<h2 style="color:#1f3864">RoMa · Gastos se cambió de dirección</h2><p>Ahora es una app que se instala en el teléfono.</p>' +
    '<p><a href="' + url + '" target="_top" style="display:inline-block;background:#1f3864;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none">Abrir la app nueva</a></p>' +
    '<p style="color:#6b7280;font-size:13px">' + url + '</p></div>').setTitle('RoMa · Gastos');
}

/** Dirección de la app (Config → URL_APP). */
function urlApp_() {
  try { const u = config_().URL_APP; if (u) return u; } catch (e) {}
  try { return ScriptApp.getService().getUrl(); } catch (e) { return ''; }
}

// ===================== INSTALACIÓN =====================

/** Ejecutar una vez desde el editor (o menú RoMa) para crear las hojas. No borra datos. */
function instalar() {
  const ss = SpreadsheetApp.getActive();
  asegurarHoja_(HOJA.MOV, CAB.MOV, sh => {
    sh.getRange('B:C').setNumberFormat('@');     // fechas y meses como texto: sin líos de zona horaria
    sh.getRange('H:H').setNumberFormat('#,##0');
  });
  const reg = ss.getSheetByName(HOJA.REG);
  if (!reg) asegurarHoja_(HOJA.REG, CAB.REG, sh => sh.getRange(2, 1, REGLAS_INICIALES.length, 6).setValues(REGLAS_INICIALES));
  else reg.getRange(2, 2, reg.getMaxRows() - 1, 1).clearDataValidations();
  asegurarHoja_(HOJA.FIJ, CAB.FIJ, sh => sh.getRange(2, 1, FIJOS_INICIALES.length, 6).setValues(FIJOS_INICIALES));
  asegurarHoja_(HOJA.SAL, CAB.SAL, sh => { sh.getRange('B:B').setNumberFormat('@'); sh.getRange('F:F').setNumberFormat('@'); });
  asegurarHoja_(HOJA.CFG, CAB.CFG, sh => {
    sh.getRange('B:B').setNumberFormat('@');
    sh.getRange(2, 1, 3, 3).setValues([
      ['FECHA_INICIO', '2026-11-01', 'Se ignoran movimientos anteriores a esta fecha (aaaa-mm-dd)'],
      ['EMAIL_MARIO', Session.getEffectiveUser().getEmail(), 'Correo de Google de Mario'],
      ['EMAIL_ROMINA', '', 'Correo de Google de Romina (complétalo)'],
    ]);
  });
  asegurarHoja_(HOJA.CIE, CAB.CIE, sh => sh.getRange('A:A').setNumberFormat('@'));
  asegurarHoja_(HOJA.PRE, CAB.PRE);
  asegurarConfig_('RECORDATORIOS', 'SI', 'SI/NO: correo semanal con pendientes y cartolas por subir');
  asegurarConfig_('RESPALDOS_A_GUARDAR', '8', 'Cuántos respaldos semanales se conservan en Drive');
  asegurarConfig_('URL_APP', 'https://mariomendezulloa.github.io/roma-gastos/', 'Dirección de la app (GitHub Pages)');
  // Disparadores: recordatorio (lunes), respaldo (domingo) y copia desde Firebase (cada hora)
  ScriptApp.getProjectTriggers().forEach(t => {
    if (['importar', 'alEditar', 'recordatorioSemanal', 'respaldoSemanal', 'sincronizar'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('recordatorioSemanal').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(9).inTimezone(TZ).create();
  ScriptApp.newTrigger('respaldoSemanal').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).inTimezone(TZ).create();
  ScriptApp.newTrigger('sincronizar').timeBased().everyHours(1).create();
  limpiarCacheTodo_();
  return 'Listo';
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('RoMa')
    .addItem('Instalar / reparar hojas', 'instalar')
    .addItem('Traer ahora los datos de la app', 'sincronizarTodo')
    .addSeparator()
    .addItem('Pasar los datos a Firebase (solo una vez)', 'migrarAFirestore')
    .addToUi();
}

function asegurarConfig_(clave, valor, desc) {
  const t = leer_(HOJA.CFG, CAB.CFG);
  if (!t.filas.some(f => String(f.CLAVE).trim() === clave)) agregar_(t, [{ CLAVE: clave, VALOR: valor, DESCRIPCION: desc }]);
}

function asegurarHoja_(nombre, cab, alCrear) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(nombre);
  if (sh) return sh;
  sh = ss.insertSheet(nombre, 0);
  if (alCrear) alCrear(sh);
  sh.getRange(1, 1, 1, cab.length).setValues([cab]).setFontWeight('bold')
    .setBackground('#1f3864').setFontColor('white');
  sh.setFrozenRows(1);
  return sh;
}

// ===================== ACCESO A DATOS =====================

// ===================== CACHÉ DEL SERVIDOR =====================
// Las hojas leídas se guardan unos minutos en CacheService (compartido entre Mario y Romina).
// Cada escritura de la app borra la caché de esa hoja; editar la planilla a mano también (onEdit).
// Dentro de un guardado (conLock_) siempre se lee directo de la hoja.
const CACHE_SEG = 600, TROZO = 90000;
let _cabRevisada = {}, _sinCache = false, _memo = {};   // _memo: hojas ya leídas en esta ejecución

// Cada hoja tiene una "versión" que cambia DESPUÉS de cada escritura. Lo guardado en caché lleva la versión
// que había al leer; si no coincide con la actual, se descarta. Así una lectura que ocurra justo durante
// un guardado nunca deja datos viejos en la caché.
function versionHoja_(nombre) {
  try { return CacheService.getScriptCache().get('h:' + nombre + ':v') || '0'; } catch (e) { return 'x'; }
}
function cacheLeer_(nombre, ver) {
  try {
    const c = CacheService.getScriptCache(), cab = c.get('h:' + nombre + ':n');
    if (!cab) return null;
    const [n, tag] = cab.split('|');
    if (tag !== ver) return null;
    const claves = []; for (let i = 0; i < Number(n); i++) claves.push('h:' + nombre + ':' + i);
    const partes = c.getAll(claves), txt = claves.map(k => partes[k]);
    if (txt.some(x => x == null)) return null;
    return JSON.parse(txt.join(''));
  } catch (e) { return null; }
}
function cacheGuardar_(nombre, vals, ver) {
  try {
    const txt = JSON.stringify(vals), o = {}; let n = 0;
    for (let i = 0; i < txt.length || n === 0; i += TROZO) o['h:' + nombre + ':' + (n++)] = txt.slice(i, i + TROZO);
    if (n > 40) return;                                         // demasiado grande: no se guarda
    o['h:' + nombre + ':n'] = n + '|' + ver;
    CacheService.getScriptCache().putAll(o, CACHE_SEG);
  } catch (e) { /* la caché es solo una ayuda */ }
}
function limpiarCache_(nombre) {
  delete _memo[nombre];
  try { CacheService.getScriptCache().put('h:' + nombre + ':v', String(Date.now()) + Math.random().toString(36).slice(2, 6), 21600); } catch (e) {}
}
function limpiarCacheTodo_() { Object.keys(HOJA).forEach(k => limpiarCache_(HOJA[k])); }

/** Editar la planilla a mano también invalida la caché de esa hoja. */
function onEdit(e) {
  try { const n = e && e.range ? e.range.getSheet().getName() : ''; if (n) limpiarCache_(n); else limpiarCacheTodo_(); } catch (x) {}
}

function leer_(nombre, cab, soloLectura) {
  const sh = SpreadsheetApp.getActive().getSheetByName(nombre);
  if (!sh) throw new Error('Falta la hoja "' + nombre + '". Ejecuten instalar().');
  const sinCache = _sinCache && !soloLectura;
  const ver = sinCache ? '' : versionHoja_(nombre);
  let vals = sinCache ? null : (_memo[nombre] && _memo[nombre].ver === ver ? _memo[nombre].vals : cacheLeer_(nombre, ver));
  if (!vals) {
    if (!_cabRevisada[nombre]) {                                  // agrega columnas nuevas al encabezado (una vez por ejecución)
      const cab0 = sh.getRange(1, 1, 1, cab.length).getValues()[0];
      if (cab0.some(v => v === '')) sh.getRange(1, 1, 1, cab.length).setValues([cab.map((c, j) => cab0[j] || c)]);
      _cabRevisada[nombre] = true;
    }
    const n = sh.getLastRow() - 1;
    vals = n > 0 ? sh.getRange(2, 1, n, cab.length).getValues() : [];
    if (!sinCache) cacheGuardar_(nombre, vals, ver);
  }
  if (!sinCache) _memo[nombre] = { ver: ver, vals: vals };
  const filas = vals.map(r => { const o = {}; cab.forEach((c, j) => o[c] = r[j]); return o; });
  return { sh: sh, cab: cab, filas: filas };
}

/** Evita que un texto que empieza con = o + se interprete como fórmula. */
function celda_(v) { return typeof v === 'string' && /^[=+]/.test(v) ? "'" + v : (v === undefined || v === null ? '' : v); }

/** Después de escribir, lo que quedó en la hoja ya está en memoria: se usa para responder sin volver a leerla. */
function recordarEscrito_(t, filas) {
  const nombre = t.sh.getName();
  _memo[nombre] = { ver: versionHoja_(nombre), vals: filas.map(o => t.cab.map(c => o[c] === undefined || o[c] === null ? '' : o[c])) };
}

function guardarTodo_(t) {
  const n = t.filas.length;
  const ultima = t.sh.getLastRow();
  if (n) t.sh.getRange(2, 1, n, t.cab.length).setValues(t.filas.map(o => t.cab.map(c => celda_(o[c]))));
  if (ultima - 1 > n) t.sh.getRange(n + 2, 1, ultima - 1 - n, t.cab.length).clearContent();
  SpreadsheetApp.flush(); limpiarCache_(t.sh.getName());          // nueva versión recién después de escribir
  recordarEscrito_(t, t.filas);
}

/** Escribe solo las filas cambiadas (índices de t.filas), en pocos bloques. Más rápido que reescribir la hoja entera. */
function guardarFilas_(t, idx) {
  idx = Array.from(new Set(idx)).filter(i => i >= 0 && i < t.filas.length).sort((a, b) => a - b);
  if (!idx.length) return;
  const bloques = [];
  idx.forEach(i => { const b = bloques[bloques.length - 1]; if (b && i - b[1] <= 3) b[1] = i; else bloques.push([i, i]); });
  const fila = o => t.cab.map(c => celda_(o[c]));
  if (bloques.length > 8) bloques.splice(0, bloques.length, [idx[0], idx[idx.length - 1]]);
  bloques.forEach(([a, b]) => t.sh.getRange(a + 2, 1, b - a + 1, t.cab.length).setValues(t.filas.slice(a, b + 1).map(fila)));
  SpreadsheetApp.flush(); limpiarCache_(t.sh.getName()); recordarEscrito_(t, t.filas);
}

/** Borra las filas que cumplen la condición. Si son pocas, borra solo esas filas; si son muchas, reescribe la hoja. */
function borrarFilas_(t, cond) {
  const idx = []; t.filas.forEach((f, i) => { if (cond(f)) idx.push(i); });
  if (!idx.length) return 0;
  if (idx.length <= 10 && t.sh.getMaxRows() - idx.length >= 3) {
    for (let k = idx.length - 1; k >= 0; k--) t.sh.deleteRow(idx[k] + 2);
    SpreadsheetApp.flush(); limpiarCache_(t.sh.getName()); recordarEscrito_(t, t.filas.filter(f => !cond(f)));
  } else { t.filas = t.filas.filter(f => !cond(f)); guardarTodo_(t); }
  return idx.length;
}

function agregar_(t, objs) {
  if (!objs.length) return;
  t.sh.getRange(t.sh.getLastRow() + 1, 1, objs.length, t.cab.length)
    .setValues(objs.map(o => t.cab.map(c => celda_(o[c]))));
  SpreadsheetApp.flush(); limpiarCache_(t.sh.getName()); recordarEscrito_(t, t.filas.concat(objs));
}

function config_() {
  const t = leer_(HOJA.CFG, CAB.CFG);
  const c = {};
  t.filas.forEach(f => c[String(f.CLAVE).trim()] = String(f.VALOR).trim());
  return c;
}

function reglas_() {
  return leer_(HOJA.REG, CAB.REG).filas
    .filter(r => String(r.PATRON).trim() && DECISIONES_REGLA.indexOf(String(r.DECISION).toUpperCase()) >= 0)
    .map(r => ({ patron: String(r.PATRON), decision: String(r.DECISION).toUpperCase(),
      item: String(r.ITEM || ''), categoria: String(r.CATEGORIA || '') }));
}

/** Persona que está usando la app, según su correo. Lanza error si no está autorizada. */
function usuario_() {
  const email = (Session.getActiveUser().getEmail() || '').toLowerCase();
  const c = config_();
  const persona = PERSONAS.find(p => String(c['EMAIL_' + p] || '').toLowerCase() === email && email);
  if (!persona) throw new Error('El correo ' + (email || '(desconocido)') +
    ' no está autorizado. Agréguenlo en la hoja Config de la planilla.');
  return { email: email, persona: persona };
}

function conLock_(fn) {
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) throw new Error('Otra persona está guardando cambios. Intenta de nuevo en unos segundos.');
  _sinCache = true;                                   // al guardar, siempre datos frescos de la hoja
  try { return fn(); } finally { _sinCache = false; lock.releaseLock(); }
}

/** Meses cerrados: { '2026-11': {por, fecha, hoja} } */
function cierres_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(HOJA.CIE);
  const c = {};
  if (sh) leer_(HOJA.CIE, CAB.CIE, true).filas.forEach(f => { if (String(f.MES)) c[String(f.MES)] = { por: f.CERRADO_POR,
    fecha: f.FECHA instanceof Date ? Utilities.formatDate(f.FECHA, TZ, 'yyyy-MM-dd HH:mm') : String(f.FECHA).replace('T', ' '), hoja: f.HOJA_RESUMEN }; });
  return c;
}
function asegurarAbierto_(mes, cerrados) {
  if ((cerrados || cierres_())[mes]) throw new Error('El mes ' + mes + ' está cerrado. Para cambiarlo, reábranlo en la pantalla Mes.');
}
function sumarMes_(mes, d) {
  let [y, m] = mes.split('-').map(Number); m += d;
  while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; }
  return y + '-' + String(m).padStart(2, '0');
}

function ahora_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); }
function mesDe_(fechaIso) { return String(fechaIso).slice(0, 7); }
/** Monto original del banco: va dentro del ID de los movimientos importados (persona|fuente|fecha|monto|detalle|n). */
// fecha original del banco (va en el ID; no cambia aunque se edite la fecha del movimiento)
function fechaBanco_(id, defecto) {
  const p = String(id || '').split('|');
  return p.length >= 6 && /^\d{4}-\d{2}-\d{2}$/.test(p[2]) ? p[2] : defecto;
}
function montoBanco_(id, defecto) {
  const p = String(id || '').split('|');
  if (p.length >= 6 && /^-?\d+$/.test(p[3])) return Number(p[3]);
  return Number(defecto) || 0;
}

function limpiarMov_(m) {
  return { id: m.ID, fecha: String(m.FECHA), mes: String(m.MES), persona: m.PERSONA, fuente: m.FUENTE,
    tipo: m.TIPO_PAGO, detalle: m.DETALLE, monto: Number(m.MONTO) || 0, estado: m.ESTADO, item: m.ITEM,
    categoria: m.CATEGORIA, nota: m.NOTA, sugerencia: m.SUGERENCIA, origen: m.ORIGEN,
    decididoPor: m.DECIDIDO_POR, reparto: reparto_(m.REPARTO), fijo: String(m.FIJO || ''), montoBanco: montoBanco_(m.ID, m.MONTO) };
}

/** % del monto que le corresponde a quien pagó (vacío = 50). */
function reparto_(v) {
  if (v === '' || v === null || v === undefined) return 50;
  const n = Number(v);
  return isNaN(n) ? 50 : Math.min(100, Math.max(0, n));
}

// ===================== API PARA LA INTERFAZ =====================

function apiInicio() {
  const u = usuario_();
  const movs = leer_(HOJA.MOV, CAB.MOV).filas;
  return { yo: u.persona, email: u.email, personas: PERSONAS, categorias: CATEGORIAS,
    mesActual: Utilities.formatDate(new Date(), TZ, 'yyyy-MM'),
    pendientes: movs.filter(m => m.ESTADO === 'PENDIENTE').length,
    fechaInicio: config_().FECHA_INICIO || '' };
}

/** Todo lo necesario para abrir la app en un solo pedido. */
function apiCarga() {
  const ini = apiInicio();
  return { ini: ini, pendientes: apiPendientes(), mes: datosMes_(ini.mesActual) };
}

function apiPendientes() {
  usuario_();
  const reglas = reglas_();
  return leer_(HOJA.MOV, CAB.MOV).filas.filter(m => m.ESTADO === 'PENDIENTE').map(m => {
    const o = limpiarMov_(m);
    const r = clasificar(o.detalle, reglas);
    o.tieneRegla = !!r;
    o.patron = claveComercio(o.detalle);
    return o;
  }).sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0);
}

/**
 * Guarda decisiones.
 * cambios: [{id, estado, item, categoria, monto?, mes?, persona?, nota?, recordar?, patron?}]
 */
function apiDecidir(cambios) {
  const u = usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.MOV, CAB.MOV);
    const porId = {}, idxMov = {}, cambiadas = [], reglasCambiadas = [];
    t.filas.forEach((f, i) => { porId[f.ID] = f; idxMov[f.ID] = i; });
    const aprende = cambios.some(c => c.recordar && c.estado !== 'PENDIENTE');
    const reg = aprende ? leer_(HOJA.REG, CAB.REG) : { filas: [] };      // Reglas solo se leen si hay algo que aprender
    const idxRegla = {};
    reg.filas.forEach((r, i) => idxRegla[norm(r.PATRON)] = i);
    let n = 0, reglasNuevas = 0;
    const cerrados = cierres_();
    cambios.forEach(c => {
      const f0 = porId[c.id];
      if (f0) { asegurarAbierto_(String(f0.MES), cerrados); if (c.mes) asegurarAbierto_(c.mes, cerrados); }
    });
    cambios.forEach(c => {
      const f = porId[c.id];
      const delOtro = c.estado === 'DEL OTRO';
      if (!f || (ESTADOS.indexOf(c.estado) < 0 && !delOtro)) return;
      f.ESTADO = delOtro ? 'COMPARTIDO' : c.estado;
      if (delOtro) f.REPARTO = 0;
      else if (c.reparto !== undefined && c.reparto !== '') f.REPARTO = reparto_(c.reparto) === 50 ? '' : reparto_(c.reparto);
      else if (c.estado !== 'COMPARTIDO') f.REPARTO = '';
      if (c.item !== undefined) f.ITEM = c.item;
      if (c.categoria !== undefined) f.CATEGORIA = c.categoria;
      if (c.monto !== undefined && c.monto !== '' && !isNaN(Number(c.monto)) && Number(c.monto) !== Number(f.MONTO)) {
        const banco = montoBanco_(f.ID, f.MONTO);
        f.MONTO = Number(c.monto);
        // se deja anotado el monto real del banco (para revisar y para el cruce con el estado de cuenta)
        if (c.nota === undefined && Number(c.monto) !== banco && String(f.NOTA || '').indexOf('Monto del banco') < 0)
          f.NOTA = ('Monto del banco: $' + fmtCLP(banco) + '. ' + (f.NOTA || '')).trim();
      }
      if (c.fecha && /^\d{4}-\d{2}-\d{2}$/.test(c.fecha)) f.FECHA = c.fecha;
      if (c.mes && /^\d{4}-\d{2}$/.test(c.mes)) f.MES = c.mes;
      if (c.persona && PERSONAS.indexOf(c.persona) >= 0) f.PERSONA = c.persona;
      if (c.nota !== undefined) f.NOTA = c.nota;
      if (c.fijo !== undefined) f.FIJO = String(c.fijo);   // '' = automático, '-' = ninguno, o el nombre del fijo
      f.DECIDIDO_POR = c.estado === 'PENDIENTE' ? '' : u.persona + ' ' + ahora_();
      n++; cambiadas.push(idxMov[c.id]);
      if (c.recordar && c.estado !== 'PENDIENTE') {
        const patron = String(c.patron || claveComercio(f.DETALLE)).trim();
        if (!patron) return;
        const conItem = c.estado === 'COMPARTIDO' || delOtro;
        const fila = [patron, c.estado, conItem ? (c.item || '') : '', conItem ? (c.categoria || '') : '', 'aprendida ' + ahora_().slice(0, 10), 'De: ' + f.DETALLE];
        const k = norm(patron);
        if (idxRegla[k] !== undefined) {
          const r = reg.filas[idxRegla[k]];
          r.DECISION = fila[1]; r.ITEM = fila[2] || r.ITEM; r.CATEGORIA = fila[3] || r.CATEGORIA;
        } else {
          const o = {}; CAB.REG.forEach((col, j) => o[col] = fila[j]);
          reg.filas.push(o); idxRegla[k] = reg.filas.length - 1; reglasNuevas++;
        }
        reglasCambiadas.push(idxRegla[k]);
      }
    });
    guardarFilas_(t, cambiadas);                       // solo las filas que cambiaron
    if (aprende) guardarFilas_(reg, reglasCambiadas);
    return { guardados: n, reglasNuevas: reglasNuevas };
  });
}

/** archivo: {nombre, b64, persona} -> resumen de la importación */
function apiImportarArchivo(archivo) {
  const u = usuario_();
  const blob = Utilities.newBlob(Utilities.base64Decode(archivo.b64), archivo.mime || 'application/octet-stream', archivo.nombre);
  const res = leerBlob_(blob);
  if (!res) throw new Error('No reconocí el formato de "' + archivo.nombre + '". ¿Es la descarga original del banco?');
  const persona = res.persona || archivo.persona || u.persona;
  return guardarImportados_(res.movimientos, persona, res.fuente, res.tipo, u, archivo.nombre);
}

/** pegado: {texto, persona} — tabla copiada de la web de la tarjeta Santander */
function apiImportarPegado(pegado) {
  const u = usuario_();
  if (esCuentasPagadas(pegado.texto)) {
    const movs = parsearCuentasPagadas(pegado.texto, ahora_().slice(0, 10));
    if (!movs.length) throw new Error('No encontré cuentas pagadas en el texto pegado.');
    return guardarImportados_(movs, pegado.persona || u.persona, 'Santander CC', 'DEBITO', u, 'cuentas pagadas');
  }
  const filas = String(pegado.texto || '').split(/\r?\n/).map(l => l.split('\t'));
  const movs = parsearPegadoSantander(filas, TZ);
  if (!movs.length) throw new Error('No encontré movimientos en el texto pegado.');
  return guardarImportados_(movs, pegado.persona || u.persona, 'Santander TC', 'CREDITO', u, 'texto pegado');
}

function guardarImportados_(movimientos, persona, fuente, tipo, u, origenNombre) {
  return conLock_(() => {
    const t = leer_(HOJA.MOV, CAB.MOV);
    const ya = new Set(t.filas.map(f => String(f.ID)));
    const desde = config_().FECHA_INICIO || '0000-00-00';
    const reglas = reglas_();
    // índice para avisar posibles duplicados con gastos ingresados a mano
    const manuales = {};
    t.filas.filter(f => f.ORIGEN === 'MANUAL' || f.ORIGEN === 'FIJO')
      .forEach(f => manuales[[f.PERSONA, f.MES, Number(f.MONTO)].join('|')] = f.ITEM);
    // índice para avisar duplicados aunque el texto del banco cambie (misma persona, fecha, monto y banco)
    const parecidos = {};
    t.filas.forEach(f => parecidos[[f.PERSONA, String(f.FECHA), Number(f.MONTO), String(f.FUENTE).replace(/ \(.*\)$/, '')].join('|')] = f.DETALLE);
    const cerrados = cierres_();
    const nuevos = [];
    const lote = Utilities.getUuid().slice(0, 8) + '|' + origenNombre;
    let duplicados = 0, antiguos = 0, posibles = 0, corregidos = 0, enProceso = 0;
    const soloLetras = s => norm(s).replace(/[^A-Z0-9]/g, ''), usadosProceso = new Set();
    const diasEntre = (a, b) => Math.abs((new Date(a) - new Date(b)) / 864e5);
    const porId = {}; t.filas.forEach((f, i) => porId[String(f.ID)] = i);
    const cambiadas = [];
    asignarIds(movimientos, persona, fuente).forEach(m => {
      if (m.fecha < desde) { antiguos++; return; }
      if (ya.has(m.id)) { duplicados++; return; }
      // Devolución que una versión anterior importó como gasto (mismo ID pero con monto positivo): se corrige en su lugar
      if (m.monto < 0) {
        const idViejo = m.id.replace('|' + m.monto + '|', '|' + (-m.monto) + '|');
        const i = porId[idViejo];
        if (i !== undefined && !ya.has(m.id)) {
          const f = t.filas[i];
          asegurarAbierto_(String(f.MES), cerrados);
          f.ID = m.id; f.MONTO = -Math.abs(Number(f.MONTO));
          f.NOTA = ('Corregido: es una devolución (antes figuraba como gasto). ' + (f.NOTA || '')).trim();
          ya.add(m.id); cambiadas.push(i); corregidos++; return;
        }
      }
      // Compra "en proceso" que ahora llega confirmada: BancoEstado la muestra primero como "KSCompra ..." y,
      // cuando la confirma, como "KS*COMPRA ..." con otra fecha (1 a 3 días). Es la misma compra: no se vuelve a importar.
      // (Falabella hace lo contrario: en proceso termina en "*" y confirmada sin "*"). Basta que solo una de las dos tenga "*".
      {
        const conAst = String(m.detalle).indexOf('*') >= 0;
        const k = t.filas.findIndex((f, j) => !usadosProceso.has(j) && f.PERSONA === persona && f.FUENTE === fuente &&
          (String(f.DETALLE).indexOf('*') >= 0) !== conAst && montoBanco_(f.ID, f.MONTO) === m.monto &&
          soloLetras(f.DETALLE) === soloLetras(m.detalle) && diasEntre(fechaBanco_(f.ID, f.FECHA), m.fecha) <= 4);
        if (k >= 0) { usadosProceso.add(k); enProceso++; return; }
      }
      // Pago de cuenta (luz, agua, autopista…): "Cuentas Pagadas" pegado y la cartola de la cuenta corriente
      // muestran el mismo pago con distinta fecha y texto. Mismo monto, misma empresa y ≤10 días (o el mismo
      // vencimiento) = es el mismo pago: no se vuelve a importar.
      if (/^PAGO EN LINEA /.test(norm(m.detalle))) {
        const empresa = d => (norm(d).replace(/^PAGO EN LINEA /, '').match(/[A-Z]{3,}/) || [''])[0];
        const vence = n => (String(n || '').match(/vence (\d{1,2}\/\d{1,2}\/\d{4})/) || [])[1];
        const e = empresa(m.detalle), v = vence(m.nota);
        const k = !e ? -1 : t.filas.findIndex(f => f.PERSONA === persona && f.FUENTE === fuente && montoBanco_(f.ID, f.MONTO) === m.monto &&
          /^PAGO EN LINEA /.test(norm(f.DETALLE)) && empresa(f.DETALLE) === e &&
          (diasEntre(fechaBanco_(f.ID, f.FECHA), m.fecha) <= 10 || (v && vence(f.NOTA) === v)));
        if (k >= 0) { duplicados++; return; }
      }
      ya.add(m.id);
      const r = clasificar(m.detalle, reglas);
      let nota = m.nota || '';
      const man = manuales[[persona, mesDe_(m.fecha), m.monto].join('|')];
      if (man) nota = ('¿Ya ingresado a mano como "' + man + '"? ' + nota).trim();
      const claveP = [persona, m.fecha, m.monto, fuente].join('|');
      const parecido = parecidos[claveP] && norm(parecidos[claveP]) !== norm(m.detalle) ? parecidos[claveP] : '';
      if (parecido) { posibles++; nota = ('¿Duplicado? Ya existe "' + parecido + '" con la misma fecha y monto. ' + nota).trim(); }
      parecidos[claveP] = m.detalle;
      let mes = mesDe_(m.fecha);
      if (cerrados[mes]) { let x = mes; while (cerrados[x]) x = sumarMes_(x, 1);
        nota = ('Mes ' + mes + ' cerrado: se cuenta en ' + x + '. ' + nota).trim(); mes = x; }
      nuevos.push({ ID: m.id, FECHA: m.fecha, MES: mes, PERSONA: persona, FUENTE: fuente,
        TIPO_PAGO: tipo, DETALLE: m.detalle, MONTO: m.monto, ESTADO: 'PENDIENTE',
        ITEM: r && r.item ? r.item : tituloComercio(m.detalle), CATEGORIA: r ? r.categoria : '',
        NOTA: nota, SUGERENCIA: r && r.decision !== 'PREGUNTAR' && !man && !parecido ? r.decision : '',
        ORIGEN: 'CARTOLA', IMPORTADO: u.persona + ' ' + ahora_(), DECIDIDO_POR: '', LOTE: lote });
    });
    if (cambiadas.length) guardarFilas_(t, cambiadas);
    agregar_(t, nuevos);
    return { archivo: origenNombre, fuente: fuente, persona: persona, nuevos: nuevos.length,
      duplicados: duplicados, antiguos: antiguos, posibles: posibles, corregidos: corregidos, enProceso: enProceso };
  });
}

function leerBlob_(blob) {
  const meta = { mimeType: MimeType.GOOGLE_SHEETS };
  let id;
  if (typeof Drive.Files.create === 'function') { meta.name = '_tmp_roma_' + blob.getName(); id = Drive.Files.create(meta, blob).id; }
  else { meta.title = '_tmp_roma_' + blob.getName(); id = Drive.Files.insert(meta, blob, { convert: true }).id; }
  try {
    const ss = SpreadsheetApp.openById(id);
    for (const hoja of ss.getSheets()) {
      const res = parsearCartola(hoja.getDataRange().getValues(), ss.getSpreadsheetTimeZone());
      if (res) return res;
    }
    return null;
  } finally {
    DriveApp.getFileById(id).setTrashed(true);
  }
}

/**
 * Guarda y, en el mismo pedido, devuelve los datos frescos de la vista (mes y/o pendientes).
 * Así la app no tiene que hacer un segundo pedido después de guardar.
 */
const GUARDADOS_ = { apiDecidir: (a) => apiDecidir(a[0]), apiAgregarManual: (a) => apiAgregarManual(a[0]),
  apiEliminar: (a) => apiEliminar(a[0]), apiRegistrarSaldo: (a) => apiRegistrarSaldo(a[0]),
  apiEliminarSaldo: (a) => apiEliminarSaldo(a[0]), apiDividirCuotas: (a) => apiDividirCuotas(a[0], a[1]) };
function apiGuardar(fn, args, vista) {
  if (!GUARDADOS_[fn]) throw new Error('Acción desconocida: ' + fn);
  const r = GUARDADOS_[fn](args || []);
  const v = {};
  try {
    if (vista && vista.mes && /^\d{4}-\d{2}$/.test(vista.mes)) v.mes = datosMes_(vista.mes);
    if (vista && vista.pend) v.pend = apiPendientes();
  } catch (e) { /* si falla, la app vuelve a pedir los datos */ }
  return { r: r, vista: v };
}

/** Datos de un mes: compartidos, balance, saldos y fijos pendientes. */
function apiMes(mes) {
  usuario_();
  return datosMes_(mes);
}

function datosMes_(mes) {
  const todos = leer_(HOJA.MOV, CAB.MOV).filas;
  const movs = todos.filter(m => String(m.MES) === mes).map(limpiarMov_);
  const mesAnt = sumarMes_(mes, -1), anterior = {};
  todos.filter(m => String(m.MES) === mesAnt && m.ESTADO === 'COMPARTIDO')
    .forEach(m => { const c = m.CATEGORIA || 'SIN CATEGORÍA'; anterior[c] = (anterior[c] || 0) + Number(m.MONTO); });
  const presupuesto = {};
  if (SpreadsheetApp.getActive().getSheetByName(HOJA.PRE))
    leer_(HOJA.PRE, CAB.PRE).filas.forEach(p => { if (String(p.CATEGORIA)) presupuesto[String(p.CATEGORIA)] = Number(p.MONTO_MENSUAL) || 0; });
  const comp = movs.filter(m => m.estado === 'COMPARTIDO');
  const total = {}, corresponde = {}; PERSONAS.forEach(p => { total[p] = 0; corresponde[p] = 0; });
  comp.forEach(m => {
    const otro = PERSONAS.find(p => p !== m.persona);
    total[m.persona] = (total[m.persona] || 0) + m.monto;
    corresponde[m.persona] += m.monto * m.reparto / 100;
    corresponde[otro] += m.monto * (100 - m.reparto) / 100;
  });
  const saldos = leer_(HOJA.SAL, CAB.SAL).filas.filter(s => String(s.MES) === mes)
    .map(s => ({ id: s.ID, de: s.DE, para: s.PARA, monto: Number(s.MONTO), fecha: String(s.FECHA), nota: s.NOTA }));
  const fijos = leer_(HOJA.FIJ, CAB.FIJ).filas.filter(f => f.ACTIVO === true || String(f.ACTIVO).toUpperCase() === 'TRUE')
    .map(f => ({ nombre: String(f.NOMBRE), persona: String(f.PERSONA).toUpperCase(), categoria: f.CATEGORIA,
      montoRef: Number(f.MONTO_REF) || 0, patron: String(f.PATRON || '') }))
    .filter(f => f.nombre);
  vincularFijos_(fijos, movs);
  return { mes: mes, movimientos: movs, total: total, corresponde: corresponde, balance: balance_(comp, saldos), saldos: saldos,
    fijos: fijos, fijosPendientes: fijos.filter(f => !f.movs.length), categorias: CATEGORIAS,
    cierre: cierres_()[mes] || null, anterior: anterior, mesAnterior: mesAnt, presupuesto: presupuesto };
}

/**
 * Asocia cada gasto fijo con los movimientos del mes que lo pagan.
 * 1) Vínculo manual: el movimiento tiene FIJO = nombre del fijo (elegido en Editar o "Vincular").
 * 2) Automático (FIJO vacío): el ítem se llama igual que el fijo o el detalle contiene su patrón.
 * FIJO = '-' marca un movimiento como "no es fijo". Solo cuentan COMPARTIDO y PENDIENTE.
 * Deja en cada fijo: movs (ids), monto y estado; y en cada movimiento: fijoAsignado.
 */
function vincularFijos_(fijos, movs) {
  const vivos = movs.filter(m => m.estado === 'COMPARTIDO' || m.estado === 'PENDIENTE');
  const usado = new Set();
  fijos.forEach(f => { f.movs = []; f.monto = 0; });
  // primero los vínculos manuales
  vivos.forEach(m => {
    const f = m.fijo && m.fijo !== '-' ? fijos.find(x => norm(x.nombre) === norm(m.fijo)) : null;
    if (f) { f.movs.push(m.id); usado.add(m.id); }
  });
  // luego los automáticos: por patrón siempre (así se suman los pagos en partes, ej. Anita semana a semana);
  // por nombre del ítem, solo si el fijo no tiene vínculo manual
  fijos.forEach(f => {
    const conManual = f.movs.length > 0;
    vivos.forEach(m => {
      if (usado.has(m.id) || m.fijo) return;
      const porPatron = f.patron && norm(m.detalle).indexOf(norm(f.patron)) >= 0;
      const porNombre = !conManual && norm(m.item) === norm(f.nombre);
      if (porPatron || porNombre) { f.movs.push(m.id); usado.add(m.id); }
    });
  });
  const porId = {}; movs.forEach(m => porId[m.id] = m);
  fijos.forEach(f => {
    f.movs.forEach(id => { porId[id].fijoAsignado = f.nombre; if (!porId[id].categoria && f.categoria) porId[id].categoria = f.categoria; if (porId[id].estado === 'COMPARTIDO') f.monto += porId[id].monto; });
    f.estado = !f.movs.length ? 'PENDIENTE' : f.movs.some(id => porId[id].estado === 'PENDIENTE') ? 'POR REVISAR' : 'OK';
  });
}

/**
 * Balance del mes. Por cada gasto compartido, el que NO pagó le debe al que pagó la parte que le
 * corresponde: monto × (100 − REPARTO) / 100. Con REPARTO 50 es el clásico 50/50; con 0, el otro
 * debe el 100 %. movs: [{persona, monto, reparto}]. Se descuentan los pagos registrados.
 */
function balance_(movs, saldos) {
  const [a, b] = PERSONAS;
  let neto = 0;                                   // > 0: b le debe a a
  movs.forEach(m => {
    const parteOtro = m.monto * (100 - m.reparto) / 100;
    neto += m.persona === a ? parteOtro : -parteOtro;
  });
  const deudor = neto > 0 ? b : a, acreedor = neto > 0 ? a : b;
  const deuda = Math.round(Math.abs(neto));
  const pagado = saldos.reduce((s, x) => s + (x.de === deudor && x.para === acreedor ? x.monto :
    x.de === acreedor && x.para === deudor ? -x.monto : 0), 0);
  return { deudor: deudor, acreedor: acreedor, deuda: deuda, pagado: pagado, pendiente: deuda - pagado };
}

/** Gasto ingresado a mano (o fijo confirmado). g: {fecha, persona, item, categoria, monto, nota, origen} */
function apiAgregarManual(g) {
  const u = usuario_();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(g.fecha)) throw new Error('Fecha inválida');
  if (!Number(g.monto)) throw new Error('Monto inválido');
  asegurarAbierto_(g.mes || mesDe_(g.fecha));
  return conLock_(() => {
    const t = leer_(HOJA.MOV, CAB.MOV);
    const id = 'M|' + Utilities.getUuid();
    agregar_(t, [{ ID: id, FECHA: g.fecha, MES: g.mes || mesDe_(g.fecha), PERSONA: g.persona || u.persona,
      FUENTE: 'Manual', TIPO_PAGO: g.tipo || '', DETALLE: g.item, MONTO: Number(g.monto),
      ESTADO: 'COMPARTIDO', ITEM: g.item, CATEGORIA: g.categoria || '', NOTA: g.nota || '', SUGERENCIA: '',
      ORIGEN: g.origen === 'FIJO' ? 'FIJO' : 'MANUAL', IMPORTADO: u.persona + ' ' + ahora_(),
      DECIDIDO_POR: u.persona + ' ' + ahora_(),
      REPARTO: g.reparto === undefined || g.reparto === '' || reparto_(g.reparto) === 50 ? '' : reparto_(g.reparto),
      FIJO: g.fijo || '' }]);
    return id;
  });
}

/** Borra movimientos (manuales o del banco). Los del banco se pueden volver a importar después. */
function apiEliminar(ids) {
  usuario_();
  ids = [].concat(ids);
  return conLock_(() => {
    const t = leer_(HOJA.MOV, CAB.MOV);
    const set = new Set(ids);
    const cerrados = cierres_();
    t.filas.filter(f => set.has(f.ID)).forEach(f => asegurarAbierto_(String(f.MES), cerrados));
    return borrarFilas_(t, f => set.has(f.ID));
  });
}

/** Clave de importación: LOTE, o para filas antiguas sin lote, quién/cuándo/fuente. */
function claveLote_(f) {
  return String(f.LOTE || '') || [f.IMPORTADO, f.FUENTE, f.PERSONA].join(' · ');
}

/** Últimas importaciones (para poder deshacerlas). */
function apiLotes() {
  usuario_();
  const g = {};
  leer_(HOJA.MOV, CAB.MOV).filas.filter(f => f.ORIGEN === 'CARTOLA').forEach(f => {
    const k = claveLote_(f);
    const x = g[k] || (g[k] = { lote: k, archivo: String(f.LOTE || '').split('|').slice(1).join('|') || '(importación anterior)',
      fuente: f.FUENTE, persona: f.PERSONA, importado: String(f.IMPORTADO), total: 0, pendientes: 0, desde: f.FECHA, hasta: f.FECHA });
    x.total++; if (f.ESTADO === 'PENDIENTE') x.pendientes++;
    if (f.FECHA < x.desde) x.desde = f.FECHA; if (f.FECHA > x.hasta) x.hasta = f.FECHA;
  });
  return Object.values(g).sort((a, b) => a.importado < b.importado ? 1 : -1).slice(0, 40);
}

/** Deshace una importación: borra todos sus movimientos (también los ya decididos). */
function apiDeshacerLote(lote) {
  usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.MOV, CAB.MOV);
    const antes = t.filas.length;
    const cerrados = cierres_();
    t.filas.filter(f => f.ORIGEN === 'CARTOLA' && claveLote_(f) === lote && f.ESTADO !== 'PENDIENTE')
      .forEach(f => asegurarAbierto_(String(f.MES), cerrados));
    t.filas = t.filas.filter(f => !(f.ORIGEN === 'CARTOLA' && claveLote_(f) === lote));
    guardarTodo_(t);
    return antes - t.filas.length;
  });
}

function apiRegistrarSaldo(s) {
  const u = usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.SAL, CAB.SAL);
    agregar_(t, [{ ID: Utilities.getUuid(), MES: s.mes, DE: s.de, PARA: s.para, MONTO: Number(s.monto),
      FECHA: s.fecha, NOTA: s.nota || '', REGISTRADO_POR: u.persona + ' ' + ahora_() }]);
    return true;
  });
}

function apiEliminarSaldo(id) {
  usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.SAL, CAB.SAL);
    borrarFilas_(t, x => x.ID === id);
    return true;
  });
}

function apiReglas() {
  usuario_();
  return leer_(HOJA.REG, CAB.REG).filas.filter(r => String(r.PATRON).trim())
    .map(r => ({ patron: String(r.PATRON), decision: String(r.DECISION), item: String(r.ITEM || ''),
      categoria: String(r.CATEGORIA || ''), origen: String(r.ORIGEN || ''), comentario: String(r.COMENTARIO || '') }));
}

/** Reemplaza la lista completa de reglas (la interfaz envía la tabla editada). */
function apiGuardarReglas(lista) {
  usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.REG, CAB.REG);
    t.filas = lista.filter(r => String(r.patron).trim()).map(r => ({ PATRON: String(r.patron).trim(),
      DECISION: String(r.decision).toUpperCase(), ITEM: r.item || '', CATEGORIA: r.categoria || '',
      ORIGEN: r.origen || 'manual', COMENTARIO: r.comentario || '' }));
    guardarTodo_(t);
    return t.filas.length;
  });
}

function apiFijos() {
  usuario_();
  return leer_(HOJA.FIJ, CAB.FIJ).filas.filter(f => String(f.NOMBRE).trim()).map(f => ({ nombre: String(f.NOMBRE),
    persona: String(f.PERSONA), categoria: String(f.CATEGORIA || ''), montoRef: Number(f.MONTO_REF) || 0,
    patron: String(f.PATRON || ''), activo: f.ACTIVO === true || String(f.ACTIVO).toUpperCase() === 'TRUE' }));
}

function apiGuardarFijos(lista) {
  usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.FIJ, CAB.FIJ);
    t.filas = lista.filter(f => String(f.nombre).trim()).map(f => ({ NOMBRE: f.nombre, PERSONA: f.persona,
      CATEGORIA: f.categoria, MONTO_REF: Number(f.montoRef) || 0, PATRON: f.patron || '', ACTIVO: !!f.activo }));
    guardarTodo_(t);
    return t.filas.length;
  });
}

/** Resumen de los últimos n meses: totales por persona, balance y categorías. */
function apiResumen(n) {
  usuario_();
  const movs = leer_(HOJA.MOV, CAB.MOV).filas.filter(m => m.ESTADO === 'COMPARTIDO');
  const saldos = leer_(HOJA.SAL, CAB.SAL).filas;
  const meses = Array.from(new Set(movs.map(m => String(m.MES)))).sort().reverse().slice(0, n || 12);
  return meses.map(mes => {
    const total = {}; PERSONAS.forEach(p => total[p] = 0);
    const cat = {};
    const delMes = movs.filter(m => String(m.MES) === mes).map(limpiarMov_);
    delMes.forEach(m => {
      total[m.persona] = (total[m.persona] || 0) + m.monto;
      const c = m.categoria || 'SIN CATEGORÍA';
      cat[c] = (cat[c] || 0) + m.monto;
    });
    const s = saldos.filter(x => String(x.MES) === mes).map(x => ({ de: x.DE, para: x.PARA, monto: Number(x.MONTO) }));
    return { mes: mes, total: total, balance: balance_(delMes, s), categorias: cat };
  });
}

// ===================== ESTADO DE CUENTA (PDF) =====================

/**
 * Cruza un estado de cuenta de tarjeta Santander con lo que hay en la app.
 * lineas: texto del PDF (una línea por renglón; lo extrae el navegador con pdf.js).
 * Cada movimiento del PDF queda: OK (ya está), FALTA (no está), ANTERIOR (antes de FECHA_INICIO) o PAGO.
 * También devuelve los movimientos de la app de esa tarjeta y período que NO están en el PDF (sobran).
 */
function apiCruzarEstado(datos) {
  const u = usuario_();
  const est = parsearEstadoCuenta(datos.lineas || []);
  if (!est) throw new Error('No reconocí el PDF como estado de cuenta de tarjeta (Santander o BancoEstado).');
  const persona = PERSONAS.find(p => norm(est.titular).indexOf(p) >= 0) || datos.persona || u.persona;
  const desdeApp = config_().FECHA_INICIO || '0000-00-00';
  const app = leer_(HOJA.MOV, CAB.MOV).filas.map(limpiarMov_)
    .filter(m => m.persona === persona && m.fuente === est.fuente);
  const usados = new Set();
  const dias = (a, b) => Math.abs((new Date(a) - new Date(b)) / 864e5);
  const filas = est.movimientos.map((p, i) => {
    const f = { i: i, fecha: p.fecha, detalle: p.detalle, monto: p.monto, tipo: p.tipo, cuota: p.cuota,
      montoTotal: p.montoTotal, tarjeta: p.tarjeta, estado: '', app: null };
    if (p.tipo === 'PAGO') {                          // el pago de la tarjeta: se marca el movimiento de la app para que no "sobre"
      const pg = app.find(m => !usados.has(m.id) && Math.abs(m.montoBanco) === Math.abs(p.monto) && dias(m.fecha, p.fecha) <= 4);
      if (pg) usados.add(pg.id);
      f.estado = 'PAGO'; return f; }
    // fecha que tendría en la app: las cuotas se cuentan en el mes del estado de cuenta
    const fechaApp = p.tipo === 'CUOTA' ? est.fechaEstado : p.fecha;
    f.fechaApp = fechaApp;
    // se compara con el monto del banco (aunque en la app lo hayan cambiado)
    const cand = app.filter(m => !usados.has(m.id) && Math.abs(m.montoBanco) === Math.abs(p.monto) &&
        (Math.sign(m.montoBanco) === Math.sign(p.monto) || p.tipo === 'ABONO') && dias(m.fecha, fechaApp) <= (p.tipo === 'CUOTA' || p.tipo === 'CARGO BANCO' ? 31 : 4))
      .sort((a, b) => (Math.sign(b.montoBanco) === Math.sign(p.monto)) - (Math.sign(a.montoBanco) === Math.sign(p.monto)) ||
        dias(a.fecha, fechaApp) - dias(b.fecha, fechaApp) || (norm(a.detalle) === norm(p.detalle) ? -1 : 1));
    if (cand.length) { usados.add(cand[0].id); f.estado = 'OK';
      f.app = { id: cand[0].id, item: cand[0].item, estado: cand[0].estado, detalle: cand[0].detalle, monto: cand[0].monto }; }
    else f.estado = fechaApp < desdeApp ? 'ANTERIOR' : 'FALTA';
    return f;
  });
  const desde = est.desde || '0000-00-00', hasta = est.hasta || '9999-99-99';
  // el último día del período suele facturarse en el estado siguiente: se excluye de los sobrantes
  const sobran = app.filter(m => !usados.has(m.id) && m.fecha >= desde && m.fecha < hasta && m.fecha >= desdeApp)
    .map(m => ({ id: m.id, fecha: m.fecha, detalle: m.detalle, item: m.item, monto: m.monto, estado: m.estado }));
  const suma = est.movimientos.filter(p => p.tipo !== 'PAGO').reduce((s, p) => s + p.monto, 0);
  return { persona: persona, banco: est.banco, titular: est.titular, fechaEstado: est.fechaEstado, desde: est.desde, hasta: est.hasta,
    totalFacturado: est.totalFacturado, sumaLeida: suma, cuadra: Math.round(suma) === Math.round(est.totalFacturado),
    filas: filas, sobran: sobran, desdeApp: desdeApp };
}

/** Importa a Revisar los movimientos del PDF elegidos (índices de apiCruzarEstado). */
function apiImportarEstado(datos) {
  const u = usuario_();
  const est = parsearEstadoCuenta(datos.lineas || []);
  if (!est) throw new Error('No reconocí el PDF.');
  const persona = PERSONAS.find(p => norm(est.titular).indexOf(p) >= 0) || datos.persona || u.persona;
  const elegidos = new Set(datos.indices || []);
  const movs = est.movimientos.filter((p, i) => elegidos.has(i) && p.tipo !== 'PAGO').map(p => p.tipo === 'CUOTA'
    ? { fecha: est.fechaEstado, detalle: p.detalle + ' · cuota ' + p.cuota, monto: p.monto,
        nota: 'Cuota ' + p.cuota + ' de una compra de $' + fmtCLP(p.montoTotal) + ' del ' + p.fecha.split('-').reverse().join('/') }
    : { fecha: p.fecha, detalle: p.detalle, monto: p.monto, nota: p.tipo === 'CARGO BANCO' ? 'Cargo del banco' : '' });
  if (!movs.length) throw new Error('No elegiste movimientos.');
  return guardarImportados_(movs, persona, est.fuente, 'CREDITO', u, 'Estado de cuenta ' + est.banco + ' ' + est.fechaEstado);
}

// ===================== CUOTAS =====================

/** Divide un movimiento en n cuotas: el original queda como cuota 1 y se crean las siguientes en los meses que vienen. */
function apiDividirCuotas(id, n) {
  const u = usuario_();
  n = Math.floor(Number(n));
  if (!(n >= 2 && n <= 48)) throw new Error('Número de cuotas inválido (2 a 48).');
  return conLock_(() => {
    const t = leer_(HOJA.MOV, CAB.MOV);
    const f = t.filas.find(x => x.ID === id);
    if (!f) throw new Error('No encontré el movimiento.');
    if (/^Cuota \d+\/\d+/.test(String(f.NOTA))) throw new Error('Este movimiento ya está dividido en cuotas.');
    const cerrados = cierres_();
    const total = Number(f.MONTO), base = Math.round(total / n);
    for (let k = 0; k < n; k++) asegurarAbierto_(sumarMes_(String(f.MES), k), cerrados);
    const notaOrig = String(f.NOTA || '');
    f.MONTO = base;
    f.NOTA = ('Cuota 1/' + n + ' de $' + fmtCLP(total) + '. ' + notaOrig).trim();
    const dia = Math.min(Number(String(f.FECHA).slice(8)), 28);
    const nuevas = [];
    for (let k = 1; k < n; k++) {
      const mes = sumarMes_(String(f.MES), k);
      const o = Object.assign({}, f, { ID: 'C|' + id + '|' + (k + 1), FECHA: mes + '-' + String(dia).padStart(2, '0'), MES: mes,
        MONTO: k === n - 1 ? total - base * (n - 1) : base, NOTA: 'Cuota ' + (k + 1) + '/' + n + ' de $' + fmtCLP(total),
        ORIGEN: 'CUOTA', LOTE: '', IMPORTADO: u.persona + ' ' + ahora_() });
      nuevas.push(o);
    }
    t.filas = t.filas.concat(nuevas);
    guardarTodo_(t);
    return { cuotas: n, valor: base };
  });
}

// ===================== CIERRE DE MES =====================

function apiCerrarMes(mes, opciones) {
  const u = usuario_();
  opciones = opciones || {};
  return conLock_(() => {
    if (cierres_()[mes]) throw new Error('El mes ya está cerrado.');
    const D = datosMes_(mes);
    const pend = D.movimientos.filter(m => m.estado === 'PENDIENTE').length;
    if (pend && !opciones.forzar) throw new Error('Quedan ' + pend + ' movimientos por revisar en ' + mes + '. Revísalos o confirma el cierre igual.');
    const hoja = escribirResumenMes_(mes, D);
    const t = leer_(HOJA.CIE, CAB.CIE);
    agregar_(t, [{ MES: mes, CERRADO_POR: u.persona, FECHA: ahora_(), HOJA_RESUMEN: hoja }]);
    let correo = false;
    if (opciones.correo !== false) { try { enviarResumenMes_(mes, D, u.persona); correo = true; } catch (e) { correo = false; } }
    return { hoja: hoja, correo: correo };
  });
}

function apiReabrirMes(mes) {
  usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.CIE, CAB.CIE);
    t.filas = t.filas.filter(f => String(f.MES) !== mes);
    guardarTodo_(t);
    return true;
  });
}

const MESES_CORTOS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function nombreMes_(mes) { const [y, m] = mes.split('-'); return MESES_LARGOS[Number(m) - 1] + ' ' + y; }

/** Hoja "RoMa NOV26" con el formato de la planilla de siempre: fijos arriba y el resto abajo. */
function escribirResumenMes_(mes, D) {
  const ss = SpreadsheetApp.getActive();
  const [y, m] = mes.split('-');
  const nombre = 'RoMa ' + MESES_CORTOS[Number(m) - 1] + y.slice(2);
  const vieja = ss.getSheetByName(nombre);
  if (vieja) ss.deleteSheet(vieja);
  const sh = ss.insertSheet(nombre, ss.getSheets().length);
  const [A, B] = PERSONAS, bal = D.balance;
  const porId = {}; D.movimientos.forEach(x => porId[x.id] = x);
  const enFijo = new Set();
  const filas = [];
  const fila = (x, fijo) => [x.item || x.detalle, x.detalle + ' · ' + x.fuente, x.tipo || '', x.categoria || '',
    Number(String(x.fecha).slice(8)), x.monto < 0 ? -x.monto : '', x.monto > 0 ? x.monto : '', x.persona,
    x.reparto === 50 ? '50/50' : x.reparto === 0 ? '100% ' + PERSONAS.find(p => p !== x.persona) : x.persona + ' ' + x.reparto + '%',
    fijo || '', x.nota || ''];
  D.fijos.forEach(f => {
    const ms = f.movs.map(id => porId[id]).filter(x => x.estado === 'COMPARTIDO');
    if (!ms.length) filas.push([f.nombre, '(sin movimiento este mes)', '', f.categoria || '', '', '', '', f.persona, '', f.nombre, 'Pendiente']);
    ms.forEach(x => { enFijo.add(x.id); filas.push(fila(x, f.nombre)); });
  });
  const nFijos = filas.length;
  D.movimientos.filter(x => x.estado === 'COMPARTIDO' && !enFijo.has(x.id)).sort((a, b) => a.fecha < b.fecha ? -1 : 1)
    .forEach(x => filas.push(fila(x, '')));
  const total = (D.total[A] || 0) + (D.total[B] || 0);
  sh.getRange('B2').setValue('RoMa · ' + nombreMes_(mes)).setFontSize(14).setFontWeight('bold');
  sh.getRange('B4:F7').setValues([
    ['', A, B, 'TOTAL', ''],
    ['PAGÓ', D.total[A] || 0, D.total[B] || 0, total, ''],
    ['LE CORRESPONDE', Math.round(D.corresponde[A] || 0), Math.round(D.corresponde[B] || 0), '', ''],
    ['RESULTADO', bal.deuda ? bal.deudor + ' le debe a ' + bal.acreedor : 'A mano', bal.deuda, 'Pagado: $' + fmtCLP(bal.pagado), 'Falta: $' + fmtCLP(bal.pendiente)]]);
  sh.getRange('B4:F4').setFontWeight('bold'); sh.getRange('B5:B7').setFontWeight('bold');
  const cab = ['ITEM', 'DESCRIPCION', 'TIPO PAGO', 'CATEGORIA', 'FECHA', 'MONTO INGRESO', 'MONTO GASTO', 'PROVEEDOR', 'REPARTO', 'FIJO', 'NOTA'];
  sh.getRange(10, 2, 1, cab.length).setValues([cab]).setFontWeight('bold').setBackground('#1f3864').setFontColor('white');
  if (filas.length) sh.getRange(11, 2, filas.length, cab.length).setValues(filas.map(r => r.map(celda_)));
  if (nFijos) sh.getRange(11, 2, nFijos, cab.length).setBackground('#eef3fb');
  sh.getRange('C5:E7').setNumberFormat('$#,##0'); sh.getRange(11, 7, Math.max(filas.length, 1), 2).setNumberFormat('$#,##0');
  if (D.saldos.length) {
    const r0 = 13 + filas.length;
    sh.getRange(r0, 2).setValue('PAGOS REGISTRADOS').setFontWeight('bold');
    sh.getRange(r0 + 1, 2, D.saldos.length, 4).setValues(D.saldos.map(x => [x.de + ' → ' + x.para, x.fecha, x.monto, x.nota || '']));
  }
  sh.autoResizeColumns(2, cab.length);
  return nombre;
}

function enviarResumenMes_(mes, D, quien) {
  const c = config_();
  const para = PERSONAS.map(p => c['EMAIL_' + p]).filter(Boolean).join(',');
  if (!para) return;
  const [A, B] = PERSONAS, bal = D.balance, $ = n => '$' + fmtCLP(Math.abs(n)) ;
  const cats = {}; D.movimientos.filter(m => m.estado === 'COMPARTIDO').forEach(m => cats[m.categoria || 'SIN CATEGORÍA'] = (cats[m.categoria || 'SIN CATEGORÍA'] || 0) + m.monto);
  const url = urlApp_();
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1d2433">' +
    '<h2 style="margin:0 0 8px">RoMa · Cierre de ' + nombreMes_(mes) + '</h2>' +
    '<p>' + cap_(A) + ' pagó <b>' + $(D.total[A] || 0) + '</b> · ' + cap_(B) + ' pagó <b>' + $(D.total[B] || 0) + '</b></p>' +
    '<p style="font-size:18px">' + (bal.deuda ? '<b>' + cap_(bal.deudor) + ' le debe a ' + cap_(bal.acreedor) + ' ' + $(bal.deuda) + '</b>' +
      (bal.pagado ? ' (pagado ' + $(bal.pagado) + ', falta ' + $(bal.pendiente) + ')' : '') : '<b>Están a mano</b>') + '</p>' +
    '<table style="border-collapse:collapse">' + Object.keys(cats).sort((a, b) => cats[b] - cats[a]).map(k =>
      '<tr><td style="padding:3px 16px 3px 0">' + k + '</td><td style="text-align:right">' + (cats[k] < 0 ? '-' : '') + $(cats[k]) + '</td></tr>').join('') + '</table>' +
    '<p style="color:#6b7280;font-size:12px">Cerrado por ' + cap_(quien) + '. ' + (url ? '<a href="' + url + '">Abrir RoMa · Gastos</a>' : '') + '</p></div>';
  MailApp.sendEmail({ to: para, subject: 'RoMa · Cierre de ' + nombreMes_(mes), htmlBody: html });
}
function cap_(p) { return p ? p.charAt(0) + p.slice(1).toLowerCase() : ''; }

// ===================== RECORDATORIOS Y RESPALDO (disparadores semanales) =====================

/** Lunes 9:00: a cada uno le llega un correo solo si tiene algo pendiente. */
function recordatorioSemanal() {
  if (typeof sincronizar === 'function') try { sincronizar(true); } catch (e) { console.warn('sincronizar: ' + e.message); }
  const c = config_();
  if (String(c.RECORDATORIOS || 'SI').toUpperCase() === 'NO') return;
  const movs = leer_(HOJA.MOV, CAB.MOV).filas;
  const hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), mes = hoy.slice(0, 7);
  const D = datosMes_(mes);
  const url = urlApp_();
  PERSONAS.forEach(p => {
    const email = c['EMAIL_' + p]; if (!email) return;
    const avisos = [];
    const pend = movs.filter(m => m.PERSONA === p && m.ESTADO === 'PENDIENTE').length;
    if (pend) avisos.push('Tienes <b>' + pend + '</b> movimientos por revisar.');
    const ult = movs.filter(m => String(m.IMPORTADO).indexOf(p + ' ') === 0).map(m => String(m.IMPORTADO).slice(p.length + 1, p.length + 11)).sort().pop();
    const diasSin = ult ? Math.floor((new Date(hoy) - new Date(ult)) / 864e5) : null;
    if (diasSin === null || diasSin >= 7) avisos.push(ult ? 'Hace <b>' + diasSin + ' días</b> que no subes cartolas.' : 'Aún no has subido cartolas.');
    if (Number(hoy.slice(8)) >= 20) {
      const fp = D.fijos.filter(f => f.persona === p && f.estado === 'PENDIENTE').map(f => f.nombre);
      if (fp.length) avisos.push('Gastos fijos sin registrar este mes: ' + fp.join(', ') + '.');
    }
    if (!avisos.length) return;
    MailApp.sendEmail({ to: email, subject: 'RoMa · recordatorio semanal',
      htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px">Hola ' + cap_(p) + ',<ul><li>' + avisos.join('</li><li>') +
        '</li></ul>' + (url ? '<a href="' + url + '">Abrir RoMa · Gastos</a>' : '') +
        '<p style="color:#6b7280;font-size:12px">Para dejar de recibirlo, pon NO en RECORDATORIOS (hoja Config).</p></div>' });
  });
}

/** Domingo 3:00: copia las hojas de la app a un archivo nuevo en Drive / RoMa Respaldos. */
function respaldoSemanal() {
  if (typeof sincronizar === 'function') try { sincronizar(true); } catch (e) { console.warn('sincronizar: ' + e.message); }
  const ss = SpreadsheetApp.getActive();
  const it = DriveApp.getRootFolder().getFoldersByName('RoMa Respaldos');
  const carpeta = it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder('RoMa Respaldos');
  const copia = SpreadsheetApp.create('RoMa respaldo ' + Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH.mm'));
  const hojaInicial = copia.getSheets()[0];
  [HOJA.MOV, HOJA.REG, HOJA.FIJ, HOJA.SAL, HOJA.CIE, HOJA.PRE, HOJA.CFG].forEach(n => {
    const o = ss.getSheetByName(n); if (!o) return;
    const v = o.getDataRange().getValues();
    const d = copia.insertSheet(n);
    d.getRange(1, 1, v.length, v[0].length).setNumberFormat('@').setValues(v.map(r => r.map(x => x instanceof Date ? x : String(x))));
  });
  if (copia.getSheets().length > 1) copia.deleteSheet(hojaInicial);
  DriveApp.getFileById(copia.getId()).moveTo(carpeta);
  const guardar = Number(config_().RESPALDOS_A_GUARDAR) || 8;
  const archivos = []; const fi = carpeta.getFiles();
  while (fi.hasNext()) { const f = fi.next(); if (/^RoMa respaldo /.test(f.getName())) archivos.push(f); }
  archivos.sort((a, b) => b.getDateCreated() - a.getDateCreated()).slice(guardar).forEach(f => f.setTrashed(true));
  return copia.getUrl();
}

function apiRespaldarAhora() { usuario_(); return respaldoSemanal(); }

// ===================== PRESUPUESTO =====================

function apiPresupuestos() {
  usuario_();
  if (!SpreadsheetApp.getActive().getSheetByName(HOJA.PRE)) return [];
  return leer_(HOJA.PRE, CAB.PRE).filas.filter(p => String(p.CATEGORIA)).map(p => ({ categoria: String(p.CATEGORIA), monto: Number(p.MONTO_MENSUAL) || 0 }));
}

function apiGuardarPresupuestos(lista) {
  usuario_();
  return conLock_(() => {
    const t = leer_(HOJA.PRE, CAB.PRE);
    t.filas = lista.filter(p => p.categoria && Number(p.monto) > 0).map(p => ({ CATEGORIA: p.categoria, MONTO_MENSUAL: Number(p.monto) }));
    guardarTodo_(t);
    return t.filas.length;
  });
}
