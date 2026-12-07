// Cloudflare Pages Function -> /api
// Keeps the Gemini key server-side. GET /api runs a self-check; POST /api answers questions.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
// primary first, then lighter models that are less likely to be congested
const MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const WAITS = [0, 400, 1000]; // ms before each round of attempts

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function json(obj, status) {
  return new Response(JSON.stringify(obj, null, 2), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

async function hit(key, model, parts, auth) {
  const headers = auth === 'bearer'
    ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
    : { 'Content-Type': 'application/json', 'x-goog-api-key': key };
  try {
    const res = await fetch(BASE + '/models/' + model + ':generateContent', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
      })
    });
    return { status: res.status, ok: res.ok, raw: await res.text(), model };
  } catch (e) {
    return { status: 0, ok: false, raw: String(e), model };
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

/* ---------- GET /api : self-check, open it in the browser ---------- */
export async function onRequestGet(context) {
  const key = context.env.GEMINI_API_KEY;
  const out = { ok: false, key_found: !!key };
  if (!key) {
    out.message = 'GEMINI_API_KEY مش موجود على المشروع.';
    return json(out);
  }
  out.key_start = key.slice(0, 3);
  out.key_length = key.length;

  try {
    const r1 = await fetch(BASE + '/models?pageSize=1', { headers: { 'x-goog-api-key': key } });
    out.auth_status = r1.status;           // 200 = المفتاح مقبول
    await r1.text();

    out.models = {};
    for (const m of MODELS) {
      const r = await hit(key, m, [{ text: 'قول تمام بس' }], 'key');
      out.models[m] = r.ok ? 'OK' : (r.status + ' ' + r.raw.slice(0, 120).replace(/\s+/g, ' '));
      if (r.ok) out.ok = true;
    }
    if (out.ok) out.message = 'شغال 👌';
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
  for (let round = 0; round < WAITS.length; round++) {
    if (WAITS[round]) await sleep(WAITS[round]);
    for (const model of MODELS) {
      let r = await hit(key, model, parts, 'key');

      // key rejected? try bearer auth once before giving up
      if (r.status === 401 || r.status === 403) {
        r = await hit(key, model, parts, 'bearer');
        if (r.status === 401 || r.status === 403) {
          return json({
            error: 'auth', status: r.status,
            message: 'جوجل رافضة المفتاح.',
            detail: r.raw.slice(0, 300)
          }, 502);
        }
      }

      last = r;
      if (r.ok) {
        const out = extract(r.raw);
        if (out) return json({ text: out, model });
        continue; // empty answer, try next model
      }
      // 400 = bad request shape: retrying won't help
      if (r.status === 400) {
        return json({
          error: 'upstream', status: 400,
          message: 'الطلب فيه مشكلة.',
          detail: r.raw.slice(0, 400)
        }, 502);
      }
    }
  }

  const st = last ? last.status : 0;
  let friendly = 'جوجل مش راضية ترد دلوقتي. جرّب تاني بعد لحظات.';
  if (st === 429) friendly = 'الحصة اليومية للـ AI خلصت. بتتجدد 10 الصبح بتوقيت القاهرة.';
  if (st === 404) friendly = 'اسم الموديل مش موجود.';
  return json({
    error: 'upstream', status: st, message: friendly,
    detail: (last ? last.raw : '').slice(0, 400)
  }, 502);
}
