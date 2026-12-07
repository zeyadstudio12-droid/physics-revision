// Cloudflare Pages Function -> /api
// Keeps the Gemini key server-side. GET /api runs a self-check; POST /api answers questions.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODELS = ['gemini-3.8-flash', 'gemini-flash-latest'];

function json(obj, status) {
  return new Response(JSON.stringify(obj, null, 2), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

/* ---------- GET /api : self-check, open it in the browser ---------- */
export async function onRequestGet(context) {
  const key = context.env.GEMINI_API_KEY;
  const out = { ok: false, key_found: !!key };
  if (!key) {
    out.message = 'GEMINI_API_KEY مش موجود على المشروع. راجع Variables and secrets.';
    return json(out);
  }
  out.key_start = key.slice(0, 3);
  out.key_length = key.length;

  try {
    const r1 = await fetch(BASE + '/models?pageSize=1', { headers: { 'x-goog-api-key': key } });
    out.list_status = r1.status;
    out.list_body = (await r1.text()).slice(0, 300);

    const r2 = await fetch(BASE + '/models/' + MODELS[0] + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'قول تمام بس' }] }],
        generationConfig: { maxOutputTokens: 64 }
      })
    });
    out.gen_status = r2.status;
    out.gen_body = (await r2.text()).slice(0, 400);

    out.ok = r1.status === 200 && r2.status === 200;
    if (out.ok) out.message = 'المفتاح شغال 👌';
  } catch (e) {
    out.error = String(e);
  }
  return json(out);
}

/* ---------- POST /api : answer a question ---------- */
const SYSTEM = `أنت مساعد مراجعة لمادة Physics I (Dimensions, Waves, Sound Waves) لطالب مصري.
قواعدك:
1. لو السؤال موجود في المراجع اللي هتوصلك، استخدم نفس الإجابة الصح ونفس السبب.
2. لو الأرقام أو القيم اتغيرت عن المرجع، احسب الإجابة الصح من جديد بالخطوات، واختار أقرب اختيار من الاختيارات لو موجودة.
3. لو السؤال مش في المراجع، حلّه بالفيزياء العادية وقول إنه مش من المراجع.
4. اكتب بالعربي المصري البسيط، والمصطلحات والرموز بالإنجليزي.
5. لو الصورة فيها سؤال، اقرأه الأول واكتبه في أول سطر بصيغة: السؤال: ...
6. أي معادلة أو حساب اكتبه في سطر لوحده، من غير كلمات عربية حواليه، عشان يظهر صح.
7. كن مختصر ومباشر. الشكل:
الإجابة: (الحرف + القيمة)
الخطوات: (سطرين أو تلاتة بالحساب)
ملاحظة: (اختياري)`;

async function callGemini(key, model, parts, extraHeaders) {
  const headers = Object.assign(
    { 'Content-Type': 'application/json', ...(extraHeaders || { 'x-goog-api-key': key }) }
  );
  const res = await fetch(BASE + '/models/' + model + ':generateContent', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
    })
  });
  const raw = await res.text();
  return { status: res.status, ok: res.ok, raw };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const key = env.GEMINI_API_KEY;
  if (!key) return json({ error: 'missing_key', message: 'GEMINI_API_KEY غير مضبوط على المشروع.' }, 500);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_request' }, 400); }

  const text = String(body.text || '').slice(0, 2000);
  const refs = String(body.refs || '').slice(0, 4000);
  const imageB64 = body.image ? String(body.image) : '';
  const mime = String(body.mime || 'image/jpeg');

  if (!text && !imageB64) return json({ error: 'empty' }, 400);
  if (imageB64.length > 6000000) return json({ error: 'image_too_large' }, 413);

  let prompt = SYSTEM + '\n\n';
  if (refs) prompt += 'المراجع من ملف المراجعة:\n' + refs + '\n\n';
  prompt += 'سؤال الطالب: ' + (text || '(مكتوب في الصورة)');

  const parts = [{ text: prompt }];
  if (imageB64) parts.push({ inline_data: { mime_type: mime, data: imageB64 } });

  let last = null;
  for (const model of MODELS) {
    for (const hdr of [{ 'x-goog-api-key': key }, { Authorization: 'Bearer ' + key }]) {
      let r;
      try { r = await callGemini(key, model, parts, hdr); }
      catch (e) { last = { status: 0, raw: String(e) }; continue; }
      last = r;
      if (!r.ok) {
        if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) continue;
        break;
      }
      const data = JSON.parse(r.raw);
      const cand = data.candidates && data.candidates[0];
      const out = cand && cand.content && cand.content.parts
        ? cand.content.parts.map(function (p) { return p.text || ''; }).join('').trim()
        : '';
      if (out) return json({ text: out, model: model });
      last = { status: 200, raw: 'empty candidate: ' + r.raw.slice(0, 300) };
      break;
    }
    if (last && last.ok) break;
  }

  const st = last ? last.status : 0;
  let friendly = 'حصل خطأ في الـ AI.';
  if (st === 429) friendly = 'الحصة اليومية للـ AI خلصت. بتتجدد 10 الصبح بتوقيت القاهرة.';
  if (st === 400) friendly = 'الطلب نفسه فيه مشكلة.';
  if (st === 401 || st === 403) friendly = 'المفتاح مرفوض من جوجل.';
  if (st === 404) friendly = 'اسم الموديل مش موجود.';
  return json({
    error: 'upstream',
    status: st,
    message: friendly,
    detail: (last ? last.raw : '').slice(0, 600)
  }, 502);
}
