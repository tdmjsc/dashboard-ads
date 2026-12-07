import test from 'node:test';
import assert from 'node:assert/strict';
import { chenhLech, ghepSp, sbTimeToUtc } from '../oms-ton-tu-dong.js';

test('chenhLech: trừ lần đầu, chạy lại không trừ nữa, huỷ đăng cộng lại, đổi kho', () => {
  assert.deepEqual(chenhLech({ '1:5': -2 }, {}), [{ kho_id: 1, product_id: 5, them: -2 }]);
  assert.deepEqual(chenhLech({ '1:5': -2 }, { '1:5': -2 }), []);
  assert.deepEqual(chenhLech({}, { '1:5': -2 }), [{ kho_id: 1, product_id: 5, them: 2 }]);
  const d = chenhLech({ '2:5': -2 }, { '1:5': -2 });
  assert.equal(d.length, 2);
  assert.ok(d.some(x => x.kho_id === 1 && x.them === 2) && d.some(x => x.kho_id === 2 && x.them === -2));
});

test('ghepSp: mã SP, tên không dấu, ghép tay có hệ số', () => {
  const sps = [{ id: 1, ma_sp: 'GEL01', ten_sp: 'Gel bôi trơn' }, { id: 2, ma_sp: '', ten_sp: 'Máy đo huyết áp' }];
  assert.deepEqual(ghepSp({ ma: 'gel01', ten: 'x' }, sps, {}), { product_id: 1, he_so: 1 });
  assert.deepEqual(ghepSp({ ten: 'may do huyet ap' }, sps, {}), { product_id: 2, he_so: 1 });
  assert.equal(ghepSp({ ten: 'Combo 2 máy' }, sps, {}), null);
  assert.deepEqual(ghepSp({ ten: 'Combo 2 máy' }, sps, { 'ten:combo 2 may': { product_id: 2, he_so: 2 } }), { product_id: 2, he_so: 2 });
  assert.deepEqual(ghepSp({ ma: 'X9', ten: '' }, sps, { 'sb:x9': { product_id: 1, he_so: 1 } }), { product_id: 1, he_so: 1 });
});

test('sbTimeToUtc: giờ VN của Sandbox → UTC', () => {
  assert.equal(sbTimeToUtc('2026-12-07T09:30:00'), '2026-12-07 02:30:00');
  assert.equal(sbTimeToUtc('2026-12-07T09:30:00.123+07:00'), '2026-12-07 02:30:00');
  assert.equal(sbTimeToUtc(''), '');
});
