
/* ── Owners' money: loans between the company and its shareholders or directors, money the owner takes out, dividends.
   Plan approved by Chet on 8 Dec 2026 (thread "Plan shareholder loans and dividends", screen plan artifact "Owners' money").
   The rule: ThuraGirl spots it in the bank, prepares the papers and the tax, the owner taps once, the bank line confirms.
   Decisions: loans from owners are interest-free by default; money the owner owes the company carries interest at a market
   rate; the company pays the stamp duty on every loan agreement; dividends once a year in the pilot (no interim).
   Tax points (Logic Bible DL-001..014, SYS-003, DIV-001/002) are research status until the CPA answers on backend issue #34.
   Test build: money in, repayments and transfers are sample events, not read from the statement. ── */
var OM_RATE = 2.4;           /* market rate on money the owner owes the company, % a year (sample; backend uses the benchmark rule DL-012) */
var OM_TASK_AT = 100000;     /* above this, money owed by the owner becomes a Home task instead of a Brief line */
var OM_SIGN_NUDGE = 10;      /* days before an unsigned dividend vote comes to the owner */
var OM_BUFFER_MONTHS = 1;    /* months of running costs kept in the bank before a dividend (the plan said 3; see the PR) */

/* Thai sentences with an English name in them: keep a space between the name and the Thai words */
function omSp(s){ return String(s).replace(/([A-Za-z])([\u0E01-\u0E5B])/g, "$1 $2").replace(/([\u0E01-\u0E5B])([A-Za-z])/g, "$1 $2"); }
function LT(en, th){ return L(en, omSp(th)); }
function omStamp(a){ return Math.min(10000, Math.ceil(a / 2000)); }
function omIsCo(n){ return /co\.,? ?ltd|company|limited|บริษัท|จำกัด/i.test(n || ""); }
function omNm(n){ return String(n || "").split(/\s+/)[0]; }
function omHolders(u){
  var H = ((u.records || {}).holders || []).filter(function(h){ return h[1] > 0; }), tot = H.reduce(function(a, h){ return a + h[1]; }, 0) || 1;
  return H.map(function(h){ return { n: h[0], sh: h[1], pct: h[1] / tot }; });
}
function omYou(u){
  var R = u.records || {}, ds = R.directors || [], nm = String(u.name || "").trim().toLowerCase();
  for (var i = 0; i < ds.length; i++) if (ds[i].toLowerCase() === nm) return ds[i];
  return ds[0] || ((omHolders(u)[0] || {}).n) || "";
}
function omPct(u, n){ var h = omHolders(u).filter(function(x){ return x.n === n; })[0]; return h ? Math.round(h.pct * 1000) / 10 : 0; }
function omRole(u, n){
  var R = u.records || {}, d = (R.directors || []).indexOf(n) >= 0, p = omPct(u, n);
  return d && p ? LT("director with " + p + "% of the shares", "กรรมการ ถือหุ้น " + p + "%") : d ? LT("director", "กรรมการ") : LT("shareholder with " + p + "% of the shares", "ผู้ถือหุ้น " + p + "%");
}
function omEnsure(u){
  if (!u.om) u.om = { loans: [], draws: [], ins: [], divs: [], ye: {}, reserve: 0 };
  var O = u.om, B = u.hasData && books(u);
  /* sample events for the demo and sample data only, so the flows can be tried; real ones come from the bank lines */
  if (!O.seeded && u.sample && B && omYou(u)){
    var you = omYou(u), other = ((u.records.directors || []).filter(function(d){ return d !== you; })[0]) || ((omHolders(u).filter(function(h){ return h.n !== you; })[0] || {}).n);
    O.ins.push({ id: "in1", from: you, amt: 200000, d: B.asOf, bank: (u.banks[0] || {}).bank || "K-Bank" });
    if (other) O.loans.push({ id: "l0", who: other, amt: 100000, d: addDays(B.asOf, -75), stamp: omStamp(100000), signed: addDays(B.asOf, -74), pays: [{ d: addDays(B.asOf, -20), amt: 30000 }] });
    O.draws.push({ who: you, kind: "personal", amt: 36200, d: addDays(B.asOf, -40) }, { who: you, kind: "cash", amt: 12000, d: addDays(B.asOf, -12) });
    O.seeded = 1; save();
  }
  return O;
}
/* what one person and the company owe each other today */
function omLoanBal(l){ return l.amt - (l.pays || []).reduce(function(a, p){ return a + p.amt; }, 0); }
function omInt(dr, to){ var end = dr.cleared || to || today(); return Math.max(0, dr.amt * OM_RATE / 100 * Math.max(0, diffDays(end, dr.d)) / 365); }
function omOwed(u, who){
  var O = omEnsure(u), open = O.draws.filter(function(x){ return x.who === who && !x.cleared; });
  var per = open.filter(function(x){ return x.kind === "personal"; }).reduce(function(a, x){ return a + x.amt; }, 0),
      cash = open.filter(function(x){ return x.kind === "cash"; }).reduce(function(a, x){ return a + x.amt; }, 0),
      int = Math.round(open.reduce(function(a, x){ return a + omInt(x); }, 0));
  return { per: per, cash: cash, int: int, tot: per + cash + int, open: open };
}
function omOwes(u, who){ return omEnsure(u).loans.filter(function(l){ return l.who === who; }).reduce(function(a, l){ return a + omLoanBal(l); }, 0); }
function omPeople(u){
  var O = omEnsure(u), seen = {}, out = [];
  O.loans.forEach(function(l){ if (!seen[l.who]){ seen[l.who] = 1; out.push(l.who); } });
  O.draws.forEach(function(x){ if (!seen[x.who]){ seen[x.who] = 1; out.push(x.who); } });
  return out.filter(function(n){ return omOwes(u, n) > 0 || omOwed(u, n).tot > 0 || O.loans.some(function(l){ return l.who === n; }); });
}
function omDoc(u, name){ u.docs = u.docs || []; u.docs.push({ kind: "Owners' money", name: name, at: Date.now() }); }

