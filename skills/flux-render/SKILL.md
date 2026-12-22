---
name: flux-render
description: Generate a photorealistic AI image with FLUX.1-schnell (free, no login) on the Hugging Face Space, driven through the operator's Chrome via browse — 256–2048 px, seedable, 4 steps, no watermark. Use when asked to create/generate/render an image or picture, a photo of X, "a larger render", or a seed variation. Reserved keyword /flux-render. For SVG/illustration drawn in code, just write SVG; for Pollinations (768 px cap) see the fallback.
---

# flux-render — render an image with FLUX.1-schnell

Driver: **browse** (`mcp__browse__*` held → this skill; only `mcp__dsi__*` held →
load the Face door and make every call `mcp__dsi__browse({ tool, args })`).
Target: the Gradio app served DIRECTLY from the Space —
`https://black-forest-labs-flux-1-schnell.hf.space/` — NOT the
`huggingface.co/spaces/...` wrapper (that one nests the app in an iframe whose
"Advanced Settings" accordion does not open through refs; the direct app exposes
every slider as a plain `<input>`).

Why this generator: anonymous, no login, no watermark, 2048 px max, seedable.
Pollinations (`image.pollinations.ai/prompt/<q>?width=..&height=..`) is a
one-URL fallback but hard-caps anonymous output at **768×768** regardless of
`width`/`height`/`model` (verified 2026-12-22 with `model=flux`), and stamps
a corner logo even with `nologo=true`.

## Parameters (the Space's own limits)

| control | range / default | note |
|---|---|---|
| prompt | free text | one sentence; "photorealistic …, 85mm lens, shallow depth of field" reads well |
| seed | 0–2147483647, default 0 | **uncheck "Randomize seed"** or the seed is ignored |
| width / height | 256–2048, default 1024 | 1536 square ≈ 2 MB PNG; 2048 is the ceiling |
| steps | default 4 | schnell is distilled for 4; more is wasted quota |
| guidance | 3.5 (fixed in this UI) | not exposed |

ZeroGPU quota is per caller; the REST API below returns a bare `event: error`
for anonymous callers on a cold IP — that is quota/refusal, not a bug. The UI
path works where the API path fails (observed 2026-12-22), so use the UI first.

## Flow — browse (the path that works)

```js
// 1. open ONE tab, named, browser named (Rule 2 of browse-url)
const t = await tools.mcp__browse__tabs({ action: "new", id: "flux-render", browser: "<browser-id>",
  url: "https://black-forest-labs-flux-1-schnell.hf.space/" });
// 2. set inputs, click Run  — TAB is the NUMERIC tab id from the reply
const run = await tools.mcp__browse__execute({ tab: TAB, code: `
  const out = await page.evaluate(async ([prompt, seed, w, h]) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    await sleep(4000);                                  // Gradio hydration
    const nums = [...document.querySelectorAll('input[type=number]')]; // [seed, width, height, steps]
    const set = (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); };
    set(nums[0], seed);
    const rnd = document.querySelector('input[type=checkbox]'); if (rnd.checked) rnd.click();
    await sleep(300); set(nums[1], w); await sleep(200); set(nums[2], h); await sleep(300);
    const p = document.querySelector('input[type=text]');
    p.focus(); p.value = prompt; p.dispatchEvent(new Event('input',{bubbles:true})); await sleep(300);
    const vals = nums.map(i => i.value);
    [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Run').click();
    return vals;
  }, ["PROMPT", 42, 1536, 1536]);
  return out; ` });
// expect ["42","1536","1536","4"] — anything else means a setter did not take
```

```js
// 3. poll — the result <img> reaches the requested naturalWidth; errors show in [class*=error]
await tools.mcp__browse__execute({ tab: TAB, code: `
  return await page.evaluate(async (w) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 50; i++) {
      const img = [...document.querySelectorAll('img')].find(i => i.naturalWidth === w);
      if (img) return { done: true, w: img.naturalWidth, h: img.naturalHeight };
      const err = document.querySelector('[class*="error"], [role=alert]');
      if (err && /error|quota|exceed/i.test(err.textContent)) return { error: err.textContent.trim().slice(0,300) };
      await sleep(2000);
    }
    return { timeout: true };
  }, 1536); ` });
```

```js
// 4. pull the bytes — fetch the blob IN THE PAGE, stash base64 on window, read it in ≤90k-char chunks
await tools.mcp__browse__execute({ tab: TAB, code: `
  await page.evaluate(async (w) => {
    const img = [...document.querySelectorAll('img')].find(i => i.naturalWidth === w);
    const blob = await (await fetch(img.src)).blob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    window.__b64 = btoa(bin); window.__type = blob.type;
  }, 1536);
  return await page.evaluate(() => ({ len: window.__b64.length, type: window.__type })); ` });
let b64 = '';
for (let off = 0; off < LEN; off += 90000) {
  const r = await tools.mcp__browse__execute({ tab: TAB, code: `return await page.evaluate(([o,n]) => window.__b64.slice(o, o+n), [${off}, 90000]);` });
  b64 += r.content.find(c => c.type === 'text').text.split('\n\n').slice(1).join('').trim();
}
```

```sh
# 5. land it — base64 → webp → png (sips is on every Mac; no rasterizer needed)
printf '%s' "$B64" | base64 -d > out.webp && sips -s format png out.webp --out out.png
# 6. close the tab you opened
```

## REST fallback (no browser held; anonymous quota applies)

```sh
EV=$(curl -s -X POST "https://black-forest-labs-flux-1-schnell.hf.space/gradio_api/call/infer" \
  -H "Content-Type: application/json" --data-binary @req.json | python3 -c "import sys,json;print(json.load(sys.stdin)['event_id'])")
curl -s -N -m 280 "https://black-forest-labs-flux-1-schnell.hf.space/gradio_api/call/infer/$EV"
# req.json: {"data":[{"prompt":"…","seed":42,"randomize_seed":false,"width":1536,"height":1536,"guidance_scale":3.5,"num_inference_steps":4}],"api_name":"/infer"}
# stream: event: complete → data: [{url, ...}] → curl that /file= url.
# event: error ×2 → anonymous quota refused: switch to the browse flow above. One retry, no more.
```

## Traps (each paid a round on 2026-12-22)

- `window`/`document` in the execute CODE body → `Unknown identifier` — they exist only inside `page.evaluate`.
- An execute result over ~100k chars is refused (`the result is N characters`): never return the whole image; stash on `window.__b64` and slice ≤90k per call.
- A returned plain string comes back as `tab: N\n\n<string>` with NO JSON quotes — `JSON.parse` on it throws `Unexpected token 'V'` (the `UklGR…` of a WebP). Take the text after the blank line.
- The Space's own `<img>` for the example thumbnails also exists; select by `naturalWidth === requested`, not `querySelector('img')`.
- Always pass the NUMERIC tab id to `execute`; the named id is malformed JSON there.
- Passing a 1536 request to Pollinations "succeeds" at 768 — check `naturalWidth`, never trust the request.

## Report

Say: generator (FLUX.1-schnell on HF Space), size, seed, prompt, the saved file path, the tab(s) opened and closed, and whether the UI path or the REST fallback was used.
