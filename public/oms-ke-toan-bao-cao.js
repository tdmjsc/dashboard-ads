// =====================================================================
//  Kế toán OMS — Báo cáo (giao diện theo AMIS Kế toán HKD: Báo cáo → Yêu thích / Báo cáo theo chế độ / Báo cáo quản trị)
//  Dùng chung hàm của oms-ke-toan.html ($, esc, fmt, api, CN, KY, kyRange, openModal, hOpen, openCt…)
//  Số liệu: /oms/api/kt/bao-cao (oms-ke-toan-bao-cao.js)
// =====================================================================
let BCDS = null, BCTAB = localStorage.omsKtBcTab || 'chedo', BC = null, BCR = null, BCQ = '', BCSHOW = 1500;
const bcFav = () => { try { return JSON.parse(localStorage.omsKtBcFav || '["s2e","kqkd","cp_qt"]'); } catch { return []; } };

async function setBaoCao(tab) {
  MOD = 'bc'; localStorage.omsKtMod = 'bc';
  if (tab) { BCTAB = tab; localStorage.omsKtBcTab = tab; }
  document.querySelectorAll('#side [data-mod], #side [data-hmod], #side [data-bc]').forEach(el => el.classList.toggle('on', el.dataset.bc !== undefined));
  ['vList', 'vKiemKe', 'vDoiChieu'].forEach(id => $(id).classList.add('hidden'));
  $('vHang').classList.remove('hidden');
  document.title = 'OMS — Kế toán — Báo cáo';
  $('subbar').innerHTML = [['fav', 'Yêu thích'], ['chedo', 'Báo cáo theo chế độ'], ['qt', 'Báo cáo quản trị']].map(([k, t]) => `<span class="st ${k === BCTAB ? 'on' : ''}" data-t="${k}">${t}</span>`).join('');
  $('subbar').querySelectorAll('.st').forEach(el => el.onclick = () => setBaoCao(el.dataset.t));
  try { if (!BCDS) BCDS = await api('/oms/api/kt/bao-cao/ds?cn=' + CN); } catch (e) { return toast(e.message, 1); }
  bcDanhSach();
}

function bcDanhSach() {
  const fav = bcFav(), ds = BCDS.ds;
  const item = b => `<div class="bci" data-ma="${b.ma}"><a href="#" data-xem="${b.ma}">${esc(b.ten)}</a><span class="sp"></span><span class="star ${fav.includes(b.ma) ? 'on' : ''}" data-fav="${b.ma}" title="Yêu thích">${fav.includes(b.ma) ? '★' : '☆'}</span></div>`;
  let html = '';
  if (BCTAB === 'fav') {
    const ls = fav.map(m => ds.find(b => b.ma === m)).filter(Boolean);
    html = `<div class="bcg"><div class="bch">Yêu thích</div><div class="bcl">${ls.map(item).join('') || '<div class="hint" style="padding:10px">Bấm ☆ cạnh tên báo cáo để thêm vào đây.</div>'}</div></div>`;
  } else if (BCTAB === 'chedo') {
    html = `<div class="bcg"><div class="bch">Báo cáo theo Thông tư 152/2025/TT-BTC</div><div class="hint" style="padding:0 0 6px 4px"><i>Áp dụng cho phương pháp tính thuế TNCN: Tỷ lệ % trên thu nhập tính thuế</i></div><div class="bcl">${ds.filter(b => b.nhom === 'tt152').map(item).join('')}</div></div>
      <div class="bcg"><div class="bch">Thông tư 88/2021/TT-BTC</div><div class="hint" style="padding:0 0 6px 4px"><i>Thông tư 88/2021/TT-BTC có hiệu lực từ ngày 01/01/2022 đến ngày 31/12/2025 và được thay thế bởi Thông tư 152/2025/TT-BTC</i></div><div class="bcl">${ds.filter(b => b.nhom === 'tt88').map(item).join('')}</div></div>`;
  } else {
    const muc = [...new Set(ds.filter(b => b.nhom === 'qt').map(b => b.muc))];
    html = muc.map(m => `<div class="bcg"><div class="bch">${esc(m)}</div><div class="bcl">${ds.filter(b => b.nhom === 'qt' && b.muc === m).map(item).join('')}</div></div>`).join('');
  }
  $('vHang').innerHTML = `<section class="card" style="flex:1;display:flex;flex-direction:column;min-height:0">
    <div class="tb"><div class="search"><input id="bcTim" placeholder="Tìm theo tên báo cáo" value="${esc(BCQ)}"></div><span class="sp"></span>
      <span class="hint">Số liệu từ sổ kế toán OMS (không đọc MISA)</span><button class="wbtn" id="bcHkd">Thông tin hộ kinh doanh</button></div>
    <div id="bcList" style="flex:1;overflow:auto;padding:4px 18px 18px">${html}</div></section>`;
  const loc = () => { const q = boDauBc($('bcTim').value); BCQ = $('bcTim').value; document.querySelectorAll('#bcList .bci').forEach(el => el.classList.toggle('hidden', !!q && !boDauBc(el.textContent).includes(q))); };
  $('bcTim').oninput = loc; loc();
  $('bcHkd').onclick = bcHkdForm;
  $('bcList').onclick = e => {
    const f = e.target.closest('[data-fav]');
    if (f) { const l = bcFav(), m = f.dataset.fav; localStorage.omsKtBcFav = JSON.stringify(l.includes(m) ? l.filter(x => x !== m) : [...l, m]); return bcDanhSach(); }
    const a = e.target.closest('[data-xem]'); if (a) { e.preventDefault(); bcMo(a.dataset.xem); }
  };
}
const boDauBc = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();

