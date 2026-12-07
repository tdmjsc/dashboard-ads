import React, { useEffect, useMemo, useState } from 'react';
import * as Z from './zalo.js';

const NGUON_KEY = 'tdm_nguon';
const KHACH_KEY = 'tdm_khach'; // tên / SĐT / địa chỉ lần trước (chỉ trên máy khách)

export default function App() {
  const [shop, setShop] = useState(null);
  const [loi, setLoi] = useState('');
  const [view, setView] = useState({ name: 'home' }); // home | sp | dat | xong | don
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
      setToken(tk); setUser(u);
      if (tk) Z.ghiKhach({ access_token: tk, id_by_oa: u?.idByOA || '', quan_tam: u?.followedOA, nguon, mo_app: 1 }).catch(() => {});
    })();
  }, []);

  const go = (name, extra = {}) => { setView({ name, ...extra }); window.scrollTo(0, 0); };

  async function quanTam() {
    if (!shop?.oa_id) return;
    if (!(await Z.theoDoiOA(shop.oa_id))) return;
    const u = await Z.userInfo();
    setUser(u ? { ...u, followedOA: true } : { followedOA: true });
    if (token) Z.ghiKhach({ access_token: token, id_by_oa: u?.idByOA || '', quan_tam: true, nguon }).catch(() => {});
  }

  if (loi) return <div className="page center"><p>{loi}</p><button className="btn" onClick={() => location.reload()}>Thử lại</button></div>;
  if (!shop) return <div className="page center"><div className="spin" /></div>;

  const back = <button className="back" onClick={() => go('home')}>‹ Quay lại</button>;
  if (view.name === 'sp') return <ChiTiet sp={view.sp} back={back} onDat={() => go('dat', { sp: view.sp })} shop={shop} />;
  if (view.name === 'dat') return <DatHang sp={view.sp} back={back} token={token} nguon={nguon} onXong={id => go('xong', { id, sp: view.sp })} />;
  if (view.name === 'xong') return (
    <div className="page center">
      <div className="ok">✓</div>
      <h2>Đặt hàng thành công</h2>
      <p>Mã đơn #{view.id}. Shop sẽ gọi điện xác nhận trong thời gian sớm nhất.</p>
      {shop.oa_id && !user?.followedOA && <button className="btn" onClick={quanTam}>Quan tâm OA để nhận khuyến mại</button>}
      <button className="btn ghost" onClick={() => go('don')}>Xem đơn của tôi</button>
      <button className="btn ghost" onClick={() => go('home')}>Tiếp tục mua sắm</button>
    </div>
  );
  if (view.name === 'don') return <DonCuaToi back={back} token={token} />;

  const dms = [...new Set(shop.san_pham.map(p => p.danh_muc).filter(Boolean))];
  const key = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
  const ds = shop.san_pham.filter(p => (!dm || p.danh_muc === dm) && (!q || key(p.ten).includes(key(q))));

  return (
    <div className="page">
      <header className="top">
        <div>
          <h1>{shop.ten_shop || 'Cửa hàng'}</h1>
          {shop.gioi_thieu && <p className="muted">{shop.gioi_thieu}</p>}
        </div>
        <button className="chip" onClick={() => go('don')}>Đơn của tôi</button>
      </header>

      {shop.oa_id && user && !user.followedOA && (
        <div className="follow" onClick={quanTam}>🎁 Quan tâm OA để nhận ưu đãi mới nhất <b>›</b></div>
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

      <input className="search" placeholder="Tìm sản phẩm…" value={q} onChange={e => setQ(e.target.value)} />
      {dms.length > 1 && (
        <div className="chips">
          <button className={'chip' + (!dm ? ' on' : '')} onClick={() => setDm('')}>Tất cả</button>
          {dms.map(d => <button key={d} className={'chip' + (dm === d ? ' on' : '')} onClick={() => setDm(d)}>{d}</button>)}
        </div>
      )}

      <div className="grid">
        {ds.map(p => (
          <div key={p.id} className="card" onClick={() => go('sp', { sp: p })}>
            <div className="img">{p.anh ? <img src={p.anh} alt="" loading="lazy" /> : <span>📦</span>}{p.nhan && <i className="tag">{p.nhan}</i>}</div>
            <div className="name">{p.ten}</div>
            <div><b className="price">{Z.money(p.gia)}</b>{p.gia < p.gia_goc && <s className="old">{Z.money(p.gia_goc)}</s>}</div>
          </div>
        ))}
        {!ds.length && <p className="muted">Không có sản phẩm</p>}
      </div>

      {shop.hotline && <div className="foot"><button className="btn ghost" onClick={() => Z.goiDien(shop.hotline)}>📞 Gọi {shop.hotline}</button></div>}
    </div>
  );
}

// Ảnh chính + ảnh phụ (lấy từ Ladipage): vuốt ngang, chấm vị trí
function Gallery({ list }) {
  const [i, setI] = useState(0);
  if (!list.length) return <div className="hero"><span>📦</span></div>;
  return (
    <div className="gal-wrap">
      <div className="gal" onScroll={e => setI(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}>
        {list.map((u, k) => <div key={k} className="hero"><img src={u} alt="" loading={k ? 'lazy' : 'eager'} /></div>)}
      </div>
      {list.length > 1 && <div className="dots">{i + 1}/{list.length}</div>}
    </div>
  );
}

function ChiTiet({ sp, back, onDat, shop }) {
  return (
    <div className="page pb">
      {back}
      <Gallery list={[sp.anh, ...(sp.anh_them || [])].filter(Boolean)} />
      <h2>{sp.ten}</h2>
      <div className="row"><b className="price big">{Z.money(sp.gia)}</b>{sp.gia < sp.gia_goc && <s className="old">{Z.money(sp.gia_goc)}</s>}{sp.nhan && <i className="tag inline">{sp.nhan}</i>}</div>
      {sp.mo_ta && <div className="desc">{sp.mo_ta}</div>}
      <div className="bar">
        {shop.oa_id && <button className="btn ghost" onClick={() => Z.chatOA(shop.oa_id, `Tôi muốn hỏi về sản phẩm: ${sp.ten}`)}>💬 Nhắn shop</button>}
        <button className="btn" onClick={onDat}>Đặt hàng</button>
      </div>
    </div>
  );
}

function DatHang({ sp, back, token, nguon, onXong }) {
  const cu = (() => { try { return JSON.parse(localStorage.getItem(KHACH_KEY) || '{}'); } catch { return {}; } })();
  const [f, setF] = useState({ ten: cu.ten || '', sdt: cu.sdt || '', dia_chi: cu.dia_chi || '', so_luong: 1, ghi_chu: '' });
  const [dang, setDang] = useState(false);
  const [msg, setMsg] = useState('');
  const set = k => e => setF({ ...f, [k]: e.target.value });

  async function layZalo() {
    setMsg('');
    const u = await Z.userInfo(true);
    const pt = await Z.phoneToken();
    let sdt = '';
    if (pt && token) sdt = (await Z.ghiKhach({ access_token: token, phone_token: pt, ten: u?.name, avatar: u?.avatar }).catch(() => ({})))?.sdt || '';
    setF(x => ({ ...x, ten: x.ten || u?.name || '', sdt: sdt || x.sdt }));
    if (!sdt) setMsg('Chưa lấy được số điện thoại, bạn vui lòng nhập tay.');
  }

  async function gui() {
    setMsg(''); setDang(true);
    try {
      const r = await Z.datHang({ ...f, product_id: sp.id, access_token: token, nguon });
      localStorage.setItem(KHACH_KEY, JSON.stringify({ ten: f.ten, sdt: f.sdt, dia_chi: f.dia_chi }));
      onXong(r.id);
    } catch (e) { setMsg(e.message); } finally { setDang(false); }
  }

  const sl = Math.max(1, Number(f.so_luong) || 1);
  return (
    <div className="page pb">
      {back}
      <div className="mini">{sp.anh && <img src={sp.anh} alt="" />}<div><b>{sp.ten}</b><div className="price">{Z.money(sp.gia)}</div></div></div>
      <button className="btn ghost full" onClick={layZalo}>Dùng tên + số điện thoại Zalo</button>
      <p className="muted small">Thông tin chỉ dùng để giao hàng và liên hệ xác nhận đơn.</p>
      <label>Họ tên<input value={f.ten} onChange={set('ten')} autoComplete="name" /></label>
      <label>Số điện thoại<input value={f.sdt} onChange={set('sdt')} inputMode="tel" autoComplete="tel" /></label>
      <label>Địa chỉ nhận hàng (số nhà, đường, phường/xã, quận/huyện, tỉnh)<textarea rows={3} value={f.dia_chi} onChange={set('dia_chi')} /></label>
      <label>Số lượng
        <div className="qty"><button onClick={() => setF({ ...f, so_luong: Math.max(1, sl - 1) })}>−</button><span>{sl}</span><button onClick={() => setF({ ...f, so_luong: Math.min(99, sl + 1) })}>+</button></div>
      </label>
      <label>Ghi chú<input value={f.ghi_chu} onChange={set('ghi_chu')} /></label>
      {msg && <p className="err">{msg}</p>}
      <div className="bar">
        <div className="sum">Tạm tính<b>{Z.money(sp.gia * sl)}</b><span className="muted small">Phí ship báo khi xác nhận</span></div>
        <button className="btn" disabled={dang} onClick={gui}>{dang ? 'Đang gửi…' : 'Đặt hàng'}</button>
      </div>
    </div>
  );
}

function DonCuaToi({ back, token }) {
  const [ds, setDs] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!token) { setMsg('Hãy mở trong ứng dụng Zalo để xem đơn.'); setDs([]); return; }
    Z.donCuaToi(token).then(setDs).catch(e => { setMsg(e.message); setDs([]); });
  }, [token]);
  return (
    <div className="page">
      {back}
      <h2>Đơn của tôi</h2>
      {!ds ? <div className="spin" /> : ds.map(o => (
        <div key={o.id} className="order">
          <div className="row between"><b>#{o.id}</b><span className="st">{o.trang_thai}</span></div>
          <div>{o.san_pham} × {o.so_luong}</div>
          <div className="row between muted small">
            <span>{new Date(String(o.ngay).replace(' ', 'T') + 'Z').toLocaleString('vi-VN')}</span><b>{Z.money(o.tong)}</b>
          </div>
          {o.ma_van_don && <div className="small">Mã vận đơn {o.dvvc}: {o.ma_van_don}</div>}
        </div>
      ))}
      {ds && !ds.length && <p className="muted">{msg || 'Chưa có đơn nào.'}</p>}
    </div>
  );
}