/* ── 1. money in from a director or shareholder: one question ── */
function omInSheet(x){
  var u = me(), you = omYou(u), isYou = x.from === you;
  var b = openGS(LT("Money in", "เงินเข้า"), isYou ? LT("You sent the company " + baht(x.amt), "คุณโอนเข้าบริษัท " + baht(x.amt)) : LT(baht(x.amt) + " came in from " + x.from, x.from + " โอนเข้ามา " + baht(x.amt)),
    isYou ? LT("From your personal bank account into the company's " + x.bank + " account, " + nice(x.d) + ". What is this money?", "จากบัญชีส่วนตัวของคุณเข้าบัญชี " + x.bank + " ของบริษัท " + dmy(x.d) + " เงินก้อนนี้คืออะไรคะ")
      : LT(x.bank + ", " + nice(x.d) + ". " + omNm(x.from) + " is a " + omRole(u, x.from) + ". What is this money?", x.bank + " " + dmy(x.d) + " " + omNm(x.from) + "เป็น" + omRole(u, x.from) + " เงินก้อนนี้คืออะไรคะ"));
  NIx(b); NIx($("#gs-t")); NIx($("#gs-sub")); NIx($("#gs-k"));
  var opts = el("div", "om-opts");
  function opt(cls, t, small, fn){ var o = btn("pill " + cls + " om-opt", t, fn); if (small) o.appendChild(el("small", "", small)); opts.appendChild(o); }
  opt("acc", LT("A loan to the company", "ให้บริษัทยืม"), "", function(){
    var O = omEnsure(u), st = omStamp(x.amt), l = { id: "l" + Date.now(), who: x.from, amt: x.amt, d: x.d, stamp: st, signed: null, pays: [] };
    O.loans.push(l); O.ins = O.ins.filter(function(i){ return i.id !== x.id; }); x.done = "loan";
    omDoc(u, LT("Loan agreement, " + x.from + ", " + baht(x.amt), "สัญญากู้ยืมเงิน " + x.from + " " + baht(x.amt)));
    omDoc(u, LT("Stamp duty receipt, " + baht(st), "ใบเสร็จอากรแสตมป์ " + baht(st)));
    save(); closeGS(); refresh();
    toast(LT("Done. Loan agreement drafted and " + baht(st) + " stamp duty paid by the company. " + (isYou ? "It's waiting for your signature in Owners' money." : omNm(x.from) + " signs from LINE."),
      "เรียบร้อยค่ะ ร่างสัญญากู้ยืมแล้ว บริษัทจ่ายอากรแสตมป์ " + baht(st) + "\n" + (isYou ? "รอคุณเซ็นในเงินของเจ้าของนะคะ" : omNm(x.from) + "เซ็นผ่าน LINE ได้เลย")));
  });
  opt("soft", LT("Paying for new shares", "จ่ายค่าหุ้นเพิ่มทุน"), LT("needs a vote", "ต้องลงมติ"), function(){
    var O = omEnsure(u); O.ins = O.ins.filter(function(i){ return i.id !== x.id; }); save(); closeGS(); refresh();
    toast(LT("Noted as money for new shares. New shares need a shareholders' vote and a DBD filing, so your auditor takes it from here.", "บันทึกเป็นเงินค่าหุ้นเพิ่มทุนแล้วค่ะ\nการเพิ่มทุนต้องลงมติผู้ถือหุ้นและจดทะเบียนกับกรมพัฒน์ฯ ผู้สอบบัญชีจะดูแลต่อให้"));
  });
  opt("soft", LT("A customer paid through " + (isYou ? "me" : omNm(x.from)), "ลูกค้าจ่ายผ่าน" + (isYou ? "ฉัน" : omNm(x.from))), "", function(){
    var O = omEnsure(u); O.ins = O.ins.filter(function(i){ return i.id !== x.id; }); save(); closeGS(); refresh();
    toast(LT("Noted as a customer payment. I'll match it to the sale.", "บันทึกเป็นเงินจากลูกค้าแล้วค่ะ จะจับคู่กับยอดขายให้"));
  });
  b.appendChild(opts);
  b.appendChild(el("p", "tnote", LT("A loan from an owner is interest-free unless you tell me otherwise, so no tax is withheld. The company pays the stamp duty on the agreement.", "เงินกู้จากเจ้าของไม่คิดดอกเบี้ย เว้นแต่จะแจ้งเป็นอย่างอื่น จึงไม่มีภาษีหัก ณ ที่จ่าย บริษัทเป็นผู้จ่ายอากรแสตมป์ของสัญญา")));
}