// ---------------- Thông tin hộ kinh doanh (in trên sổ) ----------------
function bcHkdForm() {
  const h = BCDS.hkd;
  const f = (id, t, v) => `<div><label>${t}</label><input id="hk_${id}" value="${esc(v || '')}"></div>`;
  openModal('Thông tin hộ kinh doanh (in trên đầu sổ)', `<div class="row2">${f('ten', 'Hộ, cá nhân kinh doanh', h.ten)}${f('mst', 'Mã số thuế', h.mst)}</div>
    <div class="row2" style="margin-top:8px">${f('dia_chi', 'Địa chỉ', h.dia_chi)}${f('dia_diem', 'Địa điểm kinh doanh', h.dia_diem || h.ten)}</div>
    <div class="row2" style="margin-top:8px">${f('nguoi_lap', 'Người lập biểu', h.nguoi_lap)}${f('dai_dien', 'Người đại diện hộ kinh doanh', h.dai_dien)}</div>
    <div class="row2" style="margin-top:8px"><div><label>Thuế suất TNCN mặc định (S2c, % × chênh lệch doanh thu − chi phí)</label><select id="hk_tncn">${[15, 17, 20].map(x => `<option ${x === BCDS.tncn ? 'selected' : ''}>${x}</option>`).join('')}${[15, 17, 20].includes(BCDS.tncn) ? '' : `<option selected>${BCDS.tncn}</option>`}</select></div><div></div></div>`,
  [['Cất', async () => {
    const b = { cn: CN, tncn: Number($('hk_tncn').value) }; for (const k of ['ten', 'mst', 'dia_chi', 'dia_diem', 'nguoi_lap', 'dai_dien']) b[k] = $('hk_' + k).value;
    try { const r = await api('/oms/api/kt/bao-cao/hkd', b); BCDS.hkd = r.hkd; BCDS.tncn = b.tncn; closeModal(); toast('Đã cất'); if (BCR) bcVe(); } catch (e) { toast(e.message, 1); }
  }]], '720px');
}

