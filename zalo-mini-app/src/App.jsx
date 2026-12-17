import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Z from './zalo.js';

const NGUON_KEY = 'tdm_nguon';
const KHACH_KEY = 'tdm_khach'; // tên / SĐT / địa chỉ lần trước (chỉ trên máy khách)
const MA_KEY = 'tdm_ma'; // mã giảm giá khách nhận khi kích hoạt bảo hành (điền sẵn ở trang đặt hàng)
const luuMa = ma => { try { if (ma) localStorage.setItem(MA_KEY, ma); else localStorage.removeItem(MA_KEY); } catch {} };
const maDaLuu = () => { try { return localStorage.getItem(MA_KEY) || ''; } catch { return ''; } };
// "giảm 10%" / "giảm 50.000đ" + " cho đơn từ 300.000đ" (quà cài ở trang quản lý: shop.qua_bh, hoặc 1 mã đã tặng)
const moTaQua = q => (q.loai === 'tien' ? 'giảm ' + Z.money(q.gia_tri) : `giảm ${q.gia_tri}%`) + (Number(q.toi_thieu) > 0 ? ' cho đơn từ ' + Z.money(q.toi_thieu) : '');
async function chepMa(ma) {
  try { await navigator.clipboard.writeText(ma); return true; } catch {}
  try {
    const t = document.createElement('textarea'); t.value = ma; t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok;
  } catch { return false; }
}

const giam = p => (p.gia_goc > p.gia && p.gia > 0 ? Math.round((1 - p.gia / p.gia_goc) * 100) : 0);
const anhCua = p => (p.anh_ds && p.anh_ds.length ? p.anh_ds : p.anh ? [p.anh] : []);