/* ── 2. one person: what they and the company owe each other, from the bank lines ── */
function omPersonSheet(who){
  var u = me(), O = omEnsure(u), you = omYou(u), owes = omOwes(u, who), ow = omOwed(u, who);
  var b = openGS(LT("Owners' money", "เงินของเจ้าของ"), who, omRole(u, who)); NIx(b); NIx($("#gs-sub")); NIx($("#gs-k"));
  O.loans.filter(function(l){ return l.who === who; }).forEach(function(l){
    var bal = omLoanBal(l), c = el("div", "om-box");
    c.appendChild(el("span", "om-lab", LT("The company owes " + (who === you ? "you" : omNm(who)), "บริษัทค้างคืน" + (who === you ? "คุณ" : omNm(who)))));
    c.appendChild(el("b", "num om-big", baht(bal)));
    var m = el("div", "om-meter"), i = el("i"); i.style.width = Math.round((l.amt - bal) / l.amt * 100) + "%"; m.appendChild(i); c.appendChild(m);
    c.appendChild(el("span", "om-lab", bal === l.amt ? LT("Nothing paid back yet. Repay any time, no interest.", "ยังไม่ได้คืน คืนเมื่อไหร่ก็ได้ ไม่มีดอกเบี้ย") : LT(baht(l.amt - bal) + " of " + baht(l.amt) + " paid back", "คืนแล้ว " + baht(l.amt - bal) + " จาก " + baht(l.amt))));
    var rows = el("div", "om-rows");
    (l.pays || []).slice().reverse().forEach(function(p){ omRow(rows, LT("Repaid · " + nice(p.d), "คืนเงิน · " + dmy(p.d)), "−" + baht(p.amt)); });
    omRow(rows, LT("Loan in · " + nice(l.d), "รับเงินกู้ · " + dmy(l.d)), baht(l.amt));
    omRow(rows, LT("Stamp duty, paid by the company", "อากรแสตมป์ บริษัทจ่าย"), baht(l.stamp), "mute");
    omRow(rows, l.signed ? LT("Agreement signed " + nice(l.signed), "เซ็นสัญญาแล้ว " + dmy(l.signed)) : LT("Agreement waiting for a signature", "สัญญารอเซ็น"), l.signed ? "PDF" : "", "mute");
    c.appendChild(rows);
    if (!l.signed && who === you) c.appendChild(btn("pill acc om-wide", LT("Sign the agreement", "เซ็นสัญญา"), function(){ l.signed = today(); save(); omPersonSheet(who); refresh(); toast(LT("Signed. Filed in Documents.", "เซ็นแล้วค่ะ เก็บไว้ในเอกสารแล้ว")); }));
    else if (!l.signed) c.appendChild(el("p", "om-chip", LT("Sent to " + omNm(who) + " on LINE to sign", "ส่งให้" + omNm(who) + "เซ็นทาง LINE แล้ว")));
    b.appendChild(c);
  });
  if (ow.tot > 0) b.appendChild(omOwedBox(u, who, ow));
  if (!owes && !ow.tot) b.appendChild(el("p", "st-p", LT("Nothing owed either way.", "ไม่มียอดค้างกันค่ะ")));
  b.appendChild(el("p", "tnote", LT("A transfer out to " + omNm(who) + " is matched to what the company owes " + (who === you ? "you" : "them") + " first. I only ask if it is more than that.", "เงินที่โอนออกไปให้" + omNm(who) + "จะหักจากยอดที่บริษัทค้างอยู่ก่อน ถามเฉพาะเมื่อโอนเกินยอดนั้น")));
  b.appendChild(foot(btn("pill soft", LT("Close", "ปิด"), closeGS)));
}
function omRow(root, a, v, cls){ var r = el("div", "om-r" + (cls ? " " + cls : "")); r.appendChild(el("span", "", a)); r.appendChild(el("span", "num", v)); root.appendChild(r); }
function omOwedBox(u, who, ow){
  var you = omYou(u), c = el("div", "om-box");
  c.appendChild(el("span", "om-lab", who === you ? LT("You owe the company", "คุณค้างคืนบริษัท") : LT(omNm(who) + " owes the company", omNm(who) + "ค้างคืนบริษัท")));
  c.appendChild(el("b", "num om-big", baht(ow.tot)));
  var rows = el("div", "om-rows");
  if (ow.per) omRow(rows, LT("Personal costs paid by the company", "ค่าใช้จ่ายส่วนตัวที่บริษัทจ่ายแทน"), baht(ow.per), "mute");
  if (ow.cash) omRow(rows, LT("Cash taken out", "เบิกเงินสดไปใช้"), baht(ow.cash), "mute");
  omRow(rows, LT("Interest so far, " + OM_RATE + "% a year", "ดอกเบี้ยถึงวันนี้ ปีละ " + OM_RATE + "%"), baht(ow.int), "mute");
  c.appendChild(rows);
  return c;
}

/* ── 3. money the owner owes the company: a Brief line, a sheet with two ways to clear it ── */
function omOwedSheet(){
  var u = me(), O = omEnsure(u), you = omYou(u), ow = omOwed(u, you); if (!ow.tot) return;
  var b = openGS(LT("Owners' money", "เงินของเจ้าของ"), LT("You owe the company " + baht(ow.tot), "คุณค้างคืนบริษัท " + baht(ow.tot)), ""); NIx(b); NIx($("#gs-t")); NIx($("#gs-k"));
  b.appendChild(omOwedBox(u, you, ow));
  b.appendChild(el("p", "st-p", LT("The Revenue Department expects interest when a company lends to its director, so I charge it for you at a market rate. It stops the day the money is back.", "กรมสรรพากรกำหนดให้คิดดอกเบี้ยเมื่อบริษัทให้กรรมการยืม จึงคิดให้ตามอัตราตลาด ดอกเบี้ยหยุดในวันที่เงินกลับเข้าบริษัทค่ะ")));
  if (O.setoff) b.appendChild(el("p", "om-chip", LT("Clearing it from your next dividend", "จะหักจากเงินปันผลครั้งหน้า")));
  var acts = el("div", "om-opts");
  if (!O.setoff) acts.appendChild(btn("pill acc om-opt", LT("Clear it from my next dividend", "หักจากเงินปันผลครั้งหน้า"), function(){ O.setoff = 1; save(); closeGS(); refresh(); toast(LT("Done. It comes off your share of the next dividend.", "เรียบร้อยค่ะ จะหักจากส่วนแบ่งเงินปันผลครั้งหน้าของคุณ")); }));
  acts.appendChild(btn("pill " + (O.setoff ? "acc" : "soft") + " om-opt", LT("Pay it back by transfer", "โอนคืนบริษัท"), function(){ omPayBack(); }));
  b.appendChild(acts);
}
function omPayBack(){
  var u = me(), you = omYou(u), ow = omOwed(u, you), bk = (u.banks || [])[0] || { bank: "K-Bank", acct: "0000" };
  var b = openGS(LT("Owners' money", "เงินของเจ้าของ"), LT("Pay back " + baht(ow.tot), "โอนคืน " + baht(ow.tot)), ""); NIx(b); NIx($("#gs-t")); NIx($("#gs-k"));
  var c = el("div", "om-box"); c.appendChild(el("span", "om-lab", LT("Transfer to the company's account", "โอนเข้าบัญชีบริษัท")));
  c.appendChild(el("b", "om-acct", bk.bank + " ···· " + String(bk.acct).slice(-4))); c.appendChild(el("b", "num om-big", baht(ow.tot))); b.appendChild(c);
  b.appendChild(el("p", "st-p", LT("Use your own bank app. I'll see it arrive in the company's bank, stop the interest and close this. Nothing to upload.", "โอนจากแอปธนาคารของคุณได้เลย เมื่อเงินเข้าบัญชีบริษัท ธุระเกิร์ลจะหยุดดอกเบี้ยและปิดยอดให้ ไม่ต้องอัปโหลดอะไรค่ะ")));
  var sim = btn("linkb om-test", LT("Test build: show the transfer arriving", "เวอร์ชันทดสอบ: จำลองเงินเข้า"), function(){
    var t = today(); ow.open.forEach(function(x){ x.cleared = t; }); omEnsure(u).setoff = 0; save(); closeGS(); refresh();
    toast(LT(baht(ow.tot) + " received. You're square.", "ได้รับ " + baht(ow.tot) + " แล้ว ไม่มียอดค้างค่ะ"));
  });
  b.appendChild(sim); b.appendChild(foot(btn("pill soft", LT("Close", "ปิด"), closeGS)));
}

