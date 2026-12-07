// Cloudflare Pages Function -> POST /api
// Holds the Gemini key server-side. Never expose it to the browser.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

const SYSTEM = `أنت مساعد مراجعة لمادة Physics I (Dimensions, Waves, Sound Waves) لطالب مصري.
قواعدك:
1. لو السؤال موجود في المراجع اللي هتوصلك، استخدم نفس الإجابة الصح ونفس السبب.
2. لو الأرقام أو القيم اتغيرت عن المرجع، احسب الإجابة الصح من جديد بالخطوات، واختار أقرب اختيار من الاختيارات لو موجودة.
3. لو السؤال مش في المراجع، حلّه بالفيزياء العادية وقول إنه مش من المراجع.
4. اكتب بالعربي المصري البسيط، والمصطلحات والرموز بالإنجليزي.
5. لو الصورة فيها سؤال، اقرأه الأول واكتبه في أول سطر بصيغة: السؤال: ...
5b. أي معادلة أو حساب اكتبه في سطر لوحده، من غير كلمات عربية حواليه، عشان يظهر صح: مثال "v = 331 + 0.6×20 = 343 m/s"
6. كن مختصر ومباشر. الشكل:
الإجابة: (الحرف + القيمة)
الخطوات: (سطرين أو تلاتة بالحساب)
ملاحظة: (اختياري، لو فيه حاجة مهمة)`;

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
  if (imageB64.length > 6_000_000) return json({ error: 'image_too_large' }, 413);

  let prompt = SYSTEM + '\n\n';
  if (refs) prompt += 'المراجع من ملف المراجعة:\n' + refs + '\n\n';
  prompt += 'سؤال الطالب: ' + (text || '(مكتوب في الصورة)');

  const parts = [{ text: prompt }];
  if (imageB64) parts.push({ inline_data: { mime_type: mime, data: imageB64 } });

  const model = env.GEMINI_MODEL || 'gemini-3.8-flash';
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
              encodeURIComponent(model) + ':generateContent';

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 800 }
      })
    });
  } catch (e) {
    return json({ error: 'network', message: 'مش قادر أوصل لجوجل.' }, 502);
  }

  if (!res.ok) {
    const detail = await res.text();
    let friendly = 'حصل خطأ في الـ AI.';
    if (res.status === 429) friendly = 'الحصة اليومية للـ AI خلصت. جرّب تاني بعد ما تتجدد.';
    if (res.status === 400 || res.status === 403) friendly = 'المفتاح فيه مشكلة. راجع المفتاح على Cloudflare.';
    return json({ error: 'upstream', status: res.status, message: friendly, detail: detail.slice(0, 500) }, 502);
  }

  const data = await res.json();
  const cand = data.candidates && data.candidates[0];
  const out = cand && cand.content && cand.content.parts
    ? cand.content.parts.map(function(p){ return p.text || ''; }).join('').trim()
    : '';

  if (!out) return json({ error: 'empty_answer', message: 'الـ AI مردّش بحاجة. جرّب تاني.' }, 502);

  return json({ text: out });
}
