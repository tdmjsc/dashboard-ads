// Đọc sheet đầu tiên của file .xlsx (hoặc .csv) thành mảng dòng (mảng ô chuỗi / số), chạy trong trình duyệt, không cần thư viện ngoài.
// Viết riêng cho OMS (đối soát COD từ bảng kê hãng VC, 19/12/2026). Giải nén bằng DecompressionStream('deflate-raw')
// (Chrome 103+, Safari 16.4+). File .xls cũ (nhị phân) không đọc được: mở bằng Excel rồi lưu thành .xlsx.
(function () {
  const td = new TextDecoder();
  async function inflate(buf) {
    const ds = new DecompressionStream('deflate-raw');
    return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer());
  }
  async function unzip(ab) {
    const u = new Uint8Array(ab), v = new DataView(ab);
    let e = -1;
    for (let i = u.length - 22; i >= Math.max(0, u.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('Không phải file .xlsx (nếu là .xls cũ: mở bằng Excel rồi lưu thành .xlsx)');
    const n = v.getUint16(e + 10, true); let p = v.getUint32(e + 16, true);
    const files = {};
    for (let k = 0; k < n; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
      const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
      const name = td.decode(u.subarray(p + 46, p + 46 + nl));
      files[name] = { method, csize, off };
      p += 46 + nl + xl + cl;
    }
    return async name => {
      const f = files[name]; if (!f) return null;
      const lnl = v.getUint16(f.off + 26, true), lxl = v.getUint16(f.off + 28, true);
      const data = u.subarray(f.off + 30 + lnl + lxl, f.off + 30 + lnl + lxl + f.csize);
      return td.decode(f.method === 0 ? data : await inflate(data));
    };
  }
  const colIdx = ref => { let c = 0; for (const ch of ref.replace(/\d+/g, '')) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };
  const txt = el => [...el.getElementsByTagName('t')].map(t => t.textContent).join('');
  async function readXlsx(ab) {
    const get = await unzip(ab);
    const P = new DOMParser();
    const ssx = await get('xl/sharedStrings.xml');
    const ss = ssx ? [...P.parseFromString(ssx, 'application/xml').getElementsByTagName('si')].map(txt) : [];
    let path = 'xl/worksheets/sheet1.xml';
    const wb = await get('xl/workbook.xml'), rels = await get('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const s1 = P.parseFromString(wb, 'application/xml').getElementsByTagName('sheet')[0];
      const rid = s1 && (s1.getAttribute('r:id') || s1.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
      const rel = rid && [...P.parseFromString(rels, 'application/xml').getElementsByTagName('Relationship')].find(r => r.getAttribute('Id') === rid);
      if (rel) { const t = rel.getAttribute('Target'); path = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); }
    }
    const sx = await get(path);
    if (!sx) throw new Error('File không có sheet dữ liệu');
    const out = [];
    for (const r of P.parseFromString(sx, 'application/xml').getElementsByTagName('row')) {
      const row = [];
      let auto = 0;
      for (const c of r.getElementsByTagName('c')) {
        const ref = c.getAttribute('r'); const i = ref ? colIdx(ref) : auto; auto = i + 1;
        const t = c.getAttribute('t'); const vEl = c.getElementsByTagName('v')[0]; const raw = vEl ? vEl.textContent : '';
        let val;
        if (t === 's') val = ss[Number(raw)] ?? '';
        else if (t === 'inlineStr') val = txt(c);
        else if (t === 'str' || t === 'b' || t === 'e') val = raw;
        else val = raw === '' ? '' : (isNaN(Number(raw)) ? raw : Number(raw));
        row[i] = val;
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
      const rn = Number(r.getAttribute('r')); if (rn) out[rn - 1] = row; else out.push(row);
    }
    for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
    return out;
  }
  function readCsv(text) {
    text = text.replace(/^\uFEFF/, '');
    const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : (text.includes('\t') ? '\t' : ',');
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  window.XlsxMini = {
    async readFile(file) {
      if (/\.(csv|txt|tsv)$/i.test(file.name)) return readCsv(await file.text());
      return readXlsx(await file.arrayBuffer());
    },
  };
})();