/* ── 4. dividends: the safe amount, the split, one approve tap ── */
function omSafe(u, B){
  var F = B.fin.ytd, pre = F.rev - F.exp, cit = Math.max(0, (F.tax && F.tax[2]) || 0), pat = pre - cit;
  var cap = ((u.records || {}).capital) || 0, O = omEnsure(u), roomR = Math.max(0, cap * 0.1 - (O.reserve || 0));
  var reserve = pat > 0 ? Math.min(Math.round(pat * 0.05), roomR) : 0;
  /* cash kept back: OM_BUFFER_MONTHS of running costs (this year's accrual costs per month; loan repayments and tax are not running costs)
     plus the bills still to pay */
  var mos = Math.max(1, diffDays(B.asOf, F.from) / 30.44), due = (u.bills || []).filter(function(v){ return !v.paid; }).reduce(function(a, v){ return a + (+v.amount || 0); }, 0);
  var buffer = Math.round(F.exp / mos * OM_BUFFER_MONTHS + due), byProfit = pat - reserve, byCash = B.cash - buffer;
  var max = Math.floor(Math.min(byProfit, byCash) / 10000) * 10000;
  return { year: day(B.asOf).getFullYear(), pre: pre, cit: cit, pat: pat, reserve: reserve, buffer: buffer, cash: B.cash, max: max, why: byProfit <= byCash ? "profit" : "cash" };
}
function omSplit(u, amt, setoff){
  var you = omYou(u), ow = omOwed(u, you);
  return omHolders(u).map(function(h){
    var g = Math.round(amt * h.pct), co = omIsCo(h.n), w = co ? 0 : Math.round(g * 0.1), so = setoff && h.n === you ? Math.min(ow.tot, g - w) : 0;
    return { n: h.n, pct: Math.round(h.pct * 1000) / 10, gross: g, wht: w, co: co, setoff: so, net: g - w - so, signed: h.n === you ? today() : null };
  });
}
function omDivOpen(u){ return (omEnsure(u).divs || []).filter(function(d){ return d.step < 4; })[0]; }
function omDivSheet(){
  var u = me(), B = books(u); if (!B) return;
  var cur = omDivOpen(u); if (cur) return omDivStatus(cur);
  var S = omSafe(u, B), O = omEnsure(u), you = omYou(u);
  var b = openGS(LT("Dividend", "เงินปันผล"), LT("Pay a dividend", "จ่ายเงินปันผล"), LT("From " + S.year + " profit, paid once the " + S.year + " accounts are signed", "จากกำไรปี " + (S.year + 543) + " จ่ายหลังงบปี " + (S.year + 543) + " ได้รับการรับรอง")); NIx(b); NIx($("#gs-t")); NIx($("#gs-sub")); NIx($("#gs-k"));
  if (!omHolders(u).length){ b.appendChild(el("p", "st-p", LT("I need your shareholders first. Check them in Company settings.", "ต้องมีรายชื่อผู้ถือหุ้นก่อนนะคะ ตรวจได้ที่ตั้งค่าบริษัท"))); b.appendChild(foot(btn("pill acc", LT("Open company settings", "เปิดตั้งค่าบริษัท"), function(){ closeGS(); setTab = "company"; go("settings"); }))); return; }
  if (S.max <= 0){
    b.appendChild(el("p", "om-chip warn", LT("Not this year", "ปีนี้ยังจ่ายไม่ได้")));
    b.appendChild(el("p", "st-p", S.pat <= 0 ? LT("The books show a " + baht(-S.pat) + " loss so far this year. A dividend can only come from profit.", "ปีนี้บัญชียังขาดทุน " + baht(-S.pat) + " เงินปันผลจ่ายได้จากกำไรเท่านั้นค่ะ")
      : LT("The profit is there, but paying it would leave less than a month of running costs and the bills due in the bank.", "มีกำไร แต่ถ้าจ่ายตอนนี้ เงินในบัญชีจะเหลือไม่พอค่าใช้จ่าย 1 เดือนและบิลที่ต้องจ่ายค่ะ")));
    b.appendChild(foot(btn("pill soft", LT("Close", "ปิด"), closeGS))); return;
  }
  var c = el("div", "om-box");
  c.appendChild(el("span", "om-lab", LT("Safe to pay, from " + S.year + " profit", "จ่ายได้อย่างปลอดภัย จากกำไรปี " + (S.year + 543))));
  c.appendChild(el("b", "num om-big", baht(S.max)));
  c.appendChild(el("span", "om-lab", S.why === "cash" ? LT("Keeps " + baht(S.buffer) + " in the bank for a month of running costs and the bills due, and " + baht(S.reserve) + " for the legal reserve.", "เก็บเงินไว้ในบัญชี " + baht(S.buffer) + " สำหรับค่าใช้จ่าย 1 เดือนและบิลที่ต้องจ่าย และกันทุนสำรองตามกฎหมาย " + baht(S.reserve) + " แล้ว")
    : LT("Profit after estimated tax, less " + baht(S.reserve) + " for the legal reserve.", "กำไรหลังหักภาษีโดยประมาณ หักทุนสำรองตามกฎหมาย " + baht(S.reserve) + " แล้ว")));
  b.appendChild(c);
  var amts = [S.max, Math.floor(S.max * 0.75 / 10000) * 10000, Math.floor(S.max * 0.5 / 10000) * 10000].filter(function(v, i, a){ return v > 0 && a.indexOf(v) === i; });
  var st = { amt: amts[amts.length > 1 ? 1 : 0], setoff: !!O.setoff || omOwed(u, you).tot > 0 };
  var ch = el("div", "om-amts"); ch.setAttribute("role", "group"); ch.setAttribute("aria-label", LT("Amount", "จำนวนเงิน"));
  amts.forEach(function(v){ var x = el("button", "num", baht(v)); x.type = "button"; x.addEventListener("click", function(){ st.amt = v; paint(); }); ch.appendChild(x); });
  b.appendChild(ch);
  var list = el("div", "om-box"); b.appendChild(list);
  var ow = omOwed(u, you), sw = null;
  if (ow.tot > 0){
    sw = el("label", "om-sw"); var cb = el("input"); cb.type = "checkbox"; cb.checked = st.setoff; sw.appendChild(cb);
    sw.appendChild(el("span", "", LT("Clear the " + baht(ow.tot) + " you owe from your share", "หักยอดค้าง " + baht(ow.tot) + " จากส่วนแบ่งของคุณ")));
    cb.addEventListener("change", function(){ st.setoff = cb.checked; paint(); }); b.appendChild(sw);
  }
  var go2 = btn("pill acc", LT("Approve and send for signatures", "อนุมัติและส่งให้ผู้ถือหุ้นเซ็น"), function(){
    var sp = omSplit(u, st.amt, st.setoff), d = { id: "d" + Date.now(), year: S.year, amt: st.amt, reserve: S.reserve, at: Date.now(), step: 0, vote: null, split: sp, setoff: st.setoff };
    O.divs.push(d); if (st.setoff) O.setoff = 1; save(); closeGS(); refresh();
    toast(LT("Approved. I'll set up the vote as soon as the " + S.year + " accounts are signed.", "อนุมัติแล้วค่ะ จะนัดลงมติทันทีที่งบปี " + (S.year + 543) + " ได้รับการรับรอง"));
  });
  function paint(){
    $$("button", ch).forEach(function(x, i){ x.setAttribute("aria-pressed", String(amts[i] === st.amt)); });
    list.textContent = ""; var sp = omSplit(u, st.amt, st.setoff), w = 0;
    var tr = el("div", "om-r tot"); tr.appendChild(el("span", "", LT("You chose", "ยอดที่เลือก"))); tr.appendChild(el("span", "num", baht(st.amt))); list.appendChild(tr);
    sp.forEach(function(p){
      w += p.wht; var r = el("div", "om-pp"); r.appendChild(el("span", "ob-av", initials(p.n)));
      var t = el("div", "om-ppt"); t.appendChild(el("b", "", omNm(p.n) + " " + p.pct + "%"));
      t.appendChild(el("span", "", p.co ? LT("company shareholder, tax handled by your auditor", "ผู้ถือหุ้นนิติบุคคล ผู้สอบบัญชีดูแลเรื่องภาษี") : p.setoff ? LT("after 10% tax and your " + baht(p.setoff), "หักภาษี 10% และยอดค้าง " + baht(p.setoff)) : LT("after 10% tax", "หักภาษี 10%")));
      r.appendChild(t); r.appendChild(el("b", "num", baht(p.net))); list.appendChild(r);
    });
    var n = el("p", "om-lab", LT("Tax withheld " + baht(w) + ", filed for you on PND 2. Legal reserve " + baht(S.reserve) + " set aside.", "ภาษีหัก ณ ที่จ่าย " + baht(w) + " ยื่น ภ.ง.ด.2 ให้ กันทุนสำรองตามกฎหมาย " + baht(S.reserve))); list.appendChild(n);
  }
  paint();
  b.appendChild(foot(btn("pill soft", LT("Not now", "ไว้ก่อน"), closeGS), go2));
  b.appendChild(el("p", "tnote", LT("Paid once a year after the accounts are signed. The other shareholders vote with one tap each, from LINE or email.", "จ่ายปีละครั้งหลังงบการเงินได้รับการรับรอง ผู้ถือหุ้นคนอื่นลงมติคนละหนึ่งแตะผ่าน LINE หรืออีเมล")));
}
/* ── 5. after the approve tap: vote, payment within one month, filing ── */
function omPayBy(d){ if (!d.vote) return ""; var x = day(d.vote); x.setMonth(x.getMonth() + 1); return iso(x); }
function omDivStatus(d){
  var u = me(), you = omYou(u), others = d.split.filter(function(p){ return p.n !== you; }), unsigned = others.filter(function(p){ return !p.signed; });
  var b = openGS(LT("Dividend", "เงินปันผล"), LT("Dividend for " + d.year + ", " + baht(d.amt), "เงินปันผลปี " + (d.year + 543) + " " + baht(d.amt)), ""); NIx(b); NIx($("#gs-t")); NIx($("#gs-k"));
  if (d.vote && d.step < 4) b.appendChild(el("p", "om-chip", LT("Pay by " + nice(omPayBy(d)) + " · 1 month from the vote", "จ่ายภายใน " + dmy(omPayBy(d)) + " · 1 เดือนนับจากวันลงมติ")));
  var tl = el("ol", "om-tl");
  function step(done, txt, n){ var li = el("li", done ? "y" : "n"); li.appendChild(el("i", "", done ? "✓" : String(n))); li.appendChild(el("span", "", txt)); tl.appendChild(li); }
  step(d.step >= 1, d.step >= 1 ? LT("The " + d.year + " accounts are signed", "งบปี " + (d.year + 543) + " ได้รับการรับรองแล้ว") : LT("Waiting for the " + d.year + " accounts to be signed, by April", "รองบปี " + (d.year + 543) + " ได้รับการรับรอง ภายในเมษายน"), 1);
  step(d.step >= 1, LT("Resolution, e-meeting notice and minutes drafted", "ร่างมติ หนังสือนัดประชุมออนไลน์ และรายงานการประชุมแล้ว"), 2);
  var sg = d.split.filter(function(p){ return p.signed; }), pc = sg.reduce(function(a, p){ return a + p.pct; }, 0);
  step(d.step >= 2, d.step >= 2 ? LT("Voted yes: " + sg.map(function(p){ return omNm(p.n); }).join(", ") + ", " + Math.round(pc) + "% of the shares", "ลงมติเห็นชอบ: " + sg.map(function(p){ return omNm(p.n); }).join(" ") + " " + Math.round(pc) + "% ของหุ้น")
    : d.step === 1 ? LT("Waiting for " + unsigned.map(function(p){ return omNm(p.n); }).join(", ") + " to sign on LINE", "รอ" + unsigned.map(function(p){ return omNm(p.n); }).join(" ") + "เซ็นทาง LINE") : LT("Shareholders vote, one tap each", "ผู้ถือหุ้นลงมติ คนละหนึ่งแตะ"), 3);
  var pay = d.split.filter(function(p){ return p.net > 0; });
  step(d.step >= 3, LT(pay.length + " transfers ready in your bank app", "รายการโอน " + pay.length + " รายการรอในแอปธนาคาร"), 4);
  step(d.step >= 4, LT("When the bank shows them: PND 2 filed, tax certificates sent, legal reserve set aside", "เมื่อธนาคารแสดงรายการ: ยื่น ภ.ง.ด.2 ส่งหนังสือรับรองหักภาษี และกันทุนสำรองตามกฎหมาย"), 5);
  b.appendChild(tl);
  if (d.step === 3){
    var c = el("div", "om-box"); c.appendChild(el("span", "om-lab", LT("Transfer from the company's account", "โอนจากบัญชีบริษัท")));
    pay.forEach(function(p){ omRow(c, p.n, baht(p.net)); }); b.appendChild(c);
    b.appendChild(el("p", "st-p", LT("They're set up in your bank app. Once the bank shows them, I file the tax and send each shareholder a tax certificate. Nothing to upload.", "รายการโอนตั้งไว้ในแอปธนาคารแล้ว เมื่อธนาคารแสดงรายการ ธุระเกิร์ลจะยื่นภาษีและส่งหนังสือรับรองให้ผู้ถือหุ้นทุกคน ไม่ต้องอัปโหลดอะไรค่ะ")));
  }
  if (d.step === 1 && unsigned.length){
    var a = el("div", "om-opts");
    a.appendChild(btn("pill soft om-opt", LT("Send a reminder", "ส่งเตือนอีกครั้ง"), function(){ d.nudged = today(); save(); toast(LT("Reminder sent on LINE", "ส่งเตือนทาง LINE แล้วค่ะ")); }));
    a.appendChild(btn("pill soft om-opt", LT("See what " + omNm(unsigned[0].n) + " gets", "ดูหน้าที่" + omNm(unsigned[0].n) + "ได้รับ"), function(){ omSignPreview(d, unsigned[0]); }));
    b.appendChild(a);
  }
  if (d.step >= 4) b.appendChild(el("p", "st-p", LT("Paid and filed. Tax withheld " + baht(d.split.reduce(function(s, p){ return s + p.wht; }, 0)) + ". Everything is in Documents.", "จ่ายและยื่นภาษีเรียบร้อยค่ะ ภาษีหัก ณ ที่จ่าย " + baht(d.split.reduce(function(s, p){ return s + p.wht; }, 0)) + " เอกสารทั้งหมดอยู่ในเอกสาร")));
  if (d.step < 4) b.appendChild(btn("linkb om-test", LT("Test build: show the next step", "เวอร์ชันทดสอบ: ดูขั้นต่อไป"), function(){ omDivNext(u, d); omDivStatus(d); refresh(); }));
  b.appendChild(foot(btn("pill soft", LT("Close", "ปิด"), closeGS)));
}
function omDivNext(u, d){
  var O = omEnsure(u), Y = d.year + 543;
  if (d.step === 0){ d.step = 1; d.vote = today(); omDoc(u, LT("Dividend resolution and e-meeting notice, " + d.year, "มติจ่ายเงินปันผลและหนังสือนัดประชุมออนไลน์ ปี " + Y)); }
  else if (d.step === 1){ d.split.forEach(function(p){ if (!p.signed) p.signed = today(); }); d.step = 2; omDoc(u, LT("Minutes of the shareholders' meeting, " + d.year, "รายงานการประชุมผู้ถือหุ้น ปี " + Y)); }
  else if (d.step === 2){ d.step = 3; }
  else if (d.step === 3){
    d.step = 4; d.paid = today(); O.reserve = (O.reserve || 0) + d.reserve;
    var you = omYou(u); if (d.setoff){ omOwed(u, you).open.forEach(function(x){ x.cleared = today(); }); O.setoff = 0; }
    d.split.forEach(function(p){ if (!p.co) omDoc(u, LT("Tax certificate (50 Tawi), dividend, " + p.n, "หนังสือรับรองการหักภาษี ณ ที่จ่าย เงินปันผล " + p.n)); });
    omDoc(u, LT("PND 2, dividend tax withheld", "ภ.ง.ด.2 ภาษีหัก ณ ที่จ่ายเงินปันผล"));
  }
  save();
}
/* what a shareholder who doesn't use ThuraGirl sees from the LINE or email link */
function omSignPreview(d, p){
  var u = me();
  var b = openGS(LT("Their signing page", "หน้าที่ผู้ถือหุ้นได้รับ"), LT("Dividend vote, " + coName(u), "ลงมติจ่ายเงินปันผล " + coName(u)), LT("Sent to " + p.n + " on LINE", "ส่งให้ " + p.n + " ทาง LINE")); NIx(b); NIx($("#gs-t")); NIx($("#gs-sub")); NIx($("#gs-k"));
  var c = el("div", "om-box");
  c.appendChild(el("span", "om-lab", LT("Proposed dividend for " + d.year, "เงินปันผลที่เสนอ ปี " + (d.year + 543))));
  c.appendChild(el("b", "num om-big", baht(d.amt)));
  omRow(c, LT("Your " + p.pct + "%", "ส่วนของคุณ " + p.pct + "%"), baht(p.gross));
  omRow(c, LT("Tax withheld, 10%", "ภาษีหัก ณ ที่จ่าย 10%"), "−" + baht(p.wht), "mute");
  omRow(c, LT("Paid to your account by " + nice(omPayBy(d)), "โอนเข้าบัญชีคุณภายใน " + dmy(omPayBy(d))), baht(p.net));
  b.appendChild(c);
  b.appendChild(el("p", "st-p", LT("Read the resolution, confirm it's you with your ID, then one tap to vote. You get a tax certificate when it's paid.", "อ่านมติ ยืนยันตัวตนด้วยบัตรประชาชน แล้วแตะครั้งเดียวเพื่อลงมติ เมื่อจ่ายแล้วจะได้รับหนังสือรับรองการหักภาษีค่ะ")));
  var ok = btn("pill acc", LT("Vote yes", "เห็นชอบ"), null); ok.disabled = true;
  b.appendChild(foot(btn("pill soft", LT("Back", "กลับ"), function(){ omDivStatus(d); }), ok));
  b.appendChild(el("p", "tnote", LT("Preview only. " + omNm(p.n) + " signs from their own phone.", "ตัวอย่างเท่านั้น " + omNm(p.n) + "เซ็นจากโทรศัพท์ของตัวเอง")));
}

