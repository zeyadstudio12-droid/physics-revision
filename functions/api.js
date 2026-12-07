// Cloudflare Pages Function -> /api
// Keeps the Gemini key server-side. GET /api = quick self-check. POST /api = answer a question.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

// tried in order; first model that answers wins. each has its own time cap (ms)
const PLAN = [
  { model: 'gemini-3.8-flash',      cap: 12000 },
  { model: 'gemini-3.5-flash-lite', cap: 15000 },
  { model: 'gemini-3.6-flash',      cap: 15000 }
];

function json(obj, status) {
  return new Response(JSON.stringify(obj, null, 2), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

async function hit(key, model, parts, capMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), capMs);
  try {
    const res = await fetch(BASE + '/models/' + model + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
      }),
      signal: ctrl.signal
    });
    return { status: res.status, ok: res.ok, raw: await res.text(), model };
  } catch (e) {
    return { status: 0, ok: false, raw: 'timeout or network: ' + String(e), model };
  } finally {
    clearTimeout(timer);
  }
}

function extract(raw) {
  try {
    const d = JSON.parse(raw);
    const c = d.candidates && d.candidates[0];
    if (!c || !c.content || !c.content.parts) return '';
    return c.content.parts.map((p) => p.text || '').join('').trim();
  } catch (e) { return ''; }
}

/* ---------- GET /api : quick self-check ---------- */
export async function onRequestGet(context) {
  const key = context.env.GEMINI_API_KEY;
  const out = { ok: false, key_found: !!key };
  if (!key) { out.message = 'GEMINI_API_KEY مش موجود.'; return json(out); }
  out.key_start = key.slice(0, 3);
  out.key_length = key.length;
  try {
    const r1 = await fetch(BASE + '/models?pageSize=1', { headers: { 'x-goog-api-key': key } });
    out.auth_status = r1.status;
    await r1.text();
    const r = await hit(key, PLAN[0].model, [{ text: 'قول تمام بس' }], 8000);
    out.first_model = PLAN[0].model;
    out.first_status = r.ok ? 'OK' : (r.status + ' ' + r.raw.slice(0, 160).replace(/\s+/g, ' '));
    out.ok = r.ok;
  } catch (e) { out.error = String(e); }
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
6. أي معادلة أو حساب اكتبه في سطر لوحده، من غير كلمات عربية حواليه.
8. ممنوع تمامًا LaTeX: مفيش $ ولا \\frac ولا \\left ولا أقواس زايدة. اكتب المعادلة كنص عادي بالظبط كده: T_F = 9/5 T_C + 32
7. كن مختصر ومباشر. الشكل:
الإجابة: (الحرف + القيمة)
الخطوات: (سطرين أو تلاتة بالحساب)
ملاحظة: (اختياري)`;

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

  const tried = [];
  for (const step of PLAN) {
    const r = await hit(key, step.model, parts, step.cap);
    tried.push(step.model + ': ' + (r.ok ? 'ok' : r.status));

    if (r.ok) {
      const out = extract(r.raw);
      if (out) return json({ text: out, model: step.model });
      tried[tried.length - 1] = step.model + ': empty answer';
      continue;
    }
    if (r.status === 400) {
      return json({
        error: 'upstream', status: 400, message: 'الطلب فيه مشكلة.',
        detail: r.raw.slice(0, 400), tried
      }, 502);
    }
    if (r.status === 401 || r.status === 403) {
      return json({
        error: 'auth', status: r.status, message: 'جوجل رافضة المفتاح.',
        detail: r.raw.slice(0, 300), tried
      }, 502);
    }
  }

  return json({
    error: 'upstream',
    status: 0,
    message: 'جوجل مش بترد دلوقتي (السيرفرات مزنوقة). جرّب تاني بعد شوية.',
    detail: tried.join(' · ')
  }, 502);
}
