// Nhớ mật khẩu ở form đăng nhập OMS (giống trang chủ): điền sẵn tên + mật khẩu đã lưu trên máy này.
// Đăng nhập thành công + đang tick → lưu; bỏ tick hoặc sai mật khẩu → xoá bản đã lưu.
(function () {
  var K = 'omsLogin';
  function ready() {
    var u = document.getElementById('loginUser'), p = document.getElementById('loginPass');
    var modal = document.getElementById('loginModal');
    if (!u || !p || !modal || typeof window.doLogin !== 'function') return;
    u.setAttribute('autocomplete', 'username'); u.setAttribute('autocapitalize', 'none');
    u.setAttribute('autocorrect', 'off'); u.setAttribute('spellcheck', 'false');
    p.setAttribute('autocomplete', 'current-password');

    var lab = document.createElement('label');
    lab.style.cssText = 'display:flex;align-items:center;gap:8px;margin:0 0 12px;font-size:14px;cursor:pointer';
    lab.innerHTML = '<input id="loginRemember" type="checkbox" checked style="width:auto;margin:0"> Nhớ mật khẩu';
    p.insertAdjacentElement('afterend', lab);
    var r = lab.firstChild;
    p.classList.remove('mb-4'); p.style.marginBottom = '10px';

    try {
      var s = JSON.parse(localStorage.getItem(K) || 'null');
      if (s) { u.value = s.u || ''; p.value = s.p || ''; }
    } catch (e) {}

    var orig = window.doLogin;
    window.doLogin = async function () {
      var uu = u.value, pp = p.value;
      var res = await orig.apply(this, arguments);
      try {
        if (!modal.classList.contains('hidden')) localStorage.removeItem(K); // đăng nhập lỗi
        else if (r.checked) localStorage.setItem(K, JSON.stringify({ u: uu, p: pp }));
        else localStorage.removeItem(K);
      } catch (e) {}
      return res;
    };
    [u, p].forEach(function (el) {
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') window.doLogin(); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