/* ── 6. year end: each balance confirmed in writing, one tap ── */
function omYEKey(){ var t = day(today()); return t.getMonth() === 0 ? t.getFullYear() - 1 : t.getFullYear(); }
function omYEWindow(){ var t = day(today()); return (t.getMonth() === 11 && t.getDate() >= 26) || (t.getMonth() === 0); }
function omYESheet(){
  var u = me(), y = omYEKey(), you = omYou(u), ppl = omPeople(u);
  var b = openGS(LT("Year end", "สิ้นปี"), LT("Confirm what the company and its owners owe each other", "ยืนยันยอดค้างสิ้นปี"), LT("At 31 Dec " + y, "ณ 31 ธ.ค. " + (y + 543))); NIx(b); NIx($("#gs-t")); NIx($("#gs-sub")); NIx($("#gs-k"));
  var c = el("div", "om-box");
  ppl.forEach(function(n){
    var a = omOwes(u, n), o = omOwed(u, n).tot, nm = n === you ? LT("you", "คุณ") : omNm(n);
    if (a) omRow(c, LT("Company owes " + nm, "บริษัทค้าง" + nm), baht(a));
    if (o) omRow(c, n === you ? LT("You owe the company", "คุณค้างบริษัท") : LT(nm + " owes the company", nm + "ค้างบริษัท"), baht(o));
  });
  b.appendChild(c);
  b.appendChild(el("p", "st-p", LT("The auditor needs these in writing. I made one letter per person; your tap signs yours, the others sign from LINE.", "ผู้สอบบัญชีต้องมีหนังสือยืนยัน ธุระเกิร์ลทำไว้ให้คนละฉบับ แตะเพื่อเซ็นของคุณ คนอื่นเซ็นผ่าน LINE ค่ะ")));
  b.appendChild(foot(btn("pill acc", LT("Confirm balances", "ยืนยันยอด"), function(){
    var O = omEnsure(u); O.ye[y] = Date.now(); ppl.forEach(function(n){ omDoc(u, LT("Year-end balance letter " + y + ", " + n, "หนังสือยืนยันยอดสิ้นปี " + (y + 543) + " " + n)); });
    save(); closeGS(); refresh(); toast(LT("Confirmed. Filed in Documents.", "ยืนยันแล้วค่ะ เก็บไว้ในเอกสาร"));
  })));
}