// ---------------- Mở báo cáo: chọn tham số ----------------
function bcMo(ma) {
  const def = BCDS.ds.find(b => b.ma === ma); if (!def) return;
  let p; try { p = JSON.parse(localStorage['omsKtBcP_' + ma] || 'null'); } catch { }
  BC = { ma, def, p: p || { k: 'thangnay', sp: [], hien: 'nxt', tncn: BCDS.tncn } };
  BCR = null;
  bcKhung();
  bcThamSo();
}
function bcKhung() {
  $('vHang').innerHTML = `<section class="card" style="flex:1;display:flex;flex-direction:column;min-height:0">
    <div class="tb" style="border-bottom:1px solid var(--line)"><a href="#" id="bcBack" title="Về danh sách báo cáo" style="font-size:18px">←</a><b style="font-size:16px">${esc(BC.def.ten)}</b><span class="sp"></span><button class="gbtn" id="bcTs">Chọn tham số</button></div>
    <div class="tb"><button class="ib" id="bcThu" title="Thu gọn / mở rộng các nhóm">⊟</button><div class="search"><input id="bcQ" placeholder="Nhập từ khóa tìm kiếm"></div><span class="hint" id="bcKy"></span><span class="sp"></span>
      <button class="ib" id="bcRef" title="Lấy lại dữ liệu">⟳</button><button class="ib" id="bcIn" title="In">🖨</button><button class="ib" id="bcXuat" title="Xuất Excel (CSV)">⇩</button><button class="ib" id="bcSet" title="Thông tin hộ kinh doanh">⚙</button></div>
    <div class="tblWrap" id="bcWrap"><div class="empty" style="padding:30px;text-align:center;color:var(--mu)">Chọn tham số rồi bấm Xem báo cáo</div></div>
    <div class="tb" style="border-top:1px solid var(--line)"><span id="bcDem" class="hint"></span><span class="sp"></span><span id="bcGhi" class="hint" style="max-width:70%;text-align:right"></span></div></section>`;
  $('bcBack').onclick = e => { e.preventDefault(); BC = null; BCR = null; bcDanhSach(); };
  $('bcTs').onclick = bcThamSo;
  $('bcRef').onclick = bcTai;
  $('bcIn').onclick = bcIn;
  $('bcXuat').onclick = bcXuat;
  $('bcSet').onclick = bcHkdForm;
  $('bcQ').oninput = () => bcVe();
  $('bcThu').onclick = () => { if (!BCR) return; const g = BCR.rows.filter(r => r.n); const dong = g.some(r => !r._thu); g.forEach(r => (r._thu = dong)); bcVe(); };
}
async function bcThamSo() {
  const t = BC.def.tham || [], p = BC.p;
  if (t.includes('kho') || t.includes('sp')) { try { await hangDm(); } catch (e) { return toast(e.message, 1); } }
  const [tu, den] = kyRange(p);
  let html = `<div class="row3" style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:10px"><div><label>Kỳ báo cáo</label><select id="bpKy">${KY.map(([k, n]) => `<option value="${k}" ${k === p.k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div><label>Từ ngày</label><input type="date" id="bpTu" value="${tu}"></div><div><label>Đến ngày</label><input type="date" id="bpDen" value="${den}"></div></div>`;
  if (t.includes('kho')) html += `<div style="margin-top:10px"><label>Kho</label><select id="bpKho"><option value="">Tất cả kho</option>${HDM.kho.map(w => `<option value="${w.id}" ${String(w.id) === String(p.kho || '') ? 'selected' : ''}>${esc(w.ten_kho)}</option>`).join('')}</select></div>`;
  if (t.includes('tk')) html += `<div style="margin-top:10px"><label>Tài khoản ngân hàng</label><select id="bpTk"><option value="">Tất cả tài khoản</option>${TKS().map(x => `<option value="${x.id}" ${String(x.id) === String(p.tk || '') ? 'selected' : ''}>${esc(tkTen(x))}</option>`).join('')}</select></div>`;
  if (t.includes('tncn')) html += `<div style="margin-top:10px"><label>Thuế suất thuế TNCN (% × chênh lệch doanh thu − chi phí)</label><select id="bpTncn">${[...new Set([15, 17, 20, Number(p.tncn) || BCDS.tncn])].sort().map(x => `<option ${x === (Number(p.tncn) || BCDS.tncn) ? 'selected' : ''}>${x}</option>`).join('')}</select></div>`;
  if (t.includes('theoLap')) html += `<label style="display:flex;gap:6px;align-items:center;margin-top:10px"><input type="checkbox" id="bpLap" ${p.theoLap ? 'checked' : ''} style="width:auto;height:auto"> Sắp xếp chứng từ theo thứ tự lập</label>`;
  if (t.includes('sp')) {
    const sel = new Set((p.sp || []).map(Number));
    html += `<div style="display:flex;align-items:center;gap:10px;margin-top:12px"><label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" id="bpAll" ${sel.size ? '' : 'checked'} style="width:auto;height:auto"> Chọn tất cả hàng hóa</label><span class="sp"></span><input id="bpSpQ" placeholder="Nhập từ khóa tìm kiếm" style="width:260px"></div>
      <div style="max-height:260px;overflow:auto;border:1px solid var(--line);margin-top:6px"><table class="g" id="bpSp"><thead><tr><th class="ck"></th><th>Mã hàng</th><th>Tên hàng</th></tr></thead><tbody>${HDM.sp.map(s => `<tr data-q="${esc(boDauBc(s.ma_sp + ' ' + s.ten_sp))}"><td class="ck"><input type="checkbox" value="${s.id}" ${sel.has(Number(s.id)) ? 'checked' : ''}></td><td>${esc(s.ma_sp || '')}</td><td>${esc(s.ten_sp)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  if (t.includes('hien')) html += `<div style="display:flex;gap:16px;align-items:center;margin-top:10px"><span>Hiển thị</span><label style="display:flex;gap:6px;margin:0"><input type="radio" name="bpHien" value="nxt" ${p.hien !== 'ps' ? 'checked' : ''} style="width:auto;height:auto"> Có nhập xuất tồn</label><label style="display:flex;gap:6px;margin:0"><input type="radio" name="bpHien" value="ps" ${p.hien === 'ps' ? 'checked' : ''} style="width:auto;height:auto"> Phát sinh nhập xuất</label></div>`;
  openModal('Chọn tham số', html, [['Xóa điều kiện', () => { BC.p = { k: 'thangnay', sp: [], hien: 'nxt', tncn: BCDS.tncn }; closeModal(); bcThamSo(); }, 'wbtn'], ['Xem báo cáo', () => {
    const k = $('bpKy').value, q = { ...BC.p, k };
    if (k === 'tuy' || $('bpTu').value !== kyRange({ k })[0] || $('bpDen').value !== kyRange({ k })[1]) Object.assign(q, { k: 'tuy', tu: $('bpTu').value, den: $('bpDen').value });
    if ($('bpKho')) q.kho = $('bpKho').value;
    if ($('bpTk')) q.tk = $('bpTk').value;
    if ($('bpTncn')) q.tncn = Number($('bpTncn').value);
    if ($('bpLap')) q.theoLap = $('bpLap').checked;
    if ($('bpSp')) q.sp = $('bpAll').checked ? [] : [...document.querySelectorAll('#bpSp tbody input:checked')].map(i => Number(i.value));
    const h = document.querySelector('[name=bpHien]:checked'); if (h) q.hien = h.value;
    BC.p = q; localStorage['omsKtBcP_' + BC.ma] = JSON.stringify(q); closeModal(); bcTai();
  }]], t.includes('sp') ? '860px' : '620px');
  $('bpKy').onchange = () => { const [a, b] = kyRange({ k: $('bpKy').value, tu: $('bpTu').value, den: $('bpDen').value }); if ($('bpKy').value !== 'tuy') { $('bpTu').value = a; $('bpDen').value = b; } };
  if ($('bpSp')) {
    $('bpSpQ').oninput = () => { const q = boDauBc($('bpSpQ').value); document.querySelectorAll('#bpSp tbody tr').forEach(tr => tr.classList.toggle('hidden', !!q && !tr.dataset.q.includes(q))); };
    $('bpAll').onchange = () => { if ($('bpAll').checked) document.querySelectorAll('#bpSp tbody input').forEach(i => (i.checked = false)); };
    $('bpSp').onchange = e => { if (e.target.type === 'checkbox') $('bpAll').checked = !document.querySelector('#bpSp tbody input:checked'); };
  }
}
async function bcTai() {
  if (!BC) return;
  const [since, until] = kyRange(BC.p), p = BC.p;
  const qs = new URLSearchParams({ cn: CN, ma: BC.ma, since, until, kho: p.kho || '', tk: p.tk || '', sp: (p.sp || []).join(','), hien: p.hien || '', tncn: p.tncn || '', theoLap: p.theoLap ? 1 : '' });
  $('bcWrap').innerHTML = '<div class="empty" style="padding:30px;text-align:center;color:var(--mu)">Đang tính số liệu…</div>';
  try { BCR = await api('/oms/api/kt/bao-cao?' + qs); BCSHOW = 1500; bcVe(); }
  catch (e) { $('bcWrap').innerHTML = `<div class="empty err" style="padding:30px;text-align:center">${esc(e.message)}</div>`; }
}

// ---------------- Vẽ bảng ----------------
const bcF = (v, f) => {
  if (v === null || v === undefined || v === '') return '';
  if (f === 'tien') return Number(v) ? fmt(Math.round(v)) : (v === 0 ? '0' : '');
  if (f === 'sl') return Number(v).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 3 });
  if (f === 'gia') return Number(v).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (f === 'pct') return Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + '%';
  if (f === 'ngay') return /^\d{4}-\d{2}-\d{2}$/.test(v) ? dmy(v) : esc(v);
  return esc(v);
};
function bcHead(cols) {
  const coG = cols.some(c => c.g);
  if (!coG) return `<tr>${cols.map(c => `<th class="${c.f && c.f !== 'ngay' ? 'num' : ''}" style="${c.w ? 'width:' + c.w + 'px;' : ''}">${esc(c.t)}</th>`).join('')}</tr>`;
  let r1 = '', r2 = '';
  for (let i = 0; i < cols.length;) {
    const c = cols[i];
    if (!c.g) { r1 += `<th rowspan="2" class="${c.f && c.f !== 'ngay' ? 'num' : ''}" style="${c.w ? 'width:' + c.w + 'px;' : ''}">${esc(c.t)}</th>`; i++; continue; }
    let j = i; while (j < cols.length && cols[j].g === c.g) j++;
    r1 += `<th colspan="${j - i}" style="text-align:center">${esc(c.g)}</th>`;
    for (let k = i; k < j; k++) r2 += `<th class="${cols[k].f && cols[k].f !== 'ngay' ? 'num' : ''}" style="${cols[k].w ? 'width:' + cols[k].w + 'px;' : ''}">${esc(cols[k].t)}</th>`;
    i = j;
  }
  return `<tr>${r1}</tr><tr class="r2">${r2}</tr>`;
}
// Dòng hiển thị sau khi thu gọn nhóm + tìm kiếm
function bcDong() {
  const q = boDauBc($('bcQ')?.value || ''), out = [];
  let g1 = null, g2 = null;
  for (const r of BCR.rows) {
    if (r.n === 1) { g1 = r; g2 = null; out.push(r); continue; }
    if (r.n === 2) { g2 = r; if (!g1?._thu) out.push(r); continue; }
    if (g1?._thu || g2?._thu) continue;
    if (q && r.ref && !boDauBc(Object.values(r.c).join(' ')).includes(q)) continue;
    out.push(r);
  }
  return out;
}
function bcVe() {
  if (!BCR || !$('bcWrap')) return;
  const R = BCR, cols = R.cols, hk = R.hkd || BCDS.hkd;
  $('bcKy').textContent = R.ky || '';
  $('bcGhi').textContent = R.ghiChu || '';
  const ds = bcDong(), hien = ds.slice(0, BCSHOW), nChiTiet = R.rows.filter(r => r.ref).length;
  const cell = (r, c, i) => {
    let v = r.c[c.k];
    if (r.n && i === 0) return `<td colspan="${cols.length}" class="bcgr"><span class="tg">${r._thu ? '▸' : '▾'}</span> ${esc(Object.values(r.c).find(x => typeof x === 'string') || '')}${cols.filter(x => x.f === 'tien' && r.c[x.k] !== undefined).length ? '' : ''}</td>`;
    if (r.ref && c.k === 'so' && v) return `<td><a href="#" class="so" data-ref="${r.ref.hd ? 'hd' : 'ct'}:${r.ref.hd || r.ref.ct}">${esc(v)}</a></td>`;
    return `<td class="${c.f && c.f !== 'ngay' ? 'num' : ''} ${Number(v) < 0 && c.f === 'tien' ? 'neg' : ''}">${bcF(v, c.f)}</td>`;
  };
  // Dòng nhóm: tên trải qua các cột chữ, số tiền ở đúng cột số
  const nhomHtml = r => {
    const ten = Object.values(r.c).find(x => typeof x === 'string') || '';
    const iSo = cols.findIndex(c => c.f && c.f !== 'ngay' && r.c[c.k] !== undefined && r.c[c.k] !== null);
    const span = iSo < 0 ? cols.length : iSo;
    return `<tr class="bcn${r.n}" data-g="${BCR.rows.indexOf(r)}"><td colspan="${span}" class="bcgr"><span class="tg">${r._thu ? '▸' : '▾'}</span> ${esc(ten)}</td>${iSo < 0 ? '' : cols.slice(iSo).map(c => `<td class="num">${bcF(r.c[c.k], c.f)}</td>`).join('')}</tr>`;
  };
  const body = hien.map(r => r.n ? nhomHtml(r) : `<tr class="${r.b ? 'bcb' : ''}">${cols.map((c, i) => cell(r, c, i)).join('')}</tr>`).join('');
  const foot = (R.foot || []).map(r => `<tr>${cols.map(c => `<td class="${c.f && c.f !== 'ngay' ? 'num' : ''}">${bcF(r.c[c.k], c.f)}</td>`).join('')}</tr>`).join('');
  $('bcWrap').innerHTML = `<div class="bctit"><div class="t">${esc(R.tieuDe)}</div><div class="s">Địa điểm kinh doanh: ${esc(hk.dia_diem || hk.ten || '')}</div>${(R.phuDe || []).map(x => `<div class="s">${esc(x)}</div>`).join('')}</div>
    <table class="g bct"><thead>${bcHead(cols)}</thead><tbody>${body || `<tr><td colspan="${cols.length}" class="empty">Không có số liệu</td></tr>`}</tbody><tfoot>${foot}</tfoot></table>
    ${ds.length > hien.length ? `<div style="padding:10px;text-align:center"><button class="wbtn" id="bcMore">Hiện thêm (${hien.length}/${ds.length} dòng)</button></div>` : ''}`;
  // dòng tiêu đề thứ 2 dính dưới dòng 1
  const tr1 = $('bcWrap').querySelector('thead tr'); const h1 = tr1?.offsetHeight || 30;
  $('bcWrap').querySelectorAll('thead tr.r2 th').forEach(th => (th.style.top = h1 + 'px'));
  $('bcDem').textContent = nChiTiet ? `Tổng số: ${nChiTiet} dòng chứng từ` : `Tổng số: ${R.rows.length} dòng`;
  if ($('bcMore')) $('bcMore').onclick = () => { BCSHOW += 3000; bcVe(); };
  $('bcWrap').onclick = e => {
    const g = e.target.closest('tr[data-g]'); if (g && !e.target.closest('a')) { const r = BCR.rows[g.dataset.g]; r._thu = !r._thu; return bcVe(); }
    const a = e.target.closest('[data-ref]'); if (!a) return;
    e.preventDefault();
    const [loai, id] = a.dataset.ref.split(':');
    if (loai === 'hd') hOpen({ id: Number(id) }, true); else openCt({ id: Number(id) }, true);
  };
}

// ---------------- In (mẫu sổ) / xuất Excel ----------------
function bcIn() {
  if (!BCR) return toast('Chưa có số liệu', 1);
  const R = BCR, cols = R.cols, hk = R.hkd || BCDS.hkd, def = BC.def;
  const tt = def.nhom === 'tt152' || def.mau?.startsWith('S2') && def.nhom !== 'tt88' ? '(Kèm theo Thông tư số 152/2025/TT-BTC<br>ngày 31 tháng 12 năm 2025 của Bộ trưởng Bộ Tài chính)'
    : def.nhom === 'tt88' ? '(Ban hành kèm theo Thông tư số 88/2021/TT-BTC<br>ngày 11 tháng 10 năm 2021 của Bộ trưởng Bộ Tài chính)' : '';
  const ds = R.rows.filter(r => true);
  const cell = (v, c) => `<td class="${c.f && c.f !== 'ngay' ? 'r' : ''}">${bcF(v, c.f)}</td>`;
  const body = ds.map(r => {
    if (r.n) { const ten = Object.values(r.c).find(x => typeof x === 'string') || ''; const iSo = cols.findIndex(c => c.f && c.f !== 'ngay' && r.c[c.k] !== undefined && r.c[c.k] !== null);
      return `<tr class="g"><td colspan="${iSo < 0 ? cols.length : iSo}"><b>${esc(ten)}</b></td>${iSo < 0 ? '' : cols.slice(iSo).map(c => `<td class="r"><b>${bcF(r.c[c.k], c.f)}</b></td>`).join('')}</tr>`; }
    return `<tr class="${r.b ? 'b' : ''}">${cols.map(c => cell(r.c[c.k], c)).join('')}</tr>`;
  }).join('') + (R.foot || []).map(r => `<tr class="b">${cols.map(c => cell(r.c[c.k], c)).join('')}</tr>`).join('');
  const hom = INIT.homNay;
  const w = open('', '_blank'); if (!w) return toast('Trình duyệt chặn cửa sổ in — cho phép popup', 1);
  const thead = bcHead(cols).replace(/ style="[^"]*"/g, '').replace(/class="num"/g, '');
  const ngang = cols.length > 8;
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(def.ten)}</title><style>
    body{font:13px 'Times New Roman',serif;margin:18px 26px;color:#000} .hd{display:flex;justify-content:space-between;gap:20px} .c{text-align:center}
    h1{font-size:18px;margin:12px 0 2px;text-align:center} table{width:100%;border-collapse:collapse;margin:10px 0} td,th{border:1px solid #000;padding:3px 5px;vertical-align:top} th{text-align:center}
    .r{text-align:right;white-space:nowrap} tr.b td{font-weight:bold} tr.g td{background:#f3f3f3} .ky{display:flex;justify-content:space-between;margin-top:18px;text-align:center} .ky div{width:45%}
    @page{size:A4 ${ngang ? 'landscape' : 'portrait'};margin:10mm}</style></head><body>
    <div class="hd"><div><b>HỘ, CÁ NHÂN KINH DOANH: ${esc(hk.ten || '')}</b><br>${hk.dia_chi ? 'Địa chỉ: ' + esc(hk.dia_chi) + '<br>' : ''}${hk.mst ? 'Mã số thuế: ' + esc(hk.mst) : ''}</div>
      ${def.mau ? `<div class="c"><b>Mẫu số: ${esc(def.mau)}</b><br><i style="font-size:11px">${tt}</i></div>` : ''}</div>
    <h1>${esc(R.tieuDe)}</h1><div class="c">Địa điểm kinh doanh: ${esc(hk.dia_diem || hk.ten || '')}</div>${(R.phuDe || []).map(x => `<div class="c">${esc(x)}</div>`).join('')}
    <table><thead>${thead}</thead><tbody>${body}</tbody></table>
    <div class="ky"><div><b>NGƯỜI LẬP BIỂU</b><br><i>(Ký, họ tên)</i><br><br><br><br>${esc(hk.nguoi_lap || '')}</div>
      <div><i>Ngày ${hom.slice(8, 10)} tháng ${hom.slice(5, 7)} năm ${hom.slice(0, 4)}</i><br><b>NGƯỜI ĐẠI DIỆN HỘ KINH DOANH/<br>CÁ NHÂN KINH DOANH</b><br><i>(Ký, họ tên, đóng dấu)</i><br><br><br>${esc(hk.dai_dien || '')}</div></div>
    <script>onload=()=>{print()}<\/script></body></html>`);
  w.document.close();
}
function bcXuat() {
  if (!BCR) return toast('Chưa có số liệu', 1);
  const R = BCR, cols = R.cols;
  const q = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const val = (v, f) => v === null || v === undefined ? '' : f === 'ngay' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? dmy(v) : f === 'gia' ? Math.round(v * 100) / 100 : f === 'tien' ? Math.round(v) : v;
  const lines = [q(R.tieuDe), ...(R.phuDe || []).map(q), '', cols.map(c => q((c.g ? c.g + ' - ' : '') + c.t)).join(',')];
  for (const r of [...R.rows, ...(R.foot || [])]) {
    if (r.n) { const ten = Object.values(r.c).find(x => typeof x === 'string') || ''; lines.push(cols.map((c, i) => q(i === 0 ? ten : (c.f && c.f !== 'ngay' ? val(r.c[c.k], c.f) : ''))).join(',')); continue; }
    lines.push(cols.map(c => q(val(r.c[c.k], c.f))).join(','));
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `${BC.def.mau || BC.ma}_${R.since || ''}_${R.until || ''}.csv`; a.click();
}
