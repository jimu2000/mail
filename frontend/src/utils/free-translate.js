// Free no-key translation: browser Translator API first, MyMemory fallback.
export function detectTarget(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjk > text.length * 0.1 ? { from: 'zh-CN', to: 'en' } : { from: 'en', to: 'zh-CN' };
}
export function chunkText(text, size = 450) {
  const chunks = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(' ', size);
    if (cut < size * 0.5) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) chunks.push(rest);
  return chunks;
}
async function viaBrowser(text, from, to) {
  if (!('Translator' in window)) return null;
  const avail = await window.Translator.availability({ sourceLanguage: from, targetLanguage: to });
  if (avail === 'unavailable') return null;
  const tr = await window.Translator.create({ sourceLanguage: from, targetLanguage: to });
  return tr.translate(text);
}
async function viaMyMemory(text, from, to) {
  const out = [];
  for (const chunk of chunkText(text)) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${from}|${to}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`translate ${res.status}`);
    const data = await res.json();
    const t = data?.responseData?.translatedText;
    if (!t || t.includes('MYMEMORY WARNING')) throw new Error('免费翻译额度已用完，明天再试');
    out.push(t);
  }
  return out.join('');
}
export async function freeTranslate(text, target) {
  const detected = detectTarget(text);
  const to = target || detected.to;
  const from = to.startsWith('zh') ? 'en'
    : (detected.from === to ? 'zh-CN' : detected.from);
  if (from === to) return { text, language: to };
  try {
    const r = await viaBrowser(text, from, to);
    if (r) return { text: r, language: to };
  } catch { /* fallback */ }
  return { text: await viaMyMemory(text, from, to), language: to };
}