/* ── Home tasks ── */
var _omMoreTasks = moreTasks;
moreTasks = function(u, B, out){
  _omMoreTasks(u, B, out);
  if (!u.hasData) return;
  var O = omEnsure(u), you = omYou(u), t = today();
  O.ins.forEach(function(x){
    out.push({ k: "om-in:" + x.id, ic: "i-pay", t: x.from === you ? LT("You sent the company " + baht(x.amt), "คุณโอนเข้าบริษัท " + baht(x.amt)) : LT(baht(x.amt) + " came in from " + omNm(x.from), omNm(x.from) + " โอนเข้ามา " + baht(x.amt)), m: x.bank, amt: x.amt,
      late: { txt: LT("Needs one answer", "ตอบคำถามเดียว"), cls: "warn" }, btn: LT("Answer", "ตอบ"), rank: 2, fn: function(){ omInSheet(x); },
      story: { h: x.from === you ? LT("You sent the company " + baht(x.amt), "คุณโอนเงินเข้าบริษัท " + baht(x.amt)) : LT(omNm(x.from) + " sent the company " + baht(x.amt), omNm(x.from) + "โอนเงินเข้าบริษัท " + baht(x.amt)), p: LT("Tell me what it is and I draft the papers.", "บอกว่าเป็นเงินอะไร แล้วธุระเกิร์ลเตรียมเอกสารให้ค่ะ") } });
  });
  var ow = omOwed(u, you);
  if (ow.tot > OM_TASK_AT && !O.setoff) out.push({ k: "om-owed", ic: "i-alert", t: LT("You owe the company " + baht(ow.tot), "คุณค้างคืนบริษัท " + baht(ow.tot)), m: LT("Interest " + OM_RATE + "% a year", "ดอกเบี้ยปีละ " + OM_RATE + "%"), amt: ow.tot,
    late: { txt: LT("Over " + baht(OM_TASK_AT), "เกิน " + baht(OM_TASK_AT)), cls: "warn" }, btn: LT("Clear", "ปิดยอด"), rank: 4, fn: omOwedSheet });
  var d = omDivOpen(u);
  if (d && d.step === 1 && d.vote && diffDays(t, d.nudged || d.vote) >= OM_SIGN_NUDGE){
    var un = d.split.filter(function(p){ return !p.signed; });
    if (un.length) out.push({ k: "om-sign:" + d.id, ic: "i-users", t: LT(un.map(function(p){ return omNm(p.n); }).join(", ") + " hasn't signed the dividend vote", un.map(function(p){ return omNm(p.n); }).join(" ") + "ยังไม่เซ็นมติปันผล"), m: LT("Pay by " + nice(omPayBy(d)), "จ่ายภายใน " + dmy(omPayBy(d))),
      late: { txt: LT("Sent " + nice(d.vote), "ส่งเมื่อ " + dmy(d.vote)), cls: "warn" }, btn: LT("See", "ดู"), rank: 3, fn: function(){ omDivStatus(d); } });
  }
  if (omYEWindow() && omPeople(u).length && !O.ye[omYEKey()]) out.push({ k: "om-ye:" + omYEKey(), ic: "i-doc", t: LT("Confirm what you and the company owe each other", "ยืนยันยอดค้างระหว่างคุณกับบริษัท"), m: LT("Year-end letter for the auditor", "หนังสือยืนยันยอดสำหรับผู้สอบบัญชี"),
    late: { txt: LT("Once a year", "ปีละครั้ง"), cls: "" }, btn: LT("Confirm", "ยืนยัน"), rank: 4, fn: omYESheet });
};