export default function App() {
  const [shop, setShop] = useState(null);
  const [loi, setLoi] = useState('');
  const [view, setView] = useState({ name: 'home' }); // home (bảo hành) | shop | sp | dat | xong | don
  const [user, setUser] = useState(null);
  const [token, setToken] = useState('');
  const [dm, setDm] = useState('');
  const [q, setQ] = useState('');

  const params = useMemo(() => Z.thamSo(), []);
  const nguon = params.nguon || localStorage.getItem(NGUON_KEY) || '';

  useEffect(() => {
    if (params.nguon) localStorage.setItem(NGUON_KEY, params.nguon);
    Z.loadShop().then(s => {
      setShop(s);
      if (s.ten_shop) Z.datTieuDe(s.ten_shop);
      const sp = s.san_pham.find(p => String(p.id) === String(params.sp));
      if (sp) setView({ name: 'sp', sp });
    }).catch(e => setLoi(e.message));
    (async () => {
      const [tk, u] = [await Z.accessToken(), await Z.userInfo()];
      setToken(tk); setUser(u); Z.setIdent(u);
      if (tk) Z.ghiKhach({ access_token: tk, id_by_oa: u?.idByOA || '', quan_tam: u?.followedOA, nguon, mo_app: 1 }).catch(() => {});
    })();
  }, []);

  const go = (name, extra = {}) => { setView({ name, ...extra }); window.scrollTo(0, 0); };

  // Trả về thông tin khách sau khi quan tâm OA (null = khách huỷ / lỗi)
  async function quanTam() {
    if (!shop?.oa_id) return null;
    if (!(await Z.theoDoiOA(shop.oa_id))) return null;
    const u = await Z.userInfo();
    const nu = u ? { ...u, followedOA: true } : { followedOA: true };
    setUser(nu); if (u) Z.setIdent(u);
    if (token) Z.ghiKhach({ access_token: token, id_by_oa: u?.idByOA || '', quan_tam: true, nguon }).catch(() => {});
    return nu;
  }

  if (loi) return <div className="page center"><p>{loi}</p><button className="btn" onClick={() => location.reload()}>Thử lại</button></div>;
  if (!shop) return <div className="page center"><div className="spin" /></div>;

  const home = () => go('home');
  if (view.name === 'home') return <BaoHanh shop={shop} user={user} token={token} nguon={nguon} bhSp={params.bh} onQuanTam={quanTam}
    onShop={() => go('shop')} onDon={() => go('don')} onHdsd={sp => go('hdsd', { sp })} onCs={tab => go('cs', { tab, back: 'home' })} />;
  if (view.name === 'cs') return <ChinhSach shop={shop} tab={view.tab} onBack={() => (view.back === 'dat' ? go('dat', { sp: view.sp }) : go(view.back || 'home'))} />;
  if (view.name === 'hdsd') return <HuongDan sp={view.sp} shop={shop} onBack={home} />;
  if (view.name === 'sp') return <ChiTiet sp={view.sp} onBack={() => go('shop')} onDat={() => go('dat', { sp: view.sp })} shop={shop} />;
  if (view.name === 'dat') return <DatHang sp={view.sp} onBack={() => go('sp', { sp: view.sp })} token={token} nguon={nguon}
    onCs={tab => go('cs', { tab, back: 'dat', sp: view.sp })} onXong={r => go('xong', { id: r.id, giam: r.giam, sp: view.sp })} />;
  if (view.name === 'xong') return (
    <div className="page center xong">
      <div className="ok">✓</div>
      <h2>Đặt hàng thành công</h2>
      <p className="muted">{view.id ? <>Mã đơn <b>#{view.id}</b>. </> : 'Đơn của bạn đang được ghi nhận. '}Shop sẽ gọi điện xác nhận đơn trong thời gian sớm nhất.</p>
      {view.giam > 0 && <p className="muted">🎁 Đã áp dụng mã giảm giá: <b>-{Z.money(view.giam)}</b></p>}
      {shop.oa_id && !user?.followedOA && <button className="btn full" onClick={quanTam}>Quan tâm OA để nhận khuyến mại</button>}
      <button className="btn ghost full" onClick={() => go('don')}>Xem đơn của tôi</button>
      <button className="btn line full" onClick={() => go('shop')}>Tiếp tục mua sắm</button>
    </div>
  );
  if (view.name === 'don') return <DonCuaToi onBack={home} token={token} />;

  const dms = [...new Set(shop.san_pham.map(p => p.danh_muc).filter(Boolean))];
  const key = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
  const ds = shop.san_pham.filter(p => (!dm || p.danh_muc === dm) && (!q || key(p.ten).includes(key(q))));

  return (
    <div className="home">
      <header className="hd">
        <div className="hd-row">
          <div>
            <button className="hd-back" onClick={home}>‹ Bảo hành</button>
            <div className="hd-hi">Sản phẩm</div>
            <div className="hd-sub">{shop.gioi_thieu || 'Sản phẩm chính hãng, giao tận nơi'}</div>
          </div>
          <button className="hd-btn" onClick={() => go('don')}><span>🧾</span>Đơn của tôi</button>
        </div>
        <div className="search-box">
          <span>🔍</span>
          <input placeholder="Tìm sản phẩm…" value={q} onChange={e => setQ(e.target.value)} />
          {q && <button onClick={() => setQ('')}>✕</button>}
        </div>
      </header>

      <div className="body">
        <div className="perks">
          <div><b>🚚</b>Giao hàng tận nơi</div>
          <div><b>💵</b>Nhận hàng mới trả tiền</div>
          <div><b>📞</b>Gọi xác nhận trước khi gửi</div>
        </div>

        {shop.oa_id && user && !user.followedOA && (
          <div className="follow" onClick={quanTam}><span>🛡️</span><div><b>Quan tâm Zalo OA</b><br />Kích hoạt bảo hành và nhận ưu đãi mới nhất</div><i>›</i></div>
        )}

        {shop.khuyen_mai.length > 0 && (
          <div className="banners">
            {shop.khuyen_mai.map(k => (
              <div key={k.id} className="banner" onClick={() => {
                const sp = shop.san_pham.find(p => p.id === k.product_id);
                if (sp) go('sp', { sp });
              }}>
                {k.anh ? <img src={k.anh} alt="" /> : null}
                <div className="banner-txt"><b>{k.tieu_de}</b>{k.noi_dung && <span>{k.noi_dung}</span>}</div>
              </div>
            ))}
          </div>
        )}

        {dms.length > 1 && (
          <div className="chips">
            <button className={'chip' + (!dm ? ' on' : '')} onClick={() => setDm('')}>Tất cả</button>
            {dms.map(d => <button key={d} className={'chip' + (dm === d ? ' on' : '')} onClick={() => setDm(d)}>{d}</button>)}
          </div>
        )}

        <div className="sec"><h3>{q ? 'Kết quả tìm kiếm' : 'Sản phẩm nổi bật'}</h3><span>{ds.length} sản phẩm</span></div>
        <div className="grid">
          {ds.map(p => {
            const pc = giam(p);
            return (
              <div key={p.id} className="card" onClick={() => go('sp', { sp: p })}>
                <div className="img">
                  {p.anh ? <img src={p.anh} alt="" loading="lazy" /> : <span>📦</span>}
                  {p.nhan ? <i className="tag">{p.nhan}</i> : pc > 0 && <i className="tag">-{pc}%</i>}
                </div>
                <div className="info">
                  <div className="name">{p.ten}</div>
                  <div className="price-row">
                    <b className="price">{p.gia > 0 ? Z.money(p.gia) : 'Liên hệ'}</b>
                    {pc > 0 && <s className="old">{Z.money(p.gia_goc)}</s>}
                  </div>
                  <div className="buy">Mua ngay</div>
                </div>
              </div>
            );
          })}
        </div>
        {!ds.length && <p className="muted empty">Không tìm thấy sản phẩm</p>}

        {shop.hotline && (
          <div className="hotline" onClick={() => Z.goiDien(shop.hotline)}>
            <span>📞</span><div>Cần tư vấn? Gọi ngay<br /><b>{shop.hotline}</b></div><i>›</i>
          </div>
        )}
        <button className="link cs-link" onClick={() => go('cs', { back: 'shop' })}>📄 Chính sách bảo hành, đổi trả & bảo mật</button>
      </div>
    </div>
  );
}

// Trang chủ = trang QR in trên hộp hàng (?bh=<id SP>): nút Kích hoạt bảo hành + nút Xem hướng dẫn sử dụng của SP.
// Kích hoạt: khách nhập SĐT mua hàng → quan tâm OA → máy chủ đối chiếu đơn OMS theo SĐT,
// ghi oms_zalo_bh và nhắn tin OA cho khách "đơn … đã được kích hoạt bảo hành". Không có danh sách SP để chọn.
const homNay = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const ngayVN = d => (d ? d.split('-').reverse().join('/') : '');
const conHan = b => !b.het_han || b.het_han >= homNay();

function BaoHanh({ shop, user, token, nguon, bhSp, onQuanTam, onShop, onDon, onHdsd, onCs }) {
  const sp = (shop.sp_qr || []).find(p => String(p.id) === String(bhSp)) || null;
  const [cua, setCua] = useState(null); // bảo hành của tôi
  const [kq, setKq] = useState(null);   // kết quả lần kích hoạt vừa rồi
  const [sdt, setSdt] = useState(() => { try { return JSON.parse(localStorage.getItem(KHACH_KEY) || '{}').sdt || ''; } catch { return ''; } });
  const [dang, setDang] = useState(false);
  const [msg, setMsg] = useState('');
  const [mas, setMas] = useState([]); // mã giảm giá của tôi
  const [chep, setChep] = useState('');
  useEffect(() => {
    if (!(token || user?.id || user?.idByOA)) return;
    Z.bhCuaToi(token).then(x => setCua(Array.isArray(x) ? x : [])).catch(() => setCua([]));
    Z.maCuaToi(token).then(x => setMas(Array.isArray(x) ? x : [])).catch(() => {});
  }, [token, user?.id, user?.idByOA]);
  // Mã còn dùng được: mã vừa tặng, không thì mã chưa dùng / còn hạn mới nhất
  const maCon = m => m && !m.da_dung && (!m.het_han || m.het_han >= homNay());
  const ma = maCon(kq?.ma) ? kq.ma : mas.find(maCon) || null;
  async function chepMaBtn() { setChep((await chepMa(ma.ma)) ? 'Đã chép mã' : 'Chép không được, hãy ghi lại mã'); }

  const daQT = !!user?.followedOA;
  const ten = shop.ten_shop || 'Zalo OA';
  const coBh = !sp || sp.bh_thang > 0;
  const daKH = kq?.bao_hanh || (sp ? (cua || []).find(b => b.product_id === sp.id && conHan(b)) : null);
  // SP để xem HDSD: SP của QR; QR không gắn SP thì SP vừa kích hoạt (máy chủ đoán theo đơn của SĐT).
  // Nút luôn hiện khi có SP (người dùng báo 12/12/2026 không thấy nút): chưa nhập HDSD thì trang HDSD mời nhắn OA.
  const spOf = id => (shop.sp_qr || []).find(p => p.id === id) || null;
  const spHd = sp || (daKH ? spOf(daKH.product_id) : null);
  const soVid = (spHd?.video || []).length;

  // Khách tự nhập SĐT mua hàng (người dùng chọn 12/12/2026: mục đích chính là khách quan tâm OA; Zalo chặn đổi
  // token SĐT với máy chủ ở nước ngoài). Bấm 1 nút: quan tâm OA (nếu chưa) → máy chủ đối chiếu đơn → nhắn tin OA.
  async function kichHoat() {
    setMsg('');
    const so = sdt.replace(/\D/g, '');
    if (!/^(0|84)\d{9}$/.test(so)) return setMsg('Vui lòng nhập đúng số điện thoại đã dùng khi mua hàng');
    setDang(true);
    try {
      let u = user;
      if (!daQT) { u = await onQuanTam(); if (!u) return setMsg('Bạn cần bấm Quan tâm Zalo OA để kích hoạt bảo hành'); }
      try { localStorage.setItem(KHACH_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(KHACH_KEY) || '{}'), sdt: sdt.trim() })); } catch {}
      const tk = token || (await Z.accessToken());
      const r = await Z.kichHoatBh({ access_token: tk || '', product_id: sp ? sp.id : 0, nguon, id_by_oa: u?.idByOA || '', zalo_uid: u?.id || '', sdt: sdt.trim() });
      setKq(r); setCua(r.ds || []);
      if (r.ma?.ma) { luuMa(r.ma.ma); setMas(x => [r.ma, ...x.filter(m => m.ma !== r.ma.ma)]); }
    } catch (e) { setMsg(e.message); }
    finally { setDang(false); }
  }

  return (
    <div className="bh">
      <div className="bh-hero">
        <div className="bh-shield">{daKH ? '✓' : '🛡️'}</div>
        <h1>{daKH ? 'Bảo hành đã được kích hoạt' : coBh ? 'Kích hoạt bảo hành' : (sp?.ten || 'Hướng dẫn sử dụng')}</h1>
        <p>{daKH ? 'Khi cần bảo hành, chỉ cần nhắn tin cho shop qua Zalo OA.'
          : coBh ? `Quan tâm Zalo OA ${ten} để kích hoạt bảo hành cho sản phẩm bạn đã mua.` : 'Xem hướng dẫn sử dụng sản phẩm bên dưới.'}</p>
      </div>

      <div className="bh-body">
        <div className="box bh-oa">
          {!daKH && coBh && shop.qua_bh && shop.oa_id && (
            <div className="bh-qua">🎁 Kích hoạt bảo hành nhận ngay <b>mã {moTaQua(shop.qua_bh)}</b> khi mua hàng trên mini app</div>
          )}
          {sp && (
            <div className="bh-sp-it on static">
              {sp.anh ? <img src={sp.anh} alt="" /> : <span className="bh-sp-ph">📦</span>}
              <span className="bh-sp-ten">{sp.ten}<small>{sp.bh_thang > 0 ? `Bảo hành ${sp.bh_thang} tháng` : 'Sản phẩm của ' + ten}</small></span>
            </div>
          )}

          {daKH && (
            <div className="bh-kq">
              {kq?.noi_dung ? kq.noi_dung : [
                daKH.ten_sp, daKH.order_id ? `Đơn hàng #${daKH.order_id}` : '',
                `Kích hoạt ngày ${ngayVN(daKH.ngay)}${daKH.het_han ? `, bảo hành đến ${ngayVN(daKH.het_han)}` : ''}`,
              ].filter(Boolean).join('\n')}
              {kq?.tin_oa === 'ok' && <div className="bh-kq-oa">📩 Shop đã gửi xác nhận vào tin nhắn Zalo OA của bạn.</div>}
            </div>
          )}

          {!daKH && coBh && shop.oa_id && (
            <label className="bh-sdt">Số điện thoại đã dùng khi mua hàng
              <input value={sdt} onChange={e => setSdt(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="09xx xxx xxx" />
            </label>
          )}
          {msg && <p className="err">{msg}</p>}

          {daKH && ma && (
            <div className="ma-card">
              <div className="ma-top">🎁 Quà tặng của bạn</div>
              <div className="ma-code">{ma.ma}</div>
              <div className="ma-mota">Mã {ma.mo_ta || moTaQua(ma)} khi đặt hàng trên mini app{ma.het_han ? `, dùng đến ${ngayVN(ma.het_han)}` : ''}</div>
              <div className="ma-btns">
                <button className="btn line grow" onClick={chepMaBtn}>📋 Chép mã</button>
                <button className="btn grow" onClick={() => { luuMa(ma.ma); onShop(); }}>🛍️ Mua ngay</button>
              </div>
              {chep && <div className="muted small">{chep}</div>}
            </div>
          )}

          {!shop.oa_id ? <p className="muted small">Shop chưa cài Zalo OA.</p>
            : daKH ? (
              <>
                <button className="btn zalo full" onClick={() => Z.moOA(shop.oa_id)}>Mở Zalo OA</button>
                <button className="btn ghost full" onClick={() => Z.chatOA(shop.oa_id, `Tôi cần hỗ trợ bảo hành sản phẩm${daKH.ten_sp ? ': ' + daKH.ten_sp : ''}`)}>💬 Nhắn tin yêu cầu bảo hành</button>
              </>
            ) : coBh && (
              <button className="btn zalo full big" disabled={dang} onClick={kichHoat}>
                {dang ? 'Đang kích hoạt…' : daQT ? '🛡️ Kích hoạt bảo hành' : '🛡️ Quan tâm OA & kích hoạt'}</button>)}

          {spHd && <button className="btn line full" onClick={() => onHdsd(spHd)}>📖 Xem hướng dẫn sử dụng{soVid ? ' (có video)' : ''}</button>}
        </div>

        {!daKH && coBh && (
          <div className="box bh-steps">
            <h3 className="box-title">Cách kích hoạt</h3>
            <div><i>1</i><span>Nhập số điện thoại bạn đã dùng khi mua hàng</span></div>
            <div><i>2</i><span>Bấm <b>Kích hoạt bảo hành</b> và quan tâm Zalo OA {ten}</span></div>
            <div><i>3</i><span>Nhận tin nhắn xác nhận đơn hàng đã được kích hoạt bảo hành qua Zalo OA</span></div>
          </div>
        )}

        {cua && cua.filter(b => !daKH || b.id !== daKH.id).length > 0 && (
          <div className="box bh-cua">
            <h3 className="box-title">Bảo hành của tôi</h3>
            {cua.filter(b => !daKH || b.id !== daKH.id).map(b => (
              <div key={b.id} className="bh-cua-it" onClick={() => spOf(b.product_id) && onHdsd(spOf(b.product_id))}>
                {b.anh ? <img src={b.anh} alt="" /> : <span className="bh-sp-ph">🛡️</span>}
                <div>
                  <b>{b.ten_sp || 'Bảo hành sản phẩm'}</b>
                  <span>Kích hoạt {ngayVN(b.ngay)}{b.het_han ? ` · đến ${ngayVN(b.het_han)}` : ''}{b.order_id ? ` · Đơn #${b.order_id}` : ''}</span>
                </div>
                <i className={conHan(b) ? 'ok' : 'het'}>{conHan(b) ? 'Còn hạn' : 'Hết hạn'}</i>
                {spOf(b.product_id) && <small className="bh-cua-hd">📖 HDSD</small>}
              </div>
            ))}
          </div>
        )}

        {mas.filter(m => m.ma !== ma?.ma).length > 0 && (
          <div className="box bh-cua">
            <h3 className="box-title">Mã giảm giá của tôi</h3>
            {mas.filter(m => m.ma !== ma?.ma).map(m => (
              <div key={m.ma} className="ma-it">
                <b>{m.ma}</b><span>{m.mo_ta || moTaQua(m)}{m.het_han ? ` · đến ${ngayVN(m.het_han)}` : ''}</span>
                <i className={maCon(m) ? 'ok' : 'het'}>{m.da_dung ? 'Đã dùng' : maCon(m) ? 'Dùng được' : 'Hết hạn'}</i>
              </div>
            ))}
          </div>
        )}

        <div className="bh-links">
          <button className="btn line grow" onClick={onShop}>🛍️ Xem sản phẩm</button>
          <button className="btn line grow" onClick={onDon}>🧾 Đơn của tôi</button>
        </div>
        <button className="link cs-link" onClick={() => onCs('bao_hanh')}>📄 Chính sách bảo hành, đổi trả & bảo mật</button>
        {shop.hotline && (
          <div className="hotline" onClick={() => Z.goiDien(shop.hotline)}>
            <span>📞</span><div>Hotline bảo hành<br /><b>{shop.hotline}</b></div><i>›</i>
          </div>
        )}
      </div>
    </div>
  );
}

// Hướng dẫn sử dụng của SP: video YouTube (ảnh thu nhỏ, bấm mở YouTube) + văn bản (cùng cách hiện như mô tả SP).
function HuongDan({ sp, shop, onBack }) {
  const vids = sp.video || [];
  return (
    <div className="page hdsd">
      <button className="back" onClick={onBack}>‹ Quay lại</button>
      <h2 className="title">Hướng dẫn sử dụng</h2>
      <div className="box bh-sp-it on static">
        {sp.anh ? <img src={sp.anh} alt="" /> : <span className="bh-sp-ph">📦</span>}
        <span className="bh-sp-ten">{sp.ten}</span>
      </div>
      {vids.length > 0 && (
        <div className="box">
          <h3 className="box-title">🎬 Video hướng dẫn</h3>
          <div className="vids">
            {vids.map((v, i) => (
              <button key={i} className="vid" onClick={() => Z.moLink(v.url)}>
                <div className="vid-img">
                  {v.yt ? <img src={`https://i.ytimg.com/vi/${v.yt}/hqdefault.jpg`} alt="" loading="lazy" /> : null}
                  <span className="vid-play">▶</span>
                </div>
                <span className="vid-ten">{v.tieu_de || (vids.length > 1 ? `Video ${i + 1}` : 'Xem video hướng dẫn')}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {!sp.hdsd && !vids.length && (
        <div className="box">
          <p className="muted">Shop đang cập nhật hướng dẫn sử dụng cho sản phẩm này. Bạn nhắn tin cho shop để được hướng dẫn nhé.</p>
          {shop?.oa_id && <button className="btn zalo full" onClick={() => Z.chatOA(shop.oa_id, `Tôi cần hướng dẫn sử dụng sản phẩm: ${sp.ten}`)}>💬 Nhắn tin hỏi shop</button>}
        </div>
      )}
      {sp.hdsd && (
        <div className="box">
          <h3 className="box-title">📖 Cách sử dụng</h3>
          <MoTa text={sp.hdsd} />
        </div>
      )}
    </div>
  );
}

// Ảnh trượt ngang (scroll-snap) + chấm + số thứ tự + dải ảnh nhỏ.
function AnhTruot({ ds }) {
  const ref = useRef(null);
  const [i, setI] = useState(0);
  const toi = n => { const el = ref.current; if (el) el.scrollTo({ left: n * el.clientWidth, behavior: 'smooth' }); };
  if (!ds.length) return <div className="gal empty-img">📦</div>;
  return (
    <>
      <div className="gal">
        <div className="gal-track" ref={ref} onScroll={e => setI(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}>
          {ds.map((u, n) => <img key={n} src={u} alt="" loading={n ? 'lazy' : 'eager'} />)}
        </div>
        {ds.length > 1 && <div className="gal-count">{i + 1}/{ds.length}</div>}
        {ds.length > 1 && <div className="gal-dots">{ds.map((_, n) => <i key={n} className={n === i ? 'on' : ''} />)}</div>}
      </div>
      {ds.length > 1 && (
        <div className="thumbs">
          {ds.map((u, n) => <img key={n} src={u} alt="" className={n === i ? 'on' : ''} onClick={() => toi(n)} />)}
        </div>
      )}
    </>
  );
}

// Mô tả: dòng "• …" / "- …" / "1. …" thành danh sách; dòng ngắn không dấu câu đứng trước danh sách thành tiêu đề nhỏ.
function MoTa({ text }) {
  const blocks = [];
  let list = null;
  const lines = String(text || '').split('\n').map(s => s.trim());
  lines.forEach((l, n) => {
    const m = l.match(/^([•\-–*]|\d+[.)])\s*(.*)$/);
    if (m) {
      const kieu = m[1] === '•' || m[1] === '*' ? 'tick' : /\d/.test(m[1]) ? 'so' : 'dot';
      if (!list || list.kieu !== kieu) blocks.push(list = { list: [], kieu });
      list.list.push(m[2]); return;
    }
    list = null;
    if (!l) return;
    const next = lines.slice(n + 1).find(Boolean) || '';
    const tieuDe = l.length <= 40 && !/[.,:;!?]$/.test(l) && /^(?:[•\-–*]|\d+[.)])/.test(next);
    blocks.push(tieuDe ? { h: l } : { p: l });
  });
  return (
    <div className="mota">
      {blocks.map((b, n) => b.h ? <h4 key={n}>{b.h}</h4>
        : b.p ? <p key={n}>{b.p}</p>
        : b.kieu === 'so' ? <ol key={n}>{b.list.map((x, k) => <li key={k}>{x}</li>)}</ol>
        : <ul key={n} className={b.kieu}>{b.list.map((x, k) => <li key={k}>{x}</li>)}</ul>)}
    </div>
  );
}

function ChiTiet({ sp, onBack, onDat, shop }) {
  const pc = giam(sp);
  return (
    <div className="detail">
      <button className="fab-back" onClick={onBack}>‹</button>
      <AnhTruot ds={anhCua(sp)} />
      <div className="box price-box">
        <div className="row">
          <b className="price big">{sp.gia > 0 ? Z.money(sp.gia) : 'Liên hệ'}</b>
          {pc > 0 && <><s className="old">{Z.money(sp.gia_goc)}</s><i className="tag inline">-{pc}%</i></>}
          {sp.nhan && <i className="tag inline soft">{sp.nhan}</i>}
        </div>
        <h1 className="sp-name">{sp.ten}</h1>
      </div>
      <div className="box perks-list">
        <div><span>💵</span>Thanh toán khi nhận hàng (COD)</div>
        <div><span>📞</span>Shop gọi điện xác nhận trước khi gửi hàng</div>
        <div><span>🚚</span>Giao hàng tận nơi, phí ship báo khi xác nhận</div>
      </div>
      {sp.mo_ta && (
        <div className="box">
          <h3 className="box-title">Mô tả sản phẩm</h3>
          <MoTa text={sp.mo_ta} />
        </div>
      )}
      <div className="bar">
        {shop.oa_id && (
          <button className="bar-ic" onClick={() => Z.chatOA(shop.oa_id, `Tôi muốn hỏi về sản phẩm: ${sp.ten}`)}><span>💬</span>Nhắn shop</button>
        )}
        {shop.hotline && <button className="bar-ic" onClick={() => Z.goiDien(shop.hotline)}><span>📞</span>Gọi</button>}
        <button className="btn grow" onClick={onDat}>Đặt hàng ngay</button>
      </div>
    </div>
  );
}

function DatHang({ sp, onBack, token, nguon, onXong, onCs }) {
  const cu = (() => { try { return JSON.parse(localStorage.getItem(KHACH_KEY) || '{}'); } catch { return {}; } })();
  const [f, setF] = useState({ ten: cu.ten || '', sdt: cu.sdt || '', dia_chi: cu.dia_chi || '', so_luong: 1, ghi_chu: '' });
  const [dang, setDang] = useState(false);
  const [msg, setMsg] = useState('');
  const [maGo, setMaGo] = useState(maDaLuu);    // ô mã giảm giá (điền sẵn mã nhận khi kích hoạt bảo hành)
  const [maKq, setMaKq] = useState(null);       // { ma, giam, sl } đã áp dụng
  const [maMsg, setMaMsg] = useState('');
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const sl = Math.max(1, Number(f.so_luong) || 1);

  async function apMa(soLuong = sl, im = false) {
    const ma = maGo.trim().toUpperCase();
    if (!ma) { setMaKq(null); setMaMsg(''); return; }
    try {
      const r = await Z.maGiam({ product_id: sp.id, so_luong: soLuong, ma }, token);
      setMaKq({ ma, giam: r.giam, sl: soLuong }); setMaMsg('');
    } catch (e) { setMaKq(null); if (!im) setMaMsg(e.message); }
  }
  // Có mã đã lưu thì thử áp dụng ngay; đổi số lượng thì tính lại số giảm
  useEffect(() => { if (maGo) apMa(sl, true); }, []);
  useEffect(() => { if (maKq && maKq.sl !== sl) apMa(sl); }, [sl]);
  const giamTien = maKq && maKq.sl === sl ? maKq.giam : 0;

  async function gui() {
    setMsg(''); setDang(true);
    try {
      const r = await Z.datHang({ ...f, product_id: sp.id, access_token: token, nguon, ma_giam: giamTien ? maKq.ma : '' });
      localStorage.setItem(KHACH_KEY, JSON.stringify({ ten: f.ten, sdt: f.sdt, dia_chi: f.dia_chi }));
      if (r.checkout) {
        // Xác nhận đặt hàng + thanh toán khi nhận hàng (COD) trên trang thanh toán của Zalo (Checkout SDK)
        let tt;
        try { tt = await Z.thanhToan(r.checkout, orderId => Z.baoCheckout({ ref: r.ref, orderId })); } catch (e) {
          await Z.baoCheckout({ ref: r.ref, huy: true }).catch(() => {});
          throw new Error('Không mở được trang xác nhận đơn của Zalo' + (e?.message ? ': ' + e.message : ''));
        }
        if (tt.ketQua === -1 || tt.ketQua === -2) {
          await Z.baoCheckout({ ref: r.ref, orderId: tt.orderId, huy: true }).catch(() => {});
          setMsg('Bạn chưa xác nhận đặt hàng. Bấm Đặt hàng để thử lại.');
          return;
        }
        // Chờ máy chủ nhận thông báo COD từ Zalo và tạo đơn (tối đa ~15 giây)
        let id = null;
        for (let i = 0; i < 10 && !id; i++) {
          const k = await Z.baoCheckout({ ref: r.ref, orderId: tt.orderId }).catch(() => null);
          id = k?.id || null;
          if (!id) await new Promise(ok => setTimeout(ok, 1500));
        }
        r.id = id;
      }
      if (r.giam > 0 && maDaLuu() === maKq?.ma) luuMa('');
      onXong(r);
    } catch (e) {
      if (/mã/i.test(e.message)) { setMaKq(null); setMaMsg(e.message); }
      setMsg(e.message);
    } finally { setDang(false); }
  }

  return (
    <div className="page pb form">
      <button className="back" onClick={onBack}>‹ Quay lại</button>
      <h2 className="title">Thông tin đặt hàng</h2>

      <div className="box mini">
        {sp.anh ? <img src={sp.anh} alt="" /> : <div className="mini-ph">📦</div>}
        <div className="mini-info">
          <div className="name2">{sp.ten}</div>
          <b className="price">{Z.money(sp.gia)}</b>
          <div className="qty">
            <button onClick={() => setF({ ...f, so_luong: Math.max(1, sl - 1) })}>−</button>
            <span>{sl}</span>
            <button onClick={() => setF({ ...f, so_luong: Math.min(99, sl + 1) })}>+</button>
          </div>
        </div>
      </div>

      <div className="box">
        <h3 className="box-title">Người nhận</h3>
        <label>Họ tên<input value={f.ten} onChange={set('ten')} autoComplete="name" placeholder="Nguyễn Văn A" /></label>
        <label>Số điện thoại<input value={f.sdt} onChange={set('sdt')} inputMode="tel" autoComplete="tel" placeholder="09xx xxx xxx" /></label>
        <label>Địa chỉ nhận hàng<textarea rows={3} value={f.dia_chi} onChange={set('dia_chi')} placeholder="Số nhà, đường, phường/xã, quận/huyện, tỉnh/thành" /></label>
        <label>Ghi chú<input value={f.ghi_chu} onChange={set('ghi_chu')} placeholder="Ví dụ: giao giờ hành chính" /></label>
        <p className="muted small note">🔒 Thông tin chỉ dùng để giao hàng và gọi xác nhận đơn.</p>
      </div>

      <div className="box sum-box">
        <div className="ma-row">
          <input value={maGo} onChange={e => { setMaGo(e.target.value.toUpperCase()); setMaKq(null); setMaMsg(''); }} placeholder="Mã giảm giá (nếu có)" autoCapitalize="characters" />
          <button className="btn line" onClick={() => apMa()}>Áp dụng</button>
        </div>
        {maMsg && <p className="err small">{maMsg}</p>}
        {giamTien > 0 && <p className="ok-txt small">✓ Mã {maKq.ma}: giảm {Z.money(giamTien)}</p>}
        <div className="row between"><span>Tạm tính ({sl} sản phẩm)</span><b>{Z.money(sp.gia * sl)}</b></div>
        {giamTien > 0 && <div className="row between"><span>Giảm giá</span><b className="price">-{Z.money(giamTien)}</b></div>}
        <div className="row between muted small"><span>Phí vận chuyển</span><span>Báo khi xác nhận</span></div>
        <div className="row between muted small"><span>Thanh toán</span><span>Khi nhận hàng (COD)</span></div>
      </div>

      <p className="muted small note">Bấm Đặt hàng là bạn đồng ý với <button className="link" onClick={() => onCs('doi_tra')}>chính sách đổi trả & bảo mật</button> của shop.</p>
      {msg && <p className="err">{msg}</p>}
      <div className="bar">
        <div className="sum">Tổng tạm tính<b>{Z.money(sp.gia * sl - giamTien)}</b></div>
        <button className="btn grow" disabled={dang} onClick={gui}>{dang ? 'Đang gửi…' : 'Đặt hàng'}</button>
      </div>
    </div>
  );
}

// Chính sách bảo hành / đổi trả / bảo mật: nội dung admin nhập ở trang quản lý (trống = bản mẫu của máy chủ)
const CS_TABS = [['bao_hanh', 'Bảo hành'], ['doi_tra', 'Đổi trả'], ['bao_mat', 'Bảo mật']];
function ChinhSach({ shop, tab, onBack }) {
  const [t, setT] = useState(CS_TABS.some(x => x[0] === tab) ? tab : 'bao_hanh');
  const cs = shop.chinh_sach || {};
  return (
    <div className="page cs">
      <button className="back" onClick={onBack}>‹ Quay lại</button>
      <h2 className="title">Chính sách</h2>
      <div className="chips">
        {CS_TABS.map(([k, ten]) => <button key={k} className={'chip' + (t === k ? ' on' : '')} onClick={() => setT(k)}>{ten}</button>)}
      </div>
      <div className="box">{cs[t] ? <MoTa text={cs[t]} /> : <p className="muted">Shop đang cập nhật nội dung.</p>}</div>
      {shop.oa_id && <button className="btn ghost full" onClick={() => Z.chatOA(shop.oa_id, 'Tôi cần hỏi về chính sách của shop')}>💬 Hỏi shop qua Zalo OA</button>}
    </div>
  );
}

const MAU_TT = { 'Chờ xác nhận': 'cho', 'Đã xác nhận': 'xn', 'Đang giao': 'giao', 'Đã giao': 'xong', 'Đã huỷ': 'huy' };

function DonCuaToi({ onBack, token }) {
  const [ds, setDs] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!token) { setMsg('Hãy mở trong ứng dụng Zalo để xem đơn.'); setDs([]); return; }
    Z.donCuaToi(token).then(setDs).catch(e => { setMsg(e.message); setDs([]); });
  }, [token]);
  return (
    <div className="page">
      <button className="back" onClick={onBack}>‹ Quay lại</button>
      <h2 className="title">Đơn của tôi</h2>
      {!ds ? <div className="spin" /> : ds.map(o => (
        <div key={o.id} className="box order">
          <div className="row between"><b>Đơn #{o.id}</b><span className={'st ' + (MAU_TT[o.trang_thai] || '')}>{o.trang_thai}</span></div>
          <div className="order-sp">{o.san_pham} <span className="muted">× {o.so_luong}</span></div>
          <div className="row between muted small">
            <span>{new Date(String(o.ngay).replace(' ', 'T') + 'Z').toLocaleString('vi-VN')}</span><b className="price">{Z.money(o.tong)}</b>
          </div>
          {o.ma_van_don && <div className="small vd">🚚 {o.dvvc}: {o.ma_van_don}</div>}
        </div>
      ))}
      {ds && !ds.length && <div className="empty"><div>🧾</div><p className="muted">{msg || 'Bạn chưa có đơn nào.'}</p></div>}
    </div>
  );
}
