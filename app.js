/* Two Doors Down: app logic. Data lives in Supabase; see supabase/schema.sql for the tables and security rules. */
{
const CFG = window.TDD_CONFIG || {};
const app = document.getElementById("app");
const hasKeys = CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase;
const sb = hasKeys ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY) : null;

/* ---------- small helpers ---------- */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const round2 = n => Math.round(n*100)/100;
const money = n => "$" + round2(+n||0).toFixed(2);
const now = () => Date.now();
const mins = ms => Math.max(0, Math.round(ms/60000));
const ts = v => v ? Date.parse(v) : 0;
const initialsRaw = n => String(n||"?").trim().split(/\s+/).map(w=>w[0]).join("").slice(0,2).toUpperCase();
const initials = n => esc(initialsRaw(n));
const clock = () => { const d=new Date(); return (d.getHours()%12||12)+":"+String(d.getMinutes()).padStart(2,"0"); };
const fmtPct = p => (Math.round(p*100)/100) + "%";
const cleanPrice = v => round2(Math.min(9999, Math.max(0, parseFloat(v)||0)));
const cleanPct = v => round2(Math.min(100, Math.max(0, parseFloat(v)||0)));
const USER_DOMAIN = "users.twodoorsdown.app";   // usernames become logins like name@users.twodoorsdown.app (never emailed)
const cleanUser = u => String(u||"").trim().toLowerCase();
const validUser = u => /^[a-z0-9_.-]{3,24}$/.test(u);
const COLORS = ["#c2410c","#2f6f57","#6b2d55","#1d4ed8","#a16207","#0e7490","#be123c","#3f3f46"];
let toastTimer = 0;
function toast(msg){ const t=document.getElementById("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(()=>{ t.hidden = true; }, 5000); }
const errMsg = e => (e && (e.message || e.error_description)) || "Something went wrong. Try again.";

/* ---------- state ---------- */
let RESTAURANT = {name:"the restaurant"};
let venues = [], menuItems = [], parties = [], diner = null;
let me = null;                 // {id, username, role, venue_id}
let route = "", ui = {stage:"", pick:"", cart:{}}, authMode = "login", authErr = "", busy = false, copied = "", range = "tonight";

const V = id => venues.find(v => v.id === id);
const menuOf = vid => menuItems.filter(m => m.venue_id === vid);
const listed = v => v ? menuOf(v.id).filter(m => m.on) : [];
const salePrice = m => round2(m.price * (100 - m.pct) / 100);
const maxPct = vid => Math.max(0, ...listed(V(vid)).map(m => m.pct));
const dealText = vid => maxPct(vid) ? "Up to " + fmtPct(maxPct(vid)) + " off" : "No deal right now";
const vName = id => (V(id) || {name:"a partner spot"}).name;

const shortName = n => initialsRaw(String(n||"").replace(/^(the|a|an)\s+/i, ""));
const normVenue = r => ({id:r.id, name:r.name, kind:r.kind, walk:r.walk_min, color:r.color, accepting:r.accepting, short:shortName(r.name), owner:r.owner});
const normItem = r => ({id:r.id, venue_id:r.venue_id, name:r.name, price:+r.price, on:r.on_list, pct:+r.pct, sort:r.sort, created:ts(r.created_at)});
const normParty = r => ({id:r.id, name:r.name, size:r.size, phone:r.phone||"", quote:r.quote, status:r.status, venue:r.venue_id||"",
  lines:r.lines||[], subtotal:+r.subtotal||0, discount:+r.discount||0, total:+r.total||0, held:!!r.held,
  created:ts(r.created_at), landedAt:ts(r.landed_at), exploredAt:ts(r.explored_at), viewedAt:ts(r.viewed_at), choseAt:ts(r.chose_at),
  paidAt:ts(r.paid_at), arrivedAt:ts(r.arrived_at), readyAt:ts(r.ready_at), onWayAt:ts(r.on_way_at), seatedAt:ts(r.seated_at),
  textedAt:ts(r.texted_at), readyTextedAt:ts(r.ready_texted_at), textError:r.text_error||""});

/* ---------- data ---------- */
async function loadPublic(){
  const [v, m] = await Promise.all([
    sb.from("venues").select("*").order("created_at"),
    sb.from("menu_items").select("*").order("sort").order("created_at")
  ]);
  if (!v.error) venues = v.data.map(normVenue);
  if (!m.error) menuItems = m.data.map(normItem);
  render();
}
async function loadParties(){
  if (!me) { parties = []; return; }
  const since = new Date(now() - 30*86400000).toISOString();
  const { data, error } = await sb.from("parties").select("*").gte("created_at", since).order("created_at");
  if (error) { toast(errMsg(error)); return; }
  parties = data.map(normParty); render();
}
let pubTimer = 0, partyTimer = 0, channels = [];
const soon = (which) => { if (which==="pub") { clearTimeout(pubTimer); pubTimer = setTimeout(loadPublic, 250); } else { clearTimeout(partyTimer); partyTimer = setTimeout(loadParties, 250); } };
function subscribe(){
  channels.forEach(c => sb.removeChannel(c)); channels = [];
  channels.push(sb.channel("public-menu")
    .on("postgres_changes", {event:"*", schema:"public", table:"venues"}, ()=>soon("pub"))
    .on("postgres_changes", {event:"*", schema:"public", table:"menu_items"}, ()=>soon("pub"))
    .subscribe());
  if (me) channels.push(sb.channel("parties-" + me.id)
    .on("postgres_changes", {event:"*", schema:"public", table:"parties"}, ()=>soon("parties"))
    .subscribe());
}
async function loadMe(){
  const { data:{ session } } = await sb.auth.getSession();
  if (!session) { me = null; return; }
  const { data } = await sb.from("profiles").select("*").eq("user_id", session.user.id).maybeSingle();
  me = data ? {id:session.user.id, username:data.username, role:data.role, venue_id:data.venue_id} : {id:session.user.id, username:(session.user.email||"").split("@")[0], role:null};
}
// One write at a time; failures show a short message and reload the truth from the server.
let chain = Promise.resolve();
function write(fn){ chain = chain.then(async ()=>{ const r = await fn(); if (r && r.error) { toast(errMsg(r.error)); loadPublic(); loadParties(); } return r; }).catch(e=>toast(errMsg(e))); return chain; }

/* automatic texts: ask our server function (api/notify.js) to text a party */
// Automatic texts (Twilio) are switched off. Set AUTO_TEXT to true to turn them back on.
const AUTO_TEXT = false;
let textingOff = !AUTO_TEXT;
async function notify(partyId, kind){
  if (textingOff) return;
  try {
    const { data:{ session } } = await sb.auth.getSession(); if (!session) return;
    const r = await fetch("api/notify", {method:"POST", headers:{"Content-Type":"application/json", Authorization:"Bearer " + session.access_token}, body:JSON.stringify({partyId, kind})});
    const j = await r.json().catch(()=>({}));
    if (r.status === 501 || r.status === 404 && !j.error) { textingOff = true; toast("Automatic texts aren't set up yet. Use Text guest for now."); return; }
    if (!r.ok) toast("Text didn't send: " + (j.error || "unknown error") + " Use Text guest instead.");
    else if (j.sent) toast(kind==="ready" ? "Texted them that their table is ready." : "Texted them their waitlist link.");
  } catch(_) { toast("Text didn't send. Use Text guest instead."); }
  loadParties();
}

/* diner: their own party only, through the private link */
let dinerPoll = 0, landed = {};
async function loadDiner(id){
  const { data, error } = await sb.rpc("get_party", {p_id:id});
  if (error) { diner = {missing:true, id}; render(); return; }
  diner = data ? normParty(data) : {missing:true, id};
  if (data && !diner.landedAt && !landed[id]) { landed[id]=1; dinerDo("land"); }
  render();
}
async function dinerDo(action, extra){
  const { data, error } = await sb.rpc("diner_action", {p_id:diner.id, p_action:action, p_venue:(extra&&extra.venue)||null, p_cart:(extra&&extra.cart)||null});
  if (error) { toast(errMsg(error)); loadDiner(diner.id); return false; }
  if (data) diner = normParty(data); render(); return true;
}

/* ---------- routing ---------- */
const roleHome = () => !me || !me.role ? "start" : me.role==="host" ? "host" : "bar";
function allowed(h){
  if (h.startsWith("p-") || h==="start" || h==="login-host" || h==="login-bar") return true;
  if (!me || !me.role) return false;
  if (me.role==="host") return ["host","diner","tonight"].includes(h);
  return h==="bar";
}
function renderNav(){
  const nav = document.getElementById("nav"); let links = [];
  if (route.startsWith("p-") && (!me || me.role!=="host")) { nav.innerHTML = ""; return; }
  if (me && me.role==="host") links = [["host","Waitlist"],["diner","Diner view"],["tonight","Tonight"]];
  else if (me && me.role==="bar" && V(me.venue_id)) links = [["bar", V(me.venue_id).name]];
  const back = route!=="start";
  nav.innerHTML = links.map(([h,l])=>`<a href="#${h}" class="${route===h||(h==="diner"&&route.startsWith("p-"))?"on":""}">${esc(l)}</a>`).join("")
    + (back ? `<button class="switch" data-a="back-start" aria-label="Back to the start page">‹ Back</button>` : "");
}
function readRoute(){
  let h = location.hash.slice(1) || roleHome();
  if (!/^[a-z0-9-]+$/i.test(h)) h = roleHome();
  if (!allowed(h)) { h = (h==="host"||h==="diner"||h==="tonight") ? "login-host" : h==="bar" ? "login-bar" : roleHome(); try { history.replaceState(null, "", "#"+h); } catch(_){} }
  if (h !== route){
    if (h.startsWith("p-")) { ui = {stage:"", pick:"", cart:{}}; diner = null; clearInterval(dinerPoll); const id = h.slice(2); loadDiner(id); dinerPoll = setInterval(()=>loadDiner(id), 4000); }
    else clearInterval(dinerPoll);
    if (h.startsWith("login-")) { authErr = ""; }
    route = h; window.scrollTo(0,0);
  }
  renderNav(); render();
}
window.addEventListener("hashchange", readRoute);
const go = h => { if (location.hash.slice(1) === h) readRoute(); else location.hash = h; };

/* ---------- derived ---------- */
const active = () => parties.filter(p => p.status !== "seated" && p.status !== "left").sort((a,b)=>a.created-b.created);
function where(p){
  if (p.status === "seated") return ["Seated", "g"];
  if (p.status === "left") return ["Left list", ""];
  if (p.status === "ready") return [p.onWayAt ? "Walking back" : "Table ready", "e"];
  if (p.venue && p.paidAt) return [vName(p.venue) + " · " + money(p.total), "g"];
  if (p.venue) return ["Heading to " + vName(p.venue), "g"];
  if (p.exploredAt) return ["Browsing spots", "y"];
  if (p.landedAt) return ["Opened link", "y"];
  return ["Waiting here", ""];
}
const remain = p => (p.created + p.quote*60000) - now();
const dinerLink = id => location.origin + location.pathname + "#p-" + id;
const readyText = p => `${RESTAURANT.name}: ${p.name}, your table is ready! Please head back to the host stand.`;
const smsText = p => `${RESTAURANT.name}: You're on the list, party of ${p.size}, about ${p.quote} min. Get a drink deal at a spot nearby while you wait, and we'll tell you when your table is ready: ${dinerLink(p.id)}`;
const smsNum = ph => { const d=String(ph||"").replace(/\D/g,""); return d.length===10 ? "+1"+d : d.length===11&&d[0]==="1" ? "+"+d : d ? "+"+d : ""; };
const smsHref = p => { const n=smsNum(p.phone), body=encodeURIComponent(p.status==="ready"?readyText(p):smsText(p)); return n ? "sms:"+n+(/iPhone|iPad|Macintosh/.test(navigator.userAgent)?"&":"?")+"body="+body : ""; };

/* ---------- setup notice ---------- */
function setupView(){
  return `<section class="hero"><h1>Almost there.</h1><p>Add your Supabase project URL and anon key to <b>config.js</b>, then reload this page. The README walks through it step by step.</p></section>`;
}

/* ---------- start ---------- */
function startView(){
  const signed = me && me.role ? `<div class="signed"><span class="note" style="font-size:15px">Signed in as <b>${esc(me.username)}</b> (${me.role==="host"?"host":esc(vName(me.venue_id))})</span>
      <a class="btn s b" href="#${roleHome()}">Continue</a><button class="btn s lnk" data-a="logout">Log out</button></div>` : "";
  return `<section class="hero" style="padding-bottom:0"><h1>A long wait becomes<br>a better night out.</h1><p>Diners waiting for a table relax at the quiet bar next door, order ahead with the bar's deals, and get a ping when it's time to walk back. Choose your side to get started.</p></section>
  ${signed}
  <div class="roles">
    <button class="role" data-a="role-host"><span class="ic" style="background:var(--acc-soft)"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="var(--acc)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11h18M5 11V8a7 7 0 0 1 14 0v3M4 15h16M7 19h10"/></svg></span>
      <h2>Restaurant host</h2><p>Run the waitlist, text guests, see partner bars' live deals, and call parties back when tables open.</p><span class="go">Continue as host ›</span></button>
    <button class="role" data-a="role-bar"><span class="ic" style="background:light-dark(#e9f0ff,#14233d)"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h14l-7 9zM12 12v8M8 21h8"/></svg></span>
      <h2>Bar or café</h2><p>Pick what waiting diners can order, set a discount on each item, and see who's on the way.</p><span class="go">Continue as bar ›</span></button>
  </div>
  <p class="note" style="text-align:center;margin-top:24px">Diners don't pick a side. They open the link the host texts them.</p>
  ${phoneDemo()}
  ${statTiles()}`;
}
function phoneDemo(){
  const demo = {size:2, quote:40, created:now()-22*60000};
  const shown = venues.filter(v=>v.accepting).slice(0,2);
  const fallback = [{name:"The Lantern Bar", short:"LB", color:"#c2410c", walk:2, id:""},{name:"Pocket Café", short:"PC", color:"#2f6f57", walk:4, id:""}];
  const list = shown.length ? shown : fallback;
  return `<div class="stage"><div class="iphone"><div class="screen">${statusBar()}
    <p class="from">Text Message · Today ${clock()}</p>
    <div class="sms"><b>${esc(RESTAURANT.name)}</b><br>You're on the list, party of 2. Grab a drink nearby while you wait.</div>
    ${waitHead(demo)}
    ${list.map((v,i)=>`<div class="venue ${i===0?"on":""}"><div class="vi" style="background:${esc(v.color)}">${esc(v.short)}</div><div class="who"><b>${esc(v.name)}</b><span>${esc(v.walk)} min walk · ${v.id?esc(dealText(v.id)):"15% off"}</span></div></div>`).join("")}
    <div class="spacer"></div><span class="btn p">Order and pay at ${esc(list[0].name)}</span>
  </div></div></div>`;
}
function statTiles(){
  return `<div class="tiles">
    <div class="tile"><h3>For diners</h3><div class="stat">72%</div><p>won't wait more than 30 minutes for a table. Now they don't have to stand around.</p></div>
    <div class="tile"><h3>For restaurants</h3><div class="stat">0</div><p>crowd at the host stand. Fewer walkouts, and it's free to join.</p></div>
    <div class="tile"><h3>For bars and cafés</h3><div class="stat">65%</div><p>of seats sat empty at one nearby bar during the peak restaurant wait.</p></div>
  </div>
  <p class="note" style="text-align:center;margin-top:20px">Figures from the team's research: Toast via Chowhound, and our Nov 10 seat count at a bar near Rosemary's.</p>
  <section class="center"><h2>One flat plan. $50 a month.</h2>
    <p style="color:var(--mute);font-size:19px;max-width:560px;margin:12px auto 0">Partner bars choose what waiting diners can order and set the discount on each item. Restaurants and diners use it free.</p>
    <div class="cta"><button class="btn k" data-a="totop">Choose your side</button></div></section>`;
}
const statusBar = () => `<div class="status"><span>${clock()}</span><svg aria-hidden="true" width="62" height="12" viewBox="0 0 62 12" fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/><rect x="34" y="0.5" width="24" height="11" rx="3.5" fill="none" stroke="currentColor" opacity=".4"/><rect x="36" y="2.5" width="18" height="7" rx="2"/><rect x="59" y="4" width="2" height="4" rx="1" opacity=".4"/></svg></div>`;

/* ---------- sign in / create account ---------- */
function authView(kind){
  const isBar = kind==="bar";
  // signed in but the account was never finished (e.g. wrong host code): finish setup
  const finishing = me && !me.role;
  if (me && me.role && me.role!==kind) return `<section class="hero" style="padding-bottom:0"><h1>You're signed in as a ${me.role==="host"?"host":"bar"}.</h1><p>Log out first to use a ${isBar?"bar":"host"} account on this device.</p></section>
    <div class="cta"><button class="btn b" data-a="logout">Log out</button><a class="btn lnk" href="#${roleHome()}">Go to my page ›</a></div>`;
  const mode = finishing ? "finish" : authMode;
  const extra = (mode==="signup" || mode==="finish") ? (isBar ? `
      <label>Bar or café name<input id="aName" required maxlength="40" placeholder="The Lantern Bar" autocomplete="organization"></label>
      <label>What kind of spot<input id="aKind" maxlength="40" placeholder="Cocktail bar"></label>
      <label>Walk from ${esc(RESTAURANT.name)} (minutes)<input id="aWalk" type="number" min="0" max="30" value="3" required></label>
      <div><label style="margin-bottom:8px">Color</label><div class="swatches">${COLORS.map((c,i)=>`<label><input type="radio" name="aColor" value="${c}" ${i===0?"checked":""} aria-label="Color ${c}"><span style="background:${c}"></span></label>`).join("")}</div></div>`
    : `<label>Host code from your manager<input id="aCode" required maxlength="60" autocomplete="off"></label>`) : "";
  return `<section class="hero" style="padding-bottom:0"><h1>${isBar?"Bar or café":"Restaurant host"}</h1>
    <p>${finishing?"One more step to finish setting up your account.":mode==="signup"?(isBar?"Create your bar's account. You'll use this username and password every time.":"Create your host account with the code your manager gave you."):"Log in with your username and password."}</p></section>
  <div class="auth card">
    ${finishing?"":`<div class="seg"><button class="${mode==="login"?"on":""}" data-a="mode-login">Log in</button><button class="${mode==="signup"?"on":""}" data-a="mode-signup">Create account</button></div>`}
    <form id="authForm" data-kind="${kind}" data-mode="${mode}">
      ${finishing?`<p class="note" style="margin:0">Signed in as <b>${esc(me.username)}</b>.</p>`:`
      <label>Username<input id="aUser" required minlength="3" maxlength="24" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="${isBar?"lanternbar":"marlowes-host"}"></label>
      <label>Password<input id="aPass" type="password" required minlength="8" autocomplete="${mode==="signup"?"new-password":"current-password"}" placeholder="At least 8 characters"></label>`}
      ${extra}
      ${authErr?`<div class="err" role="alert">${esc(authErr)}</div>`:""}
      <button class="btn b" ${busy?"disabled":""}>${busy?"One moment…":mode==="login"?"Log in":mode==="finish"?"Finish setup":"Create account"}</button>
      ${finishing?`<button type="button" class="btn lnk" data-a="logout">Log out</button>`:""}
    </form>
  </div>
  <p class="note" style="text-align:center;margin-top:16px">Usernames: 3 to 24 letters, numbers, dots, dashes or underscores.</p>`;
}
async function submitAuth(form){
  const kind = form.dataset.kind, mode = form.dataset.mode;
  const val = id => (document.getElementById(id)||{}).value || "";
  authErr = ""; busy = true; render();
  try {
    let username = me ? me.username : cleanUser(val("aUser"));
    if (mode!=="finish") {
      if (!validUser(username)) throw new Error("Usernames are 3 to 24 letters, numbers, dots, dashes or underscores.");
      const email = username + "@" + USER_DOMAIN, password = val("aPass");
      if (mode==="login") {
        const { error } = await sb.auth.signInWithPassword({email, password});
        if (error) throw new Error(/invalid/i.test(error.message) ? "Wrong username or password." : error.message);
      } else {
        const { data, error } = await sb.auth.signUp({email, password});
        if (error) throw new Error(/registered|exists/i.test(error.message) ? "That username is taken. Try another, or log in." : error.message);
        if (!data.session) throw new Error("Account made, but Supabase wants an email confirmation. Turn off \"Confirm email\" in Supabase (see the README), then log in.");
      }
      await loadMe();
    }
    if (me && !me.role && (mode==="signup" || mode==="finish")) {
      if (kind==="bar") {
        const name = val("aName").trim(); if (!name) throw new Error("Add your bar or café's name.");
        const color = (document.querySelector('input[name="aColor"]:checked')||{}).value || COLORS[0];
        const { error } = await sb.rpc("register_bar", {p_username:username, p_name:name, p_kind:val("aKind").trim()||"Bar", p_walk:Math.max(0,Math.min(30,parseInt(val("aWalk"))||3)), p_color:color});
        if (error) throw new Error(error.message);
      } else {
        const { error } = await sb.rpc("claim_host", {p_username:username, p_code:val("aCode").trim()});
        if (error) throw new Error(/wrong host code/i.test(error.message) ? "That host code isn't right. Check with your manager." : error.message);
      }
      await loadMe();
    }
    if (me && me.role && me.role!==kind) { authErr = ""; }
    busy = false; await loadPublic(); await loadParties(); subscribe();
    if (me && me.role) go(roleHome()); else render();
  } catch(e) { busy = false; authErr = errMsg(e); render(); }
}
async function logout(){ await sb.auth.signOut(); me = null; parties = []; copied = ""; subscribe(); go("start"); renderNav(); }

/* ---------- host ---------- */
function hostView(){
  const list = active();
  return `<div class="head"><h1>${esc(RESTAURANT.name)} waitlist</h1><p>${list.length} ${list.length===1?"party":"parties"} waiting · ${list.filter(p=>p.venue).length} at partner spots</p></div>
  <div class="grid two"><section>
    <form class="card form" id="addForm">
      <label>Name<input id="fName" required maxlength="40" autocomplete="off" placeholder="Alicia C."></label>
      <label>Party<input id="fSize" type="number" min="1" max="20" value="2" required></label>
      <label>Phone<input id="fPhone" type="tel" maxlength="20" placeholder="Optional"></label>
      <label>Quoted wait<select id="fQuote">${[15,20,30,40,45,60,75,90].map(m=>`<option value="${m}"${m===40?" selected":""}>${m} min</option>`).join("")}</select></label>
      <button class="btn b">Add</button>
    </form>
    <div class="list">${list.length ? list.map(hostRow).join("") : `<div class="empty">No one is waiting.<br>Add a party when the wait starts.</div>`}</div>
  </section>
  <aside class="grid" style="align-content:start">
    <div class="card"><h3>How it works</h3><p class="note" style="font-size:15px;margin:8px 0 0">Add a party, then send them the text. They pick a partner spot, order ahead with that bar's deal, and watch a live countdown. Tap <b>Table ready</b> and their phone tells them to walk back.</p></div>
    ${copyBox()}
    ${partnerDeals()}
  </aside></div>`;
}
function partnerDeals(){
  return `<div><div class="lhead">Partner deals · live</div><div class="list">${venues.length ? venues.map(v=>{const items=listed(v);return `<div class="cell" style="display:block">
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:8px"><div class="vi" style="background:${esc(v.color)};width:36px;height:36px;border-radius:10px;font-size:13px">${esc(v.short)}</div>
      <div class="who"><b>${esc(v.name)}</b><span>${esc(v.walk)} min walk</span></div>${v.accepting?`<span class="chip g">Open</span>`:`<span class="chip">Paused</span>`}</div>
    ${items.length? items.map(m=>`<div class="deal"><span>${esc(m.name)}${m.pct?` <span style="color:var(--acc)">${fmtPct(m.pct)} off</span>`:""}</span><span>${m.pct?`<s>${money(m.price)}</s> `:""}${money(salePrice(m))}</span></div>`).join("") : `<p class="note" style="margin:0">Nothing on the waitlist menu right now.</p>`}
  </div>`}).join("") : `<div class="empty">No partner bars yet.<br>They'll show up here when they create an account.</div>`}</div><p class="note" style="padding:8px 20px 0">Set by each bar. Updates the moment they change it.</p></div>`;
}
function hostRow(p){
  const [w,c] = where(p), r = remain(p);
  return `<div class="cell">
    <div class="av">${initials(p.name)}</div>
    <div class="who"><b>${esc(p.name)} · ${esc(p.size)}</b><span>${r>0? mins(r)+" min left" : mins(-r)+" min over"} of ${esc(p.quote)}${p.phone?" · "+esc(p.phone):""}</span></div>
    <span class="chip ${c}">${esc(w)}</span>${p.held?`<span class="chip y">Hold 5 min</span>`:""}${textChip(p)}
    <div class="acts">
      ${p.status!=="ready"?`<button class="btn s p" data-a="ready" data-id="${esc(p.id)}">Table ready</button>`:`<button class="btn s k" data-a="seat" data-id="${esc(p.id)}">Seated</button>`}
      ${smsHref(p)?`<a class="btn s b" href="${esc(smsHref(p))}">${p.status==="ready"?"Text: table ready":"Text guest"}</a>`:""}
      <button class="btn s" data-a="copy" data-id="${esc(p.id)}">Copy text</button>
      <a class="btn s" href="#p-${esc(p.id)}">Diner view</a>
      <button class="btn s lnk" data-a="remove" data-id="${esc(p.id)}">Remove</button>
    </div></div>`;
}
function textChip(p){
  if (!AUTO_TEXT || !p.phone) return "";
  if (p.textError) return `<span class="chip" title="${esc(p.textError)}" style="color:light-dark(#b42318,#ff8a80)">Text failed</span>`;
  if (p.readyTextedAt) return `<span class="chip g">Texted: table ready</span>`;
  if (p.textedAt) return `<span class="chip g">Texted link</span>`;
  return "";
}
function copyBox(){ return copied ? `<div class="card"><h3>Text to send</h3><p class="note">Copied if your browser allowed it. If not, copy it from here.</p><textarea readonly id="copyTxt">${esc(copied)}</textarea></div>` : ""; }

/* ---------- diner ---------- */
function dinerPicker(){
  const list = active();
  return `<div class="head"><h1>Diner view</h1><p>Each party gets their own link. Pick one to see their phone.</p></div>
  <div class="list">${list.length? list.map(p=>`<div class="cell"><div class="av">${initials(p.name)}</div><div class="who"><b>${esc(p.name)}</b><span>Party of ${esc(p.size)}</span></div><a class="btn s b" href="#p-${esc(p.id)}">Open phone</a></div>`).join("") : `<div class="empty">No parties yet. Add one on the <a href="#host">waitlist</a>.</div>`}</div>`;
}
function dinerView(){
  const p = diner, framed = !!(me && me.role==="host");   // hosts preview inside a phone; real diners get the page full screen
  const shell = inner => framed ? `<div class="phonewrap"><div class="iphone"><div class="screen">${statusBar()}${inner}</div></div></div>`
                                : `<div class="dinerpage">${inner}</div>`;
  if (!p) return shell(`<p class="empty">Loading…</p>`);
  if (p.missing) return shell(`<h2>Link not found</h2><p class="note">This spot may have been removed. Check with the host stand.</p>`);
  return shell(dinerScreen(p)) + `<p class="note" style="text-align:center;margin-top:20px">Updates live. Payment is simulated for now, no card is charged.</p>`;
}
function waitHead(p){
  const r = remain(p), pct = Math.min(100, Math.max(4, 100 - r/(p.quote*600)));
  return `<div><span class="note">${esc(RESTAURANT.name)} · party of ${esc(p.size)}</span>
    <div class="big">${mins(r)}<span style="font-size:24px;letter-spacing:-.02em;color:var(--mute)"> min</span></div>
    <div class="prog" style="margin:10px 0 8px"><i style="width:${pct}%"></i></div>
    <span class="note">${r>0?"Estimated wait. We'll text you the moment it's ready.":"Any minute now. Keep this page open."}</span></div>`;
}
function dinerScreen(p){
  const v = p.venue && V(p.venue);
  if (p.status === "seated") return `<div class="spacer"></div><h1>Enjoy your meal.</h1><p class="note" style="font-size:16px">Thanks for waiting with ${esc(RESTAURANT.name)}.</p><div class="spacer"></div>`;
  if (p.status === "left") return `<div class="spacer"></div><h2>You're off the list.</h2><p class="note">If that's a mistake, talk to the host at ${esc(RESTAURANT.name)}.</p><div class="spacer"></div>`;
  if (p.status === "ready") return `<div class="ready"><span style="font-size:14px;opacity:.85">${esc(RESTAURANT.name)}</span><h1 style="font-size:44px;margin:6px 0 8px">You're next.</h1>
      <p style="margin:0;opacity:.92">Your table is ready.${v?` It's a ${esc(v.walk)} minute walk back from ${esc(v.name)}.`:""}</p></div>
      ${p.venue&&p.paidAt?`<div class="venue"><span style="font-size:22px;color:var(--green)">✓</span><div class="who"><b>Tab at ${esc(vName(p.venue))} is closed</b><span>Nothing to settle. Just walk out.</span></div></div>`:""}
      <div class="spacer"></div>
      ${p.onWayAt?`<p style="text-align:center;font-weight:600">The host knows you're on the way.</p>`:`<button class="btn p" data-a="onway">I'm on my way</button>`}`;
  if (ui.stage === "menu" && ui.pick && V(ui.pick) && !p.paidAt) return menuScreen(p, V(ui.pick));
  if (p.venue) return `${waitHead(p)}
      <div class="venue on"><div class="vi" style="background:${esc(v?v.color:"#888")}">${esc(v?v.short:"?")}</div><div class="who"><b>${esc(vName(p.venue))}</b><span>${v?esc(v.walk)+" min walk · "+esc(dealText(v.id)):""}</span></div></div>
      ${p.paidAt?`<div style="background:var(--card2);border-radius:18px;padding:16px"><b>Order paid</b>${orderLines(p)}<p class="note" style="margin:10px 0 0">Show this at the bar. They're expecting you.</p></div>`:
       `<div style="background:var(--card2);border-radius:18px;padding:16px"><b>Heading over</b><p class="note" style="margin:4px 0 10px">Order ahead and skip the line at the bar.</p><button class="btn b" style="min-height:40px;font-size:15px" data-a="menu">Order ahead${v&&maxPct(v.id)?" · up to "+fmtPct(maxPct(v.id))+" off":""}</button></div>`}
      <div class="spacer"></div>${p.paidAt?"":`<button class="btn s" data-a="unpick">Change spot</button>`}`;
  if (ui.stage === "explore") {
    const open = venues.filter(x=>x.accepting && listed(x).length);
    return `${waitHead(p)}<h3 style="margin-top:6px">Nearby</h3>
      ${open.length? open.map(x=>`<button class="venue ${ui.pick===x.id?"on":""}" data-a="view" data-v="${esc(x.id)}"><div class="vi" style="background:${esc(x.color)}">${esc(x.short)}</div><div class="who"><b>${esc(x.name)}</b><span>${esc(x.walk)} min walk · ${esc(x.kind)}</span></div><span class="chip ${maxPct(x.id)?"e":""}" style="flex:none">${maxPct(x.id)?"Up to "+fmtPct(maxPct(x.id)):"No deal"}</span></button>`).join("") : `<p class="note">No partner spots are taking guests right now.</p>`}
      <div class="spacer"></div>
      ${ui.pick&&V(ui.pick)?`<button class="btn p" data-a="choose">Choose ${esc(V(ui.pick).name)}</button>`:`<p class="note" style="text-align:center">Tap a spot to see its menu.</p>`}
      <button class="btn s" data-a="stay">I'll wait here</button>`;
  }
  // first screen: straight to the nearby bars
  const open = venues.filter(x=>x.accepting && listed(x).length);
  return `<div><h1 style="font-size:30px">You're on the list, ${esc(String(p.name).replace(/[.!?\s]+$/,""))}.</h1><p class="note" style="font-size:15px;margin:6px 0 0">No need to wait by the door. Grab a drink nearby with a deal from the bar.</p></div>
    ${waitHead(p)}
    <h3 style="margin-top:6px">Nearby</h3>
    ${open.length? open.map(x=>`<button class="venue ${ui.pick===x.id?"on":""}" data-a="view" data-v="${esc(x.id)}"><div class="vi" style="background:${esc(x.color)}">${esc(x.short)}</div><div class="who"><b>${esc(x.name)}</b><span>${esc(x.walk)} min walk · ${esc(x.kind)}</span></div><span class="chip ${maxPct(x.id)?"e":""}" style="flex:none">${maxPct(x.id)?"Up to "+fmtPct(maxPct(x.id)):"No deal"}</span></button>`).join("") : `<p class="note">No partner spots are taking guests right now. Hang tight, we'll text you.</p>`}
    <div class="spacer"></div>
    ${ui.pick&&V(ui.pick)?`<button class="btn p" data-a="choose">Choose ${esc(V(ui.pick).name)}</button>`:open.length?`<p class="note" style="text-align:center">Tap a spot to see its menu.</p>`:""}`;
}
function orderLines(p){
  return `<div class="tot" style="margin-top:10px">${(p.lines||[]).map(l=>`<span>${esc(l.qty)} × ${esc(l.name)}</span><span>${money(l.price*l.qty)}</span>`).join("")}
    <span class="g">Waitlist savings</span><span class="g">−${money(p.discount)}</span><b>Total</b><b>${money(p.total)}</b></div>`;
}
function cartSums(v){ const items = listed(v); const sub = items.reduce((s,m)=>s+m.price*(ui.cart[m.id]||0),0);
  const t = round2(items.reduce((s,m)=>s+salePrice(m)*(ui.cart[m.id]||0),0)); return {sub, d:round2(sub-t), t}; }
function menuScreen(p, v){
  const {sub,d,t} = cartSums(v);
  return `<div><span class="note">${esc(v.walk)} min walk · table in about ${mins(remain(p))} min</span><h2 style="margin-top:4px">${esc(v.name)}</h2></div>
    <div>${listed(v).map(m=>`<div class="item"><div class="who"><b>${esc(m.name)}</b><span>${m.pct?`<s>${money(m.price)}</s> <b style="display:inline;color:var(--acc)">${money(salePrice(m))}</b> · ${fmtPct(m.pct)} off`:money(m.price)}</span></div>
      <div class="qty"><button data-a="minus" data-i="${esc(m.id)}" aria-label="Remove one ${esc(m.name)}">−</button><span>${ui.cart[m.id]||0}</span><button data-a="plus" data-i="${esc(m.id)}" aria-label="Add one ${esc(m.name)}">+</button></div></div>`).join("") || `<p class="note">This spot has nothing on its waitlist menu right now.</p>`}</div>
    <div class="tot" style="border-top:1px solid var(--sep);padding-top:12px"><span>Subtotal</span><span>${money(sub)}</span><span class="g">Waitlist savings</span><span class="g">−${money(d)}</span><b>Total</b><b>${money(t)}</b></div>
    <div class="spacer"></div>
    <button class="btn p" data-a="pay" ${t>0&&!busy?"":"disabled"}>Pay ${money(t)}</button>
    <div style="display:flex;justify-content:space-between"><button class="btn s" data-a="back">‹ Spots</button><button class="btn s" data-a="go">Skip, just head over</button></div>`;
}

/* ---------- bar ---------- */
function barView(){
  const v = V(me.venue_id);
  if (!v) return `<p class="empty">Loading your bar…</p>`;
  const mine = parties.filter(p=>p.venue===v.id);
  const cur = mine.filter(p=>p.status!=="seated" && p.status!=="left" && !(p.status==="ready" && p.onWayAt));
  const alertP = cur.find(p=>p.status==="ready");
  const startN = startOfNight(), tonight = mine.filter(p=>p.choseAt && p.choseAt > startN);
  const rev = tonight.reduce((s,p)=>s+p.total,0);
  const menu = menuOf(v.id);
  return `<div class="barhead"><div class="vi" style="background:${esc(v.color)};width:56px;height:56px;border-radius:14px;font-size:18px">${esc(v.short)}</div>
    <div style="flex:1"><h1>${esc(v.name)}</h1><span class="note" style="font-size:15px">Partnered with ${esc(RESTAURANT.name)} · signed in as ${esc(me.username)}</span></div>
    <button class="toggle ${v.accepting?"on":""}" data-a="accept"><i></i>${v.accepting?"Accepting guests":"Paused"}</button></div>
  <div class="grid two"><section><div class="lhead">Waitlist guests</div><div class="list">
    ${cur.length? cur.map(p=>barRow(p)).join("") : `<div class="empty">No waitlist guests right now.<br>They'll appear the moment someone picks ${esc(v.name)}.</div>`}
  </div>
  <div class="lhead" style="margin-top:28px">Waitlist menu</div>
  <div class="list">${menu.map(m=>`<div class="cell mrow">
      <button class="toggle ${m.on?"on":""}" data-a="ion" data-i="${esc(m.id)}" aria-label="Offer ${esc(m.name)} to waiting diners"><i></i></button>
      <label class="mname">Item<input id="mn-${esc(m.id)}" value="${esc(m.name)}" maxlength="40" data-f="name" data-i="${esc(m.id)}"></label>
      <label class="mprice">Price ($)<input id="mp-${esc(m.id)}" type="number" inputmode="decimal" min="0" max="9999" step="0.01" value="${m.price}" data-f="price" data-i="${esc(m.id)}"></label>
      <label class="mpct">Discount (%)<input id="md-${esc(m.id)}" type="number" inputmode="decimal" min="0" max="100" step="any" value="${m.pct}" data-f="pct" data-i="${esc(m.id)}"></label>
      <div class="msale" style="${m.on?"":"opacity:.45"}"><span class="note">Diners pay</span><b>${money(salePrice(m))}</b></div>
      <button class="btn s lnk" data-a="idel" data-i="${esc(m.id)}" aria-label="Delete ${esc(m.name)}">Delete</button>
    </div>`).join("") || `<div class="empty">No items yet. Add your first one below.</div>`}
    <form class="cell mrow" id="addItem">
      <span style="width:51px"></span>
      <label class="mname">New item<input id="ni-name" maxlength="40" placeholder="e.g. Frozen margarita" required></label>
      <label class="mprice">Price ($)<input id="ni-price" type="number" inputmode="decimal" min="0" max="9999" step="0.01" placeholder="12" required></label>
      <label class="mpct">Discount (%)<input id="ni-pct" type="number" inputmode="decimal" min="0" max="100" step="any" placeholder="15"></label>
      <span class="msale"></span>
      <button class="btn s b">Add</button>
    </form></div>
  <p class="note" style="padding:8px 20px 0">Edit any name, price or discount, then tap away or press Enter to save. Switch an item off to hide it from waiting diners. Diners and hosts see changes right away.</p>
  </section>
  <aside class="grid" style="align-content:start">
    ${alertP?`<div class="alert"><small>Action needed</small><h3>${esc(alertP.name)}'s table at ${esc(RESTAURANT.name)} is ready</h3>
      <p>${alertP.paidAt?"Their tab is already paid. ":""}They haven't confirmed they're walking back.</p>
      <button class="btn p" data-a="hold" data-id="${esc(alertP.id)}">Ask restaurant to hold 5 min</button>
      <button class="btn" data-a="leftbar" data-id="${esc(alertP.id)}">Guest already left</button></div>`:""}
    <div class="card"><span class="note">Tonight so far</span><div class="tot" style="margin-top:12px;font-size:16px">
      <span>Guests received</span><b>${tonight.reduce((s,p)=>s+(+p.size||0),0)}</b>
      <span>Pre-paid orders</span><b>${tonight.filter(p=>p.paidAt).length}</b>
      <span>Revenue</span><b>${money(rev)}</b></div></div>
  </aside></div>`;
}
function barRow(p){
  const items = (p.lines||[]).map(l=>l.qty+" "+l.name).join(", ");
  const chip = p.status==="ready" ? ["Table ready","e"] : p.arrivedAt ? ["Here · "+mins(remain(p))+" min left","g"] : ["On the way",""];
  return `<div class="cell"><div class="av">${initials(p.name)}</div>
    <div class="who"><b>${esc(p.name)} · party of ${esc(p.size)}</b><span>${items?esc(items)+" · paid "+money(p.total):"No order yet"}</span></div>
    <span class="chip ${chip[1]}">${esc(chip[0])}</span>
    ${!p.arrivedAt && p.status!=="ready"?`<button class="btn s b" data-a="arrive" data-id="${esc(p.id)}">Check in</button>`:""}</div>`;
}

/* ---------- tonight (restaurant) ---------- */
function startOfNight(){ const d=new Date(); if (d.getHours()<4) d.setDate(d.getDate()-1); d.setHours(4,0,0,0); return d.getTime(); }
function statsView(){
  const ps = range==="tonight" ? parties.filter(p=>p.created>startOfNight()) : parties;
  const covers = ps.reduce((n,p)=>n+(+p.size||0),0);
  const seated = ps.filter(p=>p.status==="seated" && p.seatedAt);
  const left = ps.filter(p=>p.status==="left");
  const waiting = ps.filter(p=>p.status!=="seated" && p.status!=="left");
  const avg = a => a.length ? Math.round(a.reduce((x,y)=>x+y,0)/a.length) : null;
  const avgWait = avg(seated.map(p=>(p.seatedAt-p.created)/60000)), avgQuote = avg(seated.map(p=>+p.quote||0));
  const onTime = seated.filter(p=>(p.seatedAt-p.created)/60000 <= (+p.quote||0)+5).length;
  const longest = waiting.length ? Math.max(...waiting.map(p=>mins(now()-p.created))) : 0;
  const away = ps.filter(p=>p.venue), awayPct = ps.length ? Math.round(away.length/ps.length*100) : 0;
  const pct = (a,b) => b ? Math.round(a/b*100)+"%" : "–";
  const hours = {}; ps.forEach(p=>{ const h=new Date(p.created).getHours(); hours[h]=(hours[h]||0)+1; });
  const hk = Object.keys(hours).map(Number).sort((a,b)=>a-b), hmax = Math.max(1,...Object.values(hours));
  const fmtH = h => (h%12||12)+(h<12?" AM":" PM");
  const when = range==="tonight" ? "tonight" : "in the last 30 days";
  const title = !ps.length ? `No parties ${when} yet.` : avgWait!=null ? `Average wait ${when}: ${avgWait} min.` : `${waiting.length} ${waiting.length===1?"party":"parties"} waiting right now.`;
  const goneTo = {}; away.forEach(p=>{ goneTo[p.venue]=(goneTo[p.venue]||0)+(+p.size||0); });
  return `<div class="head"><h1>${esc(title)}</h1>
    <p>${esc(RESTAURANT.name)} · ${ps.length} ${ps.length===1?"party":"parties"}, ${covers} guests</p>
    <div class="seg"><button class="${range==="tonight"?"on":""}" data-a="range" data-r="tonight">Tonight</button><button class="${range==="all"?"on":""}" data-a="range" data-r="all">Last 30 days</button></div></div>
  <div class="kpis">
    <div class="card kpi"><b>${seated.length}</b><span>Parties seated</span></div>
    <div class="card kpi"><b>${avgWait!=null?avgWait+" min":"–"}</b><span>Average real wait${avgQuote!=null?` · quoted ${avgQuote} min`:""}</span></div>
    <div class="card kpi"><b>${pct(onTime,seated.length)}</b><span>Seated within 5 min of their quote</span></div>
    <div class="card kpi"><b>${left.length}</b><span>Left or removed from the list</span></div>
  </div>
  <div class="grid two"><section class="card"><h3>Right now</h3>
    <div class="tot" style="margin:12px 0 0;font-size:16px">
      <span>Parties waiting</span><b>${waiting.length}</b>
      <span>Waiting at a partner spot, not at your door</span><b>${waiting.filter(p=>p.venue).length}</b>
      <span>Longest current wait</span><b>${waiting.length?longest+" min":"–"}</b>
      <span>Tables ready, guest walking back</span><b>${waiting.filter(p=>p.status==="ready").length}</b></div>
    <h3 style="margin-top:32px">Parties added by hour</h3>
    ${hk.length? hk.map(h=>`<div class="bar"><span>${fmtH(h)}</span><div><i style="width:${hours[h]/hmax*100}%"></i></div><em>${hours[h]}</em></div>`).join("") : `<p class="note">No parties yet.</p>`}
  </section>
  <aside><div class="card" style="margin-bottom:20px"><span class="note">Kept off your sidewalk</span>
      <div class="kpi" style="margin-top:6px"><b>${awayPct}%</b><span>of parties waited at a partner spot (${away.reduce((n,p)=>n+(+p.size||0),0)} guests)</span></div></div>
    <div class="lhead">Where waiting guests went</div><div class="list">
    ${venues.length ? venues.map(v=>{const g=goneTo[v.id]||0;return `<div class="cell" style="flex-wrap:nowrap"><div class="vi" style="background:${esc(v.color)}">${esc(v.short)}</div><div class="who" style="flex:1 1 0"><b>${esc(v.name)}</b><span>${esc(v.walk)} min walk</span></div><b style="font-variant-numeric:tabular-nums;white-space:nowrap;flex:none">${g} ${g===1?"guest":"guests"}</b></div>`}).join("") : `<div class="empty">No partner bars yet.</div>`}
  </div></aside></div>`;
}

/* ---------- render ---------- */
function render(){
  const ae = document.activeElement, focusId = ae && ae.id && app.contains(ae) ? ae.id : null, sel = focusId && ae.selectionStart!=null ? [ae.selectionStart, ae.selectionEnd] : null;
  const typed = [...app.querySelectorAll("input[id],textarea[id]")].filter(el=>el.type!=="radio" && el.value!==el.defaultValue).map(el=>[el.id, el.value]);
  const radio = (app.querySelector('input[name="aColor"]:checked')||{}).value;
  let html = "";
  if (!sb) html = setupView();
  else if (route.startsWith("p-")) html = dinerView();
  else if (route==="login-host") html = authView("host");
  else if (route==="login-bar") html = authView("bar");
  else if (route==="diner") html = dinerPicker();
  else if (route==="bar") html = barView();
  else if (route==="tonight") html = statsView();
  else if (route==="host") html = hostView();
  else html = startView();
  app.innerHTML = html;
  typed.forEach(([id,val])=>{ const el=document.getElementById(id); if (el) el.value=val; });
  if (radio) { const r = app.querySelector(`input[name="aColor"][value="${radio}"]`); if (r) r.checked = true; }
  if (focusId){ const el=document.getElementById(focusId); if (el){ el.focus(); try{ sel && el.setSelectionRange(sel[0], sel[1]); }catch(_){} } }
}

/* ---------- events ---------- */
app.addEventListener("submit", e=>{
  e.preventDefault();
  const f = e.target;
  if (f.id==="authForm") { if (!busy) submitAuth(f); return; }
  if (f.id==="addItem"){
    const name = document.getElementById("ni-name").value.trim().slice(0,40); if (!name) return;
    const pctRaw = document.getElementById("ni-pct").value, menu = menuOf(me.venue_id);
    const row = {venue_id:me.venue_id, name, price:cleanPrice(document.getElementById("ni-price").value), pct: pctRaw==="" ? 15 : cleanPct(pctRaw), on_list:true, sort: menu.length ? Math.max(...menu.map(m=>m.sort||0))+1 : 0};
    ["ni-name","ni-price","ni-pct"].forEach(i=>document.getElementById(i).value="");
    write(async()=>{ const r = await sb.from("menu_items").insert(row); if (!r.error) loadPublic(); return r; });
    return;
  }
  if (f.id==="addForm"){
    const name = document.getElementById("fName").value.trim().slice(0,40); if (!name) return;
    const size = Math.max(1, Math.min(20, parseInt(document.getElementById("fSize").value)||2));
    const row = {name, size, phone:document.getElementById("fPhone").value.trim().slice(0,20), quote:+document.getElementById("fQuote").value};
    document.getElementById("fName").value=""; document.getElementById("fPhone").value="";
    write(async()=>{ const r = await sb.from("parties").insert(row).select("id").single(); if (!r.error) { loadParties(); if (row.phone && r.data) notify(r.data.id, "added"); } return r; });
  }
});
document.getElementById("nav").addEventListener("click", e=>{
  if (e.target.closest("[data-a=back-start]")) { copied = ""; go("start"); }
});
const updParty = (id, patch) => write(async()=>{ const r = await sb.from("parties").update(patch).eq("id", id); if (!r.error) loadParties(); return r; });
const updItem = (id, patch) => write(async()=>{ const r = await sb.from("menu_items").update(patch).eq("id", id); if (!r.error) loadPublic(); return r; });
const barDo = (id, action) => write(async()=>{ const r = await sb.rpc("bar_action", {p_id:id, p_action:action}); if (!r.error) loadParties(); return r; });
const iso = () => new Date().toISOString();
app.addEventListener("click", async e=>{
  const b = e.target.closest("[data-a]"); if (!b) return;
  const a = b.dataset.a, id = b.dataset.id;
  const p = id ? parties.find(x=>x.id===id) : diner;
  switch(a){
    case "totop": window.scrollTo({top:0, behavior:"smooth"}); break;
    case "role-host": authMode = "login"; go(me && me.role==="host" ? "host" : "login-host"); break;
    case "role-bar": authMode = "login"; go(me && me.role==="bar" ? "bar" : "login-bar"); break;
    case "mode-login": authMode = "login"; authErr = ""; render(); break;
    case "mode-signup": authMode = "signup"; authErr = ""; render(); break;
    case "logout": logout(); break;
    // host
    case "ready": updParty(id, {status:"ready", ready_at:iso()}).then(()=>{ if (p && p.phone) notify(id, "ready"); }); break;
    case "seat": updParty(id, {status:"seated", seated_at:iso()}); break;
    case "remove": updParty(id, {status:"left"}); break;
    case "copy": if (!p) break; copied = p.status==="ready" ? readyText(p) : smsText(p); render(); try{ await navigator.clipboard.writeText(copied); toast("Text copied."); }catch(_){ const t=document.getElementById("copyTxt"); t&&t.select(); } break;
    // diner
    case "explore": ui.stage="explore"; render(); if (!p.exploredAt) dinerDo("explore"); break;
    case "stay": ui = {stage:"", pick:"", cart:{}}; render(); break;
    case "view": ui.pick=b.dataset.v; render(); if (!p.exploredAt) await dinerDo("explore"); if (!p.viewedAt) dinerDo("view"); break;
    case "choose": { const ok = await dinerDo("choose", {venue:ui.pick}); if (ok) { ui.stage="menu"; ui.cart={}; render(); } break; }
    case "plus": ui.cart[b.dataset.i]=Math.min(50,(ui.cart[b.dataset.i]||0)+1); render(); break;
    case "minus": ui.cart[b.dataset.i]=Math.max(0,(ui.cart[b.dataset.i]||0)-1); render(); break;
    case "back": ui.stage=""; render(); if (p.venue && !p.paidAt) dinerDo("unchoose"); break;
    case "go": ui.stage=""; render(); break;
    case "pay": { if (busy) break; busy = true; render(); const ok = await dinerDo("pay", {venue:ui.pick, cart:{...ui.cart}}); busy = false; if (ok) { ui.stage=""; ui.cart={}; } render(); break; }
    case "menu": ui.stage="menu"; ui.pick=p.venue; ui.cart={}; render(); break;
    case "unpick": ui={stage:"", pick:p.venue, cart:{}}; render(); dinerDo("unchoose"); break;
    case "onway": dinerDo("onway"); break;
    // bar
    case "arrive": barDo(id, "arrive"); break;
    case "hold": barDo(id, "hold"); break;
    case "leftbar": barDo(id, "left"); break;
    case "accept": { const v = V(me.venue_id); v.accepting = !v.accepting; render(); write(()=>sb.from("venues").update({accepting:v.accepting}).eq("id", v.id)); break; }
    case "ion": { const m = menuItems.find(x=>x.id===b.dataset.i); if (!m) break; m.on = !m.on; render(); updItem(m.id, {on_list:m.on}); break; }
    case "idel": { const iid = b.dataset.i; menuItems = menuItems.filter(x=>x.id!==iid); render(); write(async()=>{ const r = await sb.from("menu_items").delete().eq("id", iid); loadPublic(); return r; }); break; }
    case "range": range=b.dataset.r; render(); break;
  }
});
app.addEventListener("change", e=>{
  const t = e.target, f = t.dataset && t.dataset.f; if (!f) return;
  const m = menuItems.find(x=>x.id===t.dataset.i); if (!m) return;
  if (f==="name"){ const n = t.value.trim().slice(0,40); if (!n) { t.value = m.name; return; } if (n!==m.name) { m.name = n; t.defaultValue = n; updItem(m.id, {name:n}); } }
  if (f==="price"){ const n = cleanPrice(t.value); t.value = n; t.defaultValue = n; if (n!==m.price) { m.price = n; render(); updItem(m.id, {price:n}); } }
  if (f==="pct"){ const n = cleanPct(t.value); t.value = n; t.defaultValue = n; if (n!==m.pct) { m.pct = n; render(); updItem(m.id, {pct:n}); } }
});
setInterval(()=>{ if(!document.querySelector("#app input:focus, #app textarea:focus, #app select:focus")) render(); }, 20000);

/* ---------- boot ---------- */
(async()=>{
  if (!sb) { render(); return; }
  try {
    const rn = await sb.rpc("restaurant_name"); if (!rn.error && rn.data) RESTAURANT.name = rn.data;
    await loadMe();
    await loadPublic();
    await loadParties();
    subscribe();
    sb.auth.onAuthStateChange((event)=>{ if (event==="SIGNED_OUT") { me = null; parties = []; renderNav(); render(); } });
  } catch(e) { toast("Can't reach the database. Check config.js and your connection."); }
  readRoute();
})();
}