/* ── Morning Brief: one "worth knowing" card, tap for the details ── */
var _omInsights = insights;
insights = function(u, B){
  var out = _omInsights(u, B), you = omYou(u), ow = u.hasData ? omOwed(u, you) : { tot: 0 };
  if (ow.tot > 0 && ow.tot <= OM_TASK_AT) out.unshift({ k: LT("You owe the company", "คุณค้างคืนบริษัท"), fig: baht(ow.tot), t: LT("Personal costs and cash taken out, with interest at " + OM_RATE + "% a year. Tap to clear it.", "ค่าใช้จ่ายส่วนตัวและเงินที่เบิกไป รวมดอกเบี้ยปีละ " + OM_RATE + "% แตะเพื่อปิดยอด"), om: 1 });
  return out.slice(0, 5);
};
var _omRenderBrief = renderBrief;
renderBrief = function(){
  _omRenderBrief.apply(this, arguments);
  var lab = LT("You owe the company", "คุณค้างคืนบริษัท");
  $$("#b-brief .mb-ins").forEach(function(c){
    var k = $(".mb-ik", c); if (!k || k.textContent !== lab || c.getAttribute("data-om")) return;
    c.setAttribute("data-om", "1"); c.classList.add("om-tap"); c.setAttribute("role", "button"); c.tabIndex = 0;
    c.addEventListener("click", omOwedSheet); c.addEventListener("keydown", function(e){ if (e.key === "Enter" || e.key === " "){ e.preventDefault(); omOwedSheet(); } });
  });
};

