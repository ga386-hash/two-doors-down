// Vercel serverless function: sends the waitlist texts through Twilio.
// The browser never sees the Twilio keys. It only says "text party X" and proves it's a signed-in host;
// this function looks up the phone number in the database itself, so nobody can use it to text random numbers.
//
// Needs these Environment Variables in Vercel (Project > Settings > Environment Variables):
//   TWILIO_ACCOUNT_SID   starts with AC...
//   TWILIO_AUTH_TOKEN    from the Twilio console
//   TWILIO_FROM          your Twilio phone number, like +18885551234
//   SUPABASE_URL         same as in config.js
//   SUPABASE_ANON_KEY    same as in config.js

const ID_RE = /^[0-9a-f-]{36}$/i;

function toE164(phone){
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  if (d.length >= 8 && d.length <= 15) return "+" + d;
  return "";
}

module.exports = async function handler(req, res){
  if (req.method !== "POST") { res.status(405).json({error:"Use POST"}); return; }
  // .trim() ignores stray spaces or line breaks that sneak in when keys are pasted into Vercel
  const env = k => String(process.env[k] || "").trim().replace(/^["']|["']$/g, "");
  const TWILIO_ACCOUNT_SID = env("TWILIO_ACCOUNT_SID"), TWILIO_AUTH_TOKEN = env("TWILIO_AUTH_TOKEN"), TWILIO_FROM = env("TWILIO_FROM"),
        SUPABASE_URL = env("SUPABASE_URL"), SUPABASE_ANON_KEY = env("SUPABASE_ANON_KEY");
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
    res.status(501).json({error:"Automatic texts aren't set up yet."}); return;
  }
  const body = typeof req.body === "string" ? safeJson(req.body) : (req.body || {});
  const partyId = String(body.partyId || ""), kind = body.kind === "ready" ? "ready" : "added";
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!ID_RE.test(partyId) || !token) { res.status(400).json({error:"Bad request"}); return; }

  const sb = (path, opts = {}) => fetch(SUPABASE_URL.replace(/\/$/, "") + path, {
    ...opts,
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + token, "Content-Type": "application/json", ...(opts.headers || {}) }
  });

  try {
    // 1. The caller must be a signed-in host (the database checks the token).
    const hostRes = await sb("/rest/v1/rpc/is_host", { method:"POST", body:"{}" });
    if (!hostRes.ok || (await hostRes.json()) !== true) { res.status(403).json({error:"Only hosts can send texts."}); return; }

    // 2. Look up the party (security rules only let hosts read it).
    const pRes = await sb(`/rest/v1/parties?id=eq.${partyId}&select=id,name,size,phone,quote,status,texted_at,ready_texted_at`);
    const rows = pRes.ok ? await pRes.json() : [];
    const p = rows[0];
    if (!p) { res.status(404).json({error:"Party not found"}); return; }
    const to = toE164(p.phone);
    if (!to) { res.status(200).json({skipped:"No phone number"}); return; }
    if (kind === "added" && p.texted_at) { res.status(200).json({skipped:"Already texted"}); return; }
    if (kind === "ready" && p.ready_texted_at) { res.status(200).json({skipped:"Already texted"}); return; }

    const nRes = await sb("/rest/v1/rpc/restaurant_name", { method:"POST", body:"{}" });
    const restaurant = nRes.ok ? await nRes.json() : "The restaurant";
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const link = `https://${host}/#p-${p.id}`;
    const text = kind === "ready"
      ? `${restaurant}: ${p.name}, your table is ready! Please head back to the host stand. ${link}`
      : `${restaurant}: You're on the list, party of ${p.size}, about ${p.quote} min. Grab a drink deal at a spot nearby while you wait, and we'll text you when your table is ready: ${link}`;

    // 3. Send through Twilio.
    const tw = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(TWILIO_ACCOUNT_SID + ":" + TWILIO_AUTH_TOKEN).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: to, From: TWILIO_FROM, Body: text }).toString()
    });
    const twJson = await tw.json().catch(() => ({}));
    const now = new Date().toISOString();
    if (!tw.ok) {
      const msg = (twJson && twJson.message) ? String(twJson.message).slice(0, 200) : "Twilio couldn't send the text.";
      await sb(`/rest/v1/parties?id=eq.${partyId}`, { method:"PATCH", body: JSON.stringify({ text_error: msg }) });
      res.status(502).json({error: msg}); return;
    }
    // 4. Remember it was sent so it never goes out twice.
    await sb(`/rest/v1/parties?id=eq.${partyId}`, { method:"PATCH", body: JSON.stringify(kind === "ready" ? { ready_texted_at: now, text_error: null } : { texted_at: now, text_error: null }) });
    res.status(200).json({sent:true});
  } catch (e) {
    res.status(500).json({error:"Couldn't send the text. Try again."});
  }
};

function safeJson(s){ try { return JSON.parse(s); } catch(_) { return {}; } }
