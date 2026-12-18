// ai-claude.js — gọi Claude (Anthropic) làm "bộ não" cho AI Ads (người dùng chọn 18/12/2026: Claude Opus 5.5).
//
// Key: ANTHROPIC_API_KEY trong .env máy chủ (người dùng tự tạo ở console.anthropic.com và tự dán). Model: ADS_AI_MODEL
// (mặc định claude-opus-5-5). Thư viện @anthropic-ai/sdk nạp động (import() khi gọi lần đầu): máy chủ chưa chạy
// `npm install` thì chỉ phần AI báo lỗi, không làm sập cả dashboard (deploy không tự cài thư viện).
// Trả JSON theo schema (structured outputs, output_config.format). Bật fallbacks "default" (Claude từ chối vì bộ lọc
// an toàn thì máy chủ Anthropic tự chạy lại trên model khác).

export const CLAUDE_MODEL = () => process.env.ADS_AI_MODEL || 'claude-opus-5-5';
export const claudeCoKey = () => !!String(process.env.ANTHROPIC_API_KEY || '').trim();

let SDK = null, CLIENT = null, LOI_NAP = '';
async function sdk() {
  if (SDK) return SDK;
  try { SDK = (await import('@anthropic-ai/sdk')).default; LOI_NAP = ''; return SDK; }
  catch (e) { LOI_NAP = e.message; throw new Error('Máy chủ chưa cài thư viện @anthropic-ai/sdk (chạy `npm install` trong thư mục dashboard trên máy chủ rồi khởi động lại).'); }
}

// Tình trạng cho trang: có key, đã cài thư viện, model
export async function claudeInfo() {
  let thuVien = true;
  try { await sdk(); } catch { thuVien = false; }
  return { coKey: claudeCoKey(), thuVien, model: CLAUDE_MODEL(), loiNap: thuVien ? '' : LOI_NAP };
}

// system, prompt: chuỗi; schema: JSON Schema của kết quả (object, additionalProperties false, mọi trường required).
// Trả { data, model, usage }. Ném Error với câu báo tiếng Việt.
export async function goiClaude({ system, prompt, schema, effort = 'high', maxTokens = 16000 }) {
  if (!claudeCoKey()) throw new Error('Chưa có ANTHROPIC_API_KEY trong .env máy chủ.');
  const Anthropic = await sdk();
  CLIENT ||= new Anthropic();
  let r;
  try {
    r = await CLIENT.beta.messages.create({
      model: CLAUDE_MODEL(),
      max_tokens: maxTokens,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort, format: { type: 'json_schema', schema } },
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('ANTHROPIC_API_KEY sai hoặc đã bị thu hồi.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('Key Anthropic không có quyền dùng model ' + CLAUDE_MODEL() + '.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude đang giới hạn tần suất — thử lại sau ít phút.');
    if (e instanceof Anthropic.BadRequestError) {
      if (/credit balance/i.test(e.message || '')) throw new Error('Tài khoản Anthropic hết tiền (nạp ở console.anthropic.com → Billing).');
      throw new Error('Claude từ chối yêu cầu: ' + String(e.message || '').slice(0, 300));
    }
    if (e instanceof Anthropic.APIError) throw new Error(`Lỗi Claude${e.status ? ' ' + e.status : ''}: ${String(e.message || '').slice(0, 300)}`);
    throw e;
  }
  if (r.stop_reason === 'refusal') throw new Error('Claude từ chối trả lời (bộ lọc an toàn' + (r.stop_details && r.stop_details.category ? ': ' + r.stop_details.category : '') + ').');
  if (r.stop_reason === 'max_tokens') throw new Error('Claude trả lời quá dài, bị cắt — thử lại với ít dữ liệu hơn.');
  const text = r.content.filter(b => b.type === 'text').map(b => b.text).join('');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Claude trả về không phải JSON.'); }
  return { data, model: r.model, usage: r.usage };
}