/* ── Money: the Owners' money card, folded to one plain line like the others ── */
function omCard(u){
  var old = $("#m-om"); if (old) old.remove();
  if (!u || !u.hasData) return;
  var O = omEnsure(u), you = omYou(u), ppl = omPeople(u), B = books(u), d = omDivOpen(u);
  var c = NIx(el("section", "card omB")); c.id = "m-om";
  var lines = [];
  ppl.forEach(function(n){
    var a = omOwes(u, n), o = omOwed(u, n).tot, nm = n === you ? LT("you", "คุณ") : omNm(n);
    if (a) lines.push(LT("the company owes " + nm + " " + baht(a), "บริษัทค้าง" + nm + " " + baht(a)));
    if (o) lines.push(n === you ? LT("you owe it " + baht(o), "คุณค้างบริษัท " + baht(o)) : LT(nm + " owes it " + baht(o), nm + "ค้างบริษัท " + baht(o)));
  });
  var sum = lines.length ? lines.join(LT(", ", " · ")) : LT("Nothing owed either way", "ไม่มียอดค้างกัน");
  if (lines.length) sum = sum.charAt(0).toUpperCase() + sum.slice(1);
  var rows = el("div", "ob-rows");
  ppl.forEach(function(n){
    var a = omOwes(u, n), o = omOwed(u, n).tot, r = el("button", "ob-row om-person"); r.type = "button";
    r.appendChild(el("span", "ob-av", initials(n)));
    var t = el("div", "tx"); t.appendChild(el("b", "", n + (n === you ? LT(" (you)", " (คุณ)") : "")));
    var bits = []; if (a) bits.push(LT("company owes " + baht(a), "บริษัทค้าง " + baht(a))); if (o) bits.push(LT("owes the company " + baht(o), "ค้างบริษัท " + baht(o)));
    t.appendChild(el("span", "", bits.join(" · ") || LT("all square", "ไม่มียอดค้าง"))); r.appendChild(t);
    r.insertAdjacentHTML("beforeend", '<svg class="i om-chev"><use href="#i-chev"/></svg>');
    r.addEventListener("click", function(){ omPersonSheet(n); }); rows.appendChild(r);
  });
  if (!ppl.length) c.appendChild(el("p", "st-p", LT("When money moves between you and the company, a loan either way or money you take out, it shows here.", "เมื่อมีเงินเข้าออกระหว่างคุณกับบริษัท ไม่ว่าจะเป็นเงินกู้หรือเงินที่เบิกไปใช้ จะแสดงที่นี่ค่ะ")));
  else c.appendChild(rows);
  var dv = el("div", "om-div");
  if (d){
    var stx = [LT("Waiting for the " + d.year + " accounts to be signed", "รองบปี " + (d.year + 543) + " ได้รับการรับรอง"), LT("Waiting for the shareholders' vote", "รอผู้ถือหุ้นลงมติ"), LT("Voted. Transfers next", "ลงมติแล้ว ต่อไปคือการโอน"), LT("Transfers ready in your bank app", "รายการโอนรอในแอปธนาคาร")][d.step];
    var tx2 = el("div", "tx"); tx2.appendChild(el("b", "", LT("Dividend for " + d.year + ", " + baht(d.amt), "เงินปันผลปี " + (d.year + 543) + " " + baht(d.amt)))); tx2.appendChild(el("span", "", stx)); dv.appendChild(tx2);
    dv.appendChild(btn("pill soft act", LT("See", "ดู"), function(){ omDivStatus(d); }));
  } else {
    var tx3 = el("div", "tx"); tx3.appendChild(el("b", "", LT("Dividends", "เงินปันผล"))); tx3.appendChild(el("span", "", LT("I work out what's safe to pay and split it by shareholding", "ธุระเกิร์ลคำนวณยอดที่จ่ายได้อย่างปลอดภัย และแบ่งตามสัดส่วนหุ้นให้"))); dv.appendChild(tx3);
    dv.appendChild(btn("pill acc act", LT("Pay a dividend", "จ่ายเงินปันผล"), omDivSheet));
  }
  c.appendChild(dv);
  if (omYEWindow() && ppl.length && !O.ye[omYEKey()]) c.appendChild(btn("pill soft om-wide", LT("Confirm year-end balances", "ยืนยันยอดสิ้นปี"), omYESheet));
  else if (ppl.length) c.appendChild(el("p", "tnote", LT("On 31 Dec I ask each person to confirm these balances for the auditor, one tap each.", "วันที่ 31 ธ.ค. ธุระเกิร์ลจะขอให้แต่ละคนยืนยันยอดเหล่านี้สำหรับผู้สอบบัญชี คนละหนึ่งแตะ")));
  c.appendChild(el("p", "tnote", LT("Loans from owners are interest-free unless you say otherwise. The company pays the stamp duty on every loan agreement. Money an owner owes the company carries interest at a market rate, as the Revenue Department expects.", "เงินกู้จากเจ้าของไม่คิดดอกเบี้ย เว้นแต่จะแจ้งเป็นอย่างอื่น บริษัทจ่ายอากรแสตมป์ของสัญญากู้ทุกฉบับ ส่วนเงินที่เจ้าของค้างบริษัทคิดดอกเบี้ยตามอัตราตลาดตามที่กรมสรรพากรกำหนด")));
  var after = $("#m-bs") || $("#b-money .plB"); if (after && after.parentNode) after.parentNode.insertBefore(c, after.nextSibling); else return;
  foldCard(c, "om", LT("Owners' money", "เงินของเจ้าของ"), sum);
}
var _omRenderMoney = renderMoney;
renderMoney = function(){ _omRenderMoney.apply(this, arguments); try { omCard(me()); } catch (e) { if (window.console) console.warn(e); } };
TH["Owners' money"] = "เงินของเจ้าของ";
